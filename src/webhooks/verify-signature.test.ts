import { describe, expect, it } from "bun:test";
import { signWebhookBody } from "./signed-webhook";
import { verifyWebhookSignature } from "./verify-signature";

describe("verifyWebhookSignature", () => {
  const secret = "test-webhook-secret-0123456789";
  const check = (text: string, header: string | null, key = secret) => {
    const encoded = new TextEncoder().encode(text);
    return verifyWebhookSignature(encoded.buffer as ArrayBuffer, header, key);
  };

  it("accepts the example from GitHub's documentation", async () => {
    const header = "sha256=757107ea0eb2509fc211221cce984b8a37570b6d7586c22c46f4379c8b043e17";

    const result = await check("Hello, World!", header, "It's a Secret to Everybody");

    expect(result).toEqual({ ok: true });
  });

  it("accepts a body signed by the test helper, which is written independently", async () => {
    const text = JSON.stringify({ zen: "Keep it logically awesome." });
    const header = await signWebhookBody(text, secret);

    const result = await check(text, header, secret);

    expect(result).toEqual({ ok: true });
  });

  it("accepts a body with multi-byte characters, which are signed as their UTF-8 bytes", async () => {
    const text = JSON.stringify({ title: "fix(deps): ünïcödé 🔒" });
    const header = await signWebhookBody(text, secret);

    const result = await check(text, header, secret);

    expect(result.ok).toBe(true);
  });

  it("accepts upper-case hex digits", async () => {
    const text = "{}";
    const header = await signWebhookBody(text, secret);
    const shouting = `sha256=${header.slice("sha256=".length).toUpperCase()}`;

    const result = await check(text, shouting, secret);

    expect(result.ok).toBe(true);
  });

  describe("rejects", () => {
    it("a body changed by a single character", async () => {
      const header = await signWebhookBody('{"a":1}', secret);

      const result = await check('{"a":2}', header, secret);

      expect(result).toEqual({ ok: false, reason: "the signature does not match the body" });
    });

    it("a body signed with a different secret", async () => {
      const header = await signWebhookBody("{}", "some-other-secret-0123456789");

      const result = await check("{}", header, secret);

      expect(result.ok).toBe(false);
    });

    it("a request with no signature header", async () => {
      const result = await check("{}", null, secret);

      expect(result).toEqual({ ok: false, reason: "the signature header is missing" });
    });

    it.each([
      ["an empty header", ""],
      ["no algorithm prefix", "757107ea0eb2509fc211221cce984b8a37570b6d7586c22c46f4379c8b043e17"],
      ["the legacy sha1 algorithm", "sha1=757107ea0eb2509fc211221cce984b8a37570b6d"],
      ["a truncated signature", "sha256=757107ea0eb2509fc211221cce984b8a"],
      ["a signature that is too long", `sha256=${"a".repeat(66)}`],
      ["non-hex characters", `sha256=${"z".repeat(64)}`],
      ["whitespace around the value", ` sha256=${"a".repeat(64)} `]
    ])("%s", async (_name, header) => {
      const result = await check("{}", header, secret);

      expect(result).toEqual({
        ok: false,
        reason: "the signature header is not sha256=<64 hex digits>"
      });
    });

    it("a signature that is well formed but for something else", async () => {
      const result = await check("{}", `sha256=${"0".repeat(64)}`, secret);

      expect(result.ok).toBe(false);
    });

    it("an empty body signed for a different empty-looking body", async () => {
      const header = await signWebhookBody(" ", secret);

      const result = await check("", header, secret);

      expect(result.ok).toBe(false);
    });
  });

  it("never repeats the secret or the expected signature in its reason", async () => {
    const result = await check("{}", `sha256=${"0".repeat(64)}`, secret);

    const text = JSON.stringify(result);
    const expectedSignature = await signWebhookBody("{}", secret);
    expect(text).not.toContain(secret);
    expect(text).not.toContain(expectedSignature);
  });
});
