import { describe, expect, it } from "bun:test";
import { createHmac } from "node:crypto";
import { signWebhookBody, signedWebhook } from "./signed-webhook";

describe("signedWebhook", () => {
  describe("signWebhookBody", () => {
    it("matches GitHub's documented test vector", async () => {
      const signature = await signWebhookBody("Hello, World!", "It's a Secret to Everybody");

      expect(signature).toBe(
        "sha256=757107ea0eb2509fc211221cce984b8a37570b6d7586c22c46f4379c8b043e17"
      );
    });

    it("agrees with an independent HMAC implementation for multi-byte bodies", async () => {
      const body = JSON.stringify({ message: "naïve café 🚀" });
      const expected = createHmac("sha256", "secret").update(body, "utf8").digest("hex");

      const signature = await signWebhookBody(body, "secret");

      expect(signature).toBe(`sha256=${expected}`);
    });
  });

  describe("signedWebhook", () => {
    it("builds a POST with the headers GitHub sends", async () => {
      const request = await signedWebhook({
        event: "push",
        payload: { ref: "refs/heads/main" },
        secret: "secret",
        deliveryId: "abc-123"
      });

      const body = await request.text();
      const expectedSignature = await signWebhookBody(body, "secret");
      expect(request.method).toBe("POST");
      expect(request.url).toBe("https://audit-fix.test/webhook");
      const event = request.headers.get("x-github-event");
      const delivery = request.headers.get("x-github-delivery");
      const contentType = request.headers.get("content-type");
      const signature = request.headers.get("x-hub-signature-256");
      expect(event).toBe("push");
      expect(delivery).toBe("abc-123");
      expect(contentType).toBe("application/json");
      expect(signature).toBe(expectedSignature);
      expect(body).toBe('{"ref":"refs/heads/main"}');
    });

    it("signs a string payload exactly as given", async () => {
      const request = await signedWebhook({ event: "ping", payload: "  raw  body ", secret: "s" });

      const body = await request.text();
      const expectedSignature = await signWebhookBody("  raw  body ", "s");
      const signature = request.headers.get("x-hub-signature-256");
      expect(body).toBe("  raw  body ");
      expect(signature).toBe(expectedSignature);
    });

    it("can replace the signature, to test rejection", async () => {
      const request = await signedWebhook({
        event: "push",
        payload: {},
        secret: "s",
        signature: "sha256=deadbeef"
      });

      const signature = request.headers.get("x-hub-signature-256");
      expect(signature).toBe("sha256=deadbeef");
    });

    it("can omit the signature", async () => {
      const request = await signedWebhook({
        event: "push",
        payload: {},
        secret: "s",
        signature: null
      });

      const hasSignature = request.headers.has("x-hub-signature-256");
      expect(hasSignature).toBe(false);
    });

    it("uses a custom URL", async () => {
      const request = await signedWebhook({
        event: "push",
        payload: {},
        secret: "s",
        url: "http://localhost:8787/webhook"
      });

      expect(request.url).toBe("http://localhost:8787/webhook");
    });
  });
});
