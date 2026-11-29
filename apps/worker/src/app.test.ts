import { describe, expect, it } from "bun:test";
import { createAppHarness } from "./testing/app-harness";

describe("createApp", () => {
  describe("GET /", () => {
    it("welcomes whoever opens the Worker's URL in a browser, with a title and an icon for the tab", async () => {
      const harness = await createAppHarness();

      const response = await harness.request("/");

      const text = await response.text();
      const contentType = response.headers.get("content-type");
      expect(response.status).toBe(200);
      expect(contentType).toContain("text/html");
      expect(text).toContain("Welcome to audit-fix!");
      expect(text).toContain("<title>audit-fix</title>");
      expect(text).toContain('<link rel="icon" href="/favicon.svg"');
    });
  });

  describe("GET /favicon.svg", () => {
    it("serves the icon that the home page links", async () => {
      const harness = await createAppHarness();

      const response = await harness.request("/favicon.svg");

      const text = await response.text();
      const contentType = response.headers.get("content-type");
      expect(response.status).toBe(200);
      expect(contentType).toBe("image/svg+xml");
      expect(text).toStartWith("<svg");
    });
  });

  describe("GET /healthz", () => {
    it("reports ok", async () => {
      const harness = await createAppHarness();

      const response = await harness.request("/healthz");

      const body: unknown = await response.json();
      expect(response.status).toBe(200);
      expect(body).toEqual({ ok: true });
    });
  });

  describe("an unknown route", () => {
    it("responds 404", async () => {
      const harness = await createAppHarness();

      const response = await harness.request("/nope");

      expect(response.status).toBe(404);
    });
  });

  describe("when a handler throws", () => {
    it("responds 500 without revealing the cause, and logs it", async () => {
      const harness = await createAppHarness();
      harness.app.get("/boom", () => {
        throw new Error("database password is hunter2");
      });

      const response = await harness.request("/boom");

      const text = await response.text();
      const [entry] = harness.logger.find("error", "unhandled error");
      expect(response.status).toBe(500);
      expect(text).toBe("internal error");
      expect(entry?.fields["error"]).toBe("database password is hunter2");
    });
  });

  describe("the harness", () => {
    it("serves requests on the configured public URL", async () => {
      const harness = await createAppHarness({ PUBLIC_URL: "https://broker.example.workers.dev" });

      const response = await harness.request("/healthz");

      expect(response.status).toBe(200);
      expect(harness.config.publicUrl).toBe("https://broker.example.workers.dev");
    });

    it("mints OIDC tokens for the configured audience", async () => {
      const harness = await createAppHarness();

      expect(harness.oidc.audience).toBe(harness.config.publicUrl);
    });

    it("drain resolves when nothing was deferred", async () => {
      const harness = await createAppHarness();

      await harness.drain();
    });
  });
});
