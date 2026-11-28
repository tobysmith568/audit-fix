import { describe, expect, it } from "bun:test";
import { createAppHarness, type AppHarness } from "../testing/app-harness";
import { pushEvent, statusEvent, type PushOptions } from "./event-builders";
import { signedWebhook, signWebhookBody } from "./signed-webhook";

describe("POST /webhook", () => {
  const setUp = async () => {
    const harness = await createAppHarness();
    harness.github.repo("me/app");
    harness.github.install("me");
    return harness;
  };

  const sendPush = (harness: AppHarness, options?: PushOptions, deliveryId?: string) => {
    const payload = pushEvent(options);
    return harness.deliver("push", payload, deliveryId);
  };

  const bodyOf = async (response: Response): Promise<Record<string, unknown>> => {
    return (await response.json()) as Record<string, unknown>;
  };

  describe("authenticating the sender", () => {
    it("rejects a delivery with a wrong signature, and does nothing", async () => {
      const harness = await setUp();
      const payload = pushEvent();
      const request = await signedWebhook({
        event: "push",
        payload,
        secret: harness.env["WEBHOOK_SECRET"] ?? "",
        signature: `sha256=${"0".repeat(64)}`
      });

      const response = await harness.send(request);

      await harness.drain();
      expect(response.status).toBe(401);
      expect(harness.github.calls).toEqual([]);
    });

    it("rejects a delivery with no signature", async () => {
      const harness = await setUp();
      const payload = pushEvent();
      const request = await signedWebhook({
        event: "push",
        payload,
        secret: "irrelevant-because-unsigned",
        signature: null
      });

      const response = await harness.send(request);

      expect(response.status).toBe(401);
    });

    it("rejects a delivery signed with some other secret", async () => {
      const harness = await setUp();
      const payload = pushEvent();
      const request = await signedWebhook({
        event: "push",
        payload,
        secret: "some-other-secret-0123456789"
      });

      const response = await harness.send(request);

      await harness.drain();
      expect(response.status).toBe(401);
      expect(harness.github.calls).toEqual([]);
    });

    it("rejects a body that was changed after it was signed", async () => {
      const harness = await setUp();
      const payload = pushEvent({ sender: "audit-fix-test[bot]" });
      const original = JSON.stringify(payload);
      const signature = await signWebhookBody(original, harness.env["WEBHOOK_SECRET"] ?? "");
      const tampered = original.replace("audit-fix-test[bot]", "mallory");
      const request = await signedWebhook({
        event: "push",
        payload: tampered,
        secret: "",
        signature
      });

      const response = await harness.send(request);

      expect(response.status).toBe(401);
    });

    it("checks the signature before looking at the body, so unsigned garbage gets a 401, not a 400", async () => {
      const harness = await setUp();
      const request = await signedWebhook({
        event: "push",
        payload: "not json at all",
        secret: "x",
        signature: null
      });

      const response = await harness.send(request);

      expect(response.status).toBe(401);
    });

    it("logs why it rejected, with the delivery ID, and never the signature or secret", async () => {
      const harness = await setUp();
      const payload = pushEvent();
      const request = await signedWebhook({
        event: "push",
        payload,
        secret: harness.env["WEBHOOK_SECRET"] ?? "",
        deliveryId: "delivery-42",
        signature: `sha256=${"0".repeat(64)}`
      });

      await harness.send(request);

      const [entry] = harness.logger.find("warn", "webhook rejected");
      const logged = JSON.stringify(harness.logger.entries);
      expect(entry?.fields["delivery"]).toBe("delivery-42");
      expect(entry?.fields["reason"]).toBe("the signature does not match the body");
      expect(logged).not.toContain(harness.env["WEBHOOK_SECRET"] ?? "unreachable");
      const zeros = "0".repeat(64);
      expect(logged).not.toContain(zeros);
    });
  });

  describe("a correctly signed delivery", () => {
    it("answers a ping", async () => {
      const harness = await setUp();

      const response = await harness.deliver("ping", { zen: "Keep it logically awesome." });

      const body = await bodyOf(response);
      expect(response.status).toBe(200);
      expect(body["pong"]).toBe(true);
    });

    it("rejects a delivery with no event header", async () => {
      const harness = await setUp();
      const payload = pushEvent();
      const body = JSON.stringify(payload);
      const signature = await signWebhookBody(body, harness.env["WEBHOOK_SECRET"] ?? "");
      const request = new Request(`${harness.config.publicUrl}/webhook`, {
        method: "POST",
        headers: { "x-hub-signature-256": signature },
        body
      });

      const response = await harness.send(request);

      expect(response.status).toBe(400);
    });

    it("rejects a signed body that is not JSON", async () => {
      const harness = await setUp();
      const request = await signedWebhook({
        event: "push",
        payload: "{not json",
        secret: harness.env["WEBHOOK_SECRET"] ?? ""
      });

      const response = await harness.send(request);

      expect(response.status).toBe(400);
    });

    it("acknowledges an event it does not act on, and touches nothing", async () => {
      const harness = await setUp();

      const response = await harness.deliver("pull_request", { action: "opened" });

      const body = await bodyOf(response);
      await harness.drain();
      expect(response.status).toBe(202);
      expect(body["outcome"]).toBe("ignored");
      expect(harness.github.calls).toEqual([]);
    });

    it("acknowledges an event that does not matter yet (a status that is still pending)", async () => {
      const harness = await setUp();
      const payload = statusEvent({ state: "pending" });

      const response = await harness.deliver("status", payload);

      const body = await bodyOf(response);
      await harness.drain();
      expect(response.status).toBe(202);
      expect(body["outcome"]).toBe("ignored");
      expect(harness.github.calls).toEqual([]);
    });

    it("acknowledges a payload it cannot understand, and logs the delivery to look up", async () => {
      const harness = await setUp();

      const response = await harness.deliver("push", { ref: "refs/heads/x" }, "delivery-odd");

      const body = await bodyOf(response);
      const [entry] = harness.logger.find("warn", "webhook payload not understood");
      await harness.drain();
      expect(response.status).toBe(202);
      expect(body["outcome"]).toBe("invalid");
      expect(entry?.fields["delivery"]).toBe("delivery-odd");
      const problems = JSON.stringify(entry?.fields["problems"]);
      expect(problems).toContain("repository");
      expect(harness.github.calls).toEqual([]);
    });

    it("acknowledges an event we act on, and does the work afterwards", async () => {
      const harness = await setUp();
      const sha = harness.github.pushTo("me/app", "main", { "bun.lock": "x" });
      harness.github.seedBranch("me/app", "chore/audit-fix/bun", { "bun.lock": "y" });
      const head = harness.github.headShaOf("me/app", "chore/audit-fix/bun") ?? sha;

      const response = await sendPush(harness, { sha: head });

      const body = await bodyOf(response);
      await harness.drain();
      expect(response.status).toBe(202);
      expect(body["outcome"]).toBe("queued");
      const pullRequests = harness.github.pullRequestsOf("me/app");
      expect(pullRequests).toHaveLength(1);
    });
  });

  describe("when the work fails after the acknowledgement", () => {
    it("logs the failure with the delivery that caused it, and does not turn it into a bad response", async () => {
      const harness = await setUp();
      harness.github.failNext("getApp", 500, "boom");

      const response = await sendPush(harness, undefined, "delivery-fails");

      const drained = harness.drain();
      await expect(drained).rejects.toMatchObject({ status: 500 });
      const [entry] = harness.logger.find("error", "webhook handler failed");
      expect(response.status).toBe(202);
      expect(entry?.fields["delivery"]).toBe("delivery-fails");
      expect(entry?.fields["error"]).toBe("boom");
    });
  });

  it("does not answer GET", async () => {
    const harness = await setUp();

    const response = await harness.request("/webhook");

    expect(response.status).toBe(404);
  });
});
