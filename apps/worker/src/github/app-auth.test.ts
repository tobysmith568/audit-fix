import { describe, expect, it } from "bun:test";
import { decodeProtectedHeader, jwtVerify } from "jose";
import { createPrivateKey } from "node:crypto";
import { FakeClock } from "../platform/fake-clock";
import { normalisePrivateKey, signAppJwt } from "./app-auth";
import { fakeAppKey } from "./fake-app-key";

describe("app auth", () => {
  describe("normalisePrivateKey", () => {
    it("converts PKCS#1 to the same key as PKCS#8", async () => {
      const { pkcs1Pem, pkcs8Pem } = await fakeAppKey();

      const converted = normalisePrivateKey(pkcs1Pem);

      expect(converted).toStartWith("-----BEGIN PRIVATE KEY-----\n");
      const convertedDer = derOf(converted);
      const originalDer = derOf(pkcs8Pem);
      expect(convertedDer).toEqual(originalDer);
    });

    it("produces a key that Node can parse and recognises as RSA", async () => {
      const { pkcs1Pem } = await fakeAppKey();

      const converted = normalisePrivateKey(pkcs1Pem);

      const parsed = createPrivateKey(converted);
      expect(parsed.asymmetricKeyType).toBe("rsa");
    });

    it("keeps PKCS#8 as it is", async () => {
      const { pkcs8Pem } = await fakeAppKey();

      const converted = normalisePrivateKey(pkcs8Pem);

      const convertedDer = derOf(converted);
      const originalDer = derOf(pkcs8Pem);
      expect(convertedDer).toEqual(originalDer);
    });

    it("accepts a key whose newlines were pasted as literal backslash-n", async () => {
      const { pkcs1Pem, pkcs8Pem } = await fakeAppKey();
      const pasted = pkcs1Pem.trim().replace(/\n/g, "\\n");

      const converted = normalisePrivateKey(pasted);

      const convertedDer = derOf(converted);
      const originalDer = derOf(pkcs8Pem);
      expect(convertedDer).toEqual(originalDer);
    });

    it("accepts surrounding whitespace and CRLF line endings", async () => {
      const { pkcs1Pem, pkcs8Pem } = await fakeAppKey();
      const messy = `\n  ${pkcs1Pem.trim().replace(/\n/g, "\r\n")}\r\n\n`;

      const converted = normalisePrivateKey(messy);

      const convertedDer = derOf(converted);
      const originalDer = derOf(pkcs8Pem);
      expect(convertedDer).toEqual(originalDer);
    });

    it("rejects something that is not a supported PEM private key", () => {
      const ecKey = "-----BEGIN EC PRIVATE KEY-----\nAAAA\n-----END EC PRIVATE KEY-----";

      const rejectEc = () => normalisePrivateKey(ecKey);
      const rejectText = () => normalisePrivateKey("not a key");
      expect(rejectEc).toThrow("PKCS#1 or PKCS#8");
      expect(rejectText).toThrow("PKCS#1 or PKCS#8");
    });

    it("does not echo the key in its error", () => {
      const secret = "super-secret-material";

      const attempt = () => normalisePrivateKey(secret);

      const message = errorMessage(attempt);
      expect(message).not.toContain(secret);
    });
  });

  describe("signAppJwt", () => {
    const verify = async (token: string, appId: string, clock: FakeClock) => {
      const { publicKey } = await fakeAppKey();
      const currentTime = clock.now();
      const currentDate = new Date(currentTime);
      return jwtVerify(token, publicKey, { issuer: appId, algorithms: ["RS256"], currentDate });
    };

    it("signs an RS256 token for the app that verifies against the public key, from PKCS#8", async () => {
      const { pkcs8Pem } = await fakeAppKey();
      const clock = new FakeClock();

      const token = await signAppJwt({ appId: "12345", privateKey: pkcs8Pem, clock });

      const { payload } = await verify(token, "12345", clock);
      expect(payload.iss).toBe("12345");
    });

    it("signs the same way from the PKCS#1 key GitHub provides", async () => {
      const { pkcs1Pem } = await fakeAppKey();
      const clock = new FakeClock();

      const token = await signAppJwt({ appId: "12345", privateKey: pkcs1Pem, clock });

      const { payload } = await verify(token, "12345", clock);
      expect(payload.iss).toBe("12345");
    });

    it("declares RS256 and nothing else it does not need", async () => {
      const { pkcs8Pem } = await fakeAppKey();

      const token = await signAppJwt({ appId: "1", privateKey: pkcs8Pem, clock: new FakeClock() });

      const header = decodeProtectedHeader(token);
      expect(header).toEqual({ alg: "RS256" });
    });

    it("backdates the issue time by a minute and expires nine minutes after the current time", async () => {
      const { pkcs8Pem } = await fakeAppKey();
      const start = Date.UTC(2026, 0, 1, 0, 0, 0);
      const clock = new FakeClock(start);
      const nowSeconds = start / 1000;

      const token = await signAppJwt({ appId: "1", privateKey: pkcs8Pem, clock });

      const { payload } = await verify(token, "1", clock);
      expect(payload.iat).toBe(nowSeconds - 60);
      expect(payload.exp).toBe(nowSeconds + 9 * 60);
    });

    it("stays inside the ten minutes GitHub allows", async () => {
      const { pkcs8Pem } = await fakeAppKey();
      const clock = new FakeClock();

      const token = await signAppJwt({ appId: "1", privateKey: pkcs8Pem, clock });

      const { payload } = await verify(token, "1", clock);
      const lifetime = (payload.exp ?? 0) - (payload.iat ?? 0);
      expect(lifetime).toBeLessThanOrEqual(10 * 60);
    });

    it("is expired once the clock has moved past its lifetime", async () => {
      const { pkcs8Pem } = await fakeAppKey();
      const clock = new FakeClock();
      const token = await signAppJwt({ appId: "1", privateKey: pkcs8Pem, clock });

      clock.advance(10 * 60 * 1000);

      const attempt = verify(token, "1", clock);
      await expect(attempt).rejects.toThrow();
    });

    it("rejects a key that is not a PEM private key", async () => {
      const attempt = signAppJwt({ appId: "1", privateKey: "nope", clock: new FakeClock() });

      await expect(attempt).rejects.toThrow("PKCS#1 or PKCS#8");
    });
  });
});

const errorMessage = (action: () => unknown): string => {
  try {
    action();
  } catch (error) {
    return String(error);
  }
  return "";
};

/** The DER bytes inside a PEM, as numbers, so the comparison ignores line wrapping. */
const derOf = (pem: string): number[] => {
  const body = pem.replace(/-----[^-]+-----/g, "").replace(/\s+/g, "");
  return [...Buffer.from(body, "base64")];
};
