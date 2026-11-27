import { describe, expect, it } from "bun:test";
import { testEnv } from "./testing/app-harness";
import worker from "./worker";

describe("worker", () => {
  const context = { waitUntil: () => undefined };

  it("serves the app when configuration is valid", async () => {
    const env = await testEnv();
    const request = new Request("https://audit-fix.test/healthz");

    const response = await worker.fetch(request, env, context);

    const body: unknown = await response.json();
    expect(response.status).toBe(200);
    expect(body).toEqual({ ok: true });
  });

  it("responds 500 without revealing configuration details when it is invalid", async () => {
    const request = new Request("https://audit-fix.test/healthz");

    const response = await worker.fetch(request, { WEBHOOK_SECRET: "short-secret" }, context);

    const text = await response.text();
    expect(response.status).toBe(500);
    expect(text).not.toContain("APP_ID");
    expect(text).not.toContain("short-secret");
  });

  it("parses the same env bindings only once", async () => {
    const env = await testEnv();
    const firstRequest = new Request("https://audit-fix.test/healthz");
    const secondRequest = new Request("https://audit-fix.test/healthz");

    const first = await worker.fetch(firstRequest, env, context);
    env["PUBLIC_URL"] = "not a url";
    const second = await worker.fetch(secondRequest, env, context);

    expect(first.status).toBe(200);
    expect(second.status).toBe(200);
  });
});
