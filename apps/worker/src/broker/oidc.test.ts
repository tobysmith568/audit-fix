import { describe, expect, it } from "bun:test";
import { SignJWT } from "jose";
import { FakeClock } from "../platform/fake-clock";
import { createOidcTestIssuer } from "./mint-oidc";
import { createJoseOidcVerifier, OidcError, type OidcVerifier } from "./oidc";

describe("createJoseOidcVerifier", () => {
  const setup = async () => {
    const clock = new FakeClock();
    const issuer = await createOidcTestIssuer({ clock, audience: "https://audit-fix.test" });
    const verifier = createJoseOidcVerifier({
      keys: issuer.keySet,
      audience: "https://audit-fix.test",
      clock
    });
    return { clock, issuer, verifier };
  };

  const reasonFor = async (verifier: OidcVerifier, token: string): Promise<string> => {
    try {
      await verifier.verify(token);
    } catch (error) {
      if (error instanceof OidcError) {
        return error.reason;
      }
      throw error;
    }
    return "accepted";
  };

  describe("a valid token", () => {
    it("yields the claims the broker reads", async () => {
      const { issuer, verifier } = await setup();
      const token = await issuer.mint({ ref: "refs/heads/main", run_id: "42" });

      const claims = await verifier.verify(token);

      expect(claims).toEqual({
        repository: "me/app",
        repository_owner: "me",
        event_name: "schedule",
        job_workflow_ref: "me/app/.github/workflows/audit-fix.yml@refs/heads/main",
        ref: "refs/heads/main",
        run_id: "42"
      });
    });

    it("is accepted right up to its expiry and not after, by the injected clock", async () => {
      const { clock, issuer, verifier } = await setup();
      const token = await issuer.mint({}, { expiresInSeconds: 300 });

      clock.advance(299 * 1000);
      const before = await reasonFor(verifier, token);
      clock.advance(2 * 1000);
      const after = await reasonFor(verifier, token);

      expect(before).toBe("accepted");
      expect(after).toBe("ERR_JWT_EXPIRED");
    });
  });

  describe("rejects", () => {
    it("a token whose signature was made with a key the issuer does not publish", async () => {
      const { issuer, verifier } = await setup();
      const token = await issuer.mintWithUntrustedKey();

      const reason = await reasonFor(verifier, token);

      expect(reason).toBe("ERR_JWS_SIGNATURE_VERIFICATION_FAILED");
    });

    it("a token minted for a different audience", async () => {
      const { issuer, verifier } = await setup();
      const token = await issuer.mint({ aud: "https://someone-elses-broker.example" });

      const reason = await reasonFor(verifier, token);

      expect(reason).toBe("ERR_JWT_CLAIM_VALIDATION_FAILED");
    });

    it("a token from a different issuer", async () => {
      const { issuer, verifier } = await setup();
      const token = await issuer.mint({ iss: "https://evil.example" });

      const reason = await reasonFor(verifier, token);

      expect(reason).toBe("ERR_JWT_CLAIM_VALIDATION_FAILED");
    });

    it("an expired token", async () => {
      const { clock, issuer, verifier } = await setup();
      const token = await issuer.mint({}, { expiresInSeconds: 60 });
      clock.advance(10 * 60 * 1000);

      const reason = await reasonFor(verifier, token);

      expect(reason).toBe("ERR_JWT_EXPIRED");
    });

    it("a token that is not valid yet", async () => {
      const { clock, issuer, verifier } = await setup();
      const notBefore = clock.now() / 1000 + 600;
      const token = await issuer.mint({ nbf: notBefore });

      const reason = await reasonFor(verifier, token);

      expect(reason).toBe("ERR_JWT_CLAIM_VALIDATION_FAILED");
    });

    it("a token with no expiry", async () => {
      const { issuer, verifier } = await setup();
      const token = await issuer.mint({}, { omitExpiry: true });

      const reason = await reasonFor(verifier, token);

      expect(reason).toBe("ERR_JWT_CLAIM_VALIDATION_FAILED");
    });

    it("an unsigned token", async () => {
      const { verifier } = await setup();
      const headerJson = JSON.stringify({ alg: "none" });
      const header = base64Url(headerJson);
      const payloadJson = JSON.stringify({
        iss: "https://token.actions.githubusercontent.com",
        aud: "https://audit-fix.test",
        exp: 4_000_000_000,
        iat: 1,
        repository: "me/app",
        repository_owner: "me",
        event_name: "schedule",
        job_workflow_ref: "me/app/.github/workflows/audit-fix.yml@refs/heads/main"
      });
      const payload = base64Url(payloadJson);

      const reason = await reasonFor(verifier, `${header}.${payload}.`);

      expect(reason).not.toBe("accepted");
    });

    it("a token signed with a symmetric algorithm", async () => {
      const { verifier } = await setup();
      const encoder = new TextEncoder();
      const secret = encoder.encode("a-shared-secret-of-sufficient-length-0123");
      const token = await new SignJWT({ repository: "me/app" })
        .setProtectedHeader({ alg: "HS256", kid: "test-oidc-key" })
        .setIssuer("https://token.actions.githubusercontent.com")
        .setAudience("https://audit-fix.test")
        .setIssuedAt()
        .setExpirationTime("1h")
        .sign(secret);

      const reason = await reasonFor(verifier, token);

      expect(reason).not.toBe("accepted");
    });

    it("text that is not a token", async () => {
      const { verifier } = await setup();

      const reason = await reasonFor(verifier, "not.a.jwt");

      expect(reason).not.toBe("accepted");
    });

    it("an empty token", async () => {
      const { verifier } = await setup();

      const reason = await reasonFor(verifier, "");

      expect(reason).not.toBe("accepted");
    });

    it.each(["repository", "repository_owner", "event_name", "job_workflow_ref"])(
      "a validly signed token with no %s claim, naming the claim",
      async claim => {
        const { issuer, verifier } = await setup();
        const token = await issuer.mint({ [claim]: undefined });

        const reason = await reasonFor(verifier, token);

        expect(reason).toBe(`missing or malformed claims: ${claim}`);
      }
    );

    it("a claim of the wrong type", async () => {
      const { issuer, verifier } = await setup();
      const token = await issuer.mint({ repository: 5 });

      const reason = await reasonFor(verifier, token);

      expect(reason).toBe("missing or malformed claims: repository");
    });
  });

  describe("when it rejects", () => {
    it("never repeats the token in the error", async () => {
      const { issuer, verifier } = await setup();
      const token = await issuer.mintWithUntrustedKey();

      const attempt = verifier.verify(token);

      await expect(attempt).rejects.toBeInstanceOf(OidcError);
      await expect(attempt).rejects.not.toThrow(token);
    });
  });
});

const base64Url = (text: string): string => {
  return btoa(text).replace(/=+$/, "").replace(/\+/g, "-").replace(/\//g, "_");
};
