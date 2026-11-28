import { afterEach, describe, expect, it } from "bun:test";
import { createOidcTestIssuer } from "./broker/mint-oidc";
import { fakeAppKey } from "./github/fake-app-key";
import { FakeGitHub } from "./github/fake-github";
import { startFakeGitHubServer, type FakeGitHubServer } from "./github/fake-github-server";
import { systemClock } from "./platform/clock";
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
  describe("POST /token, through the real adapters", () => {
    const stoppers: (() => Promise<void>)[] = [];

    afterEach(async () => {
      for (const stop of stoppers.splice(0)) {
        await stop();
      }
    });

    /** The real worker, with GitHub's API and the OIDC issuer's key set served locally over HTTP. */
    const setUp = async () => {
      const key = await fakeAppKey();
      const github = new FakeGitHub();
      github.repo("me/app");
      github.install("me");
      const api: FakeGitHubServer = startFakeGitHubServer(github, {
        app: { id: "12345", publicKey: key.publicKey }
      });
      const issuer = await createOidcTestIssuer({
        clock: systemClock,
        audience: "https://audit-fix.test"
      });
      const jwks = Bun.serve({ port: 0, fetch: () => Response.json(issuer.jwks) });
      stoppers.push(
        async () => {
          await api.stop();
        },
        async () => {
          await jwks.stop(true);
        }
      );
      // GitHub hands out PKCS#1 keys, so that is what the Worker is given here.
      const env = await testEnv({
        APP_PRIVATE_KEY: key.pkcs1Pem,
        GITHUB_API_URL: api.url,
        OIDC_JWKS_URL: jwks.url.origin
      });
      return { env, github, issuer };
    };

    const exchange = (env: Record<string, string>, oidcToken: string) => {
      const request = new Request("https://audit-fix.test/token", {
        method: "POST",
        headers: { authorization: `Bearer ${oidcToken}` }
      });
      return worker.fetch(request, env, context);
    };

    it("exchanges a GitHub OIDC token for an installation token scoped to the repo", async () => {
      const { env, github, issuer } = await setUp();
      const oidcToken = await issuer.mint();

      const response = await exchange(env, oidcToken);

      const body = (await response.json()) as Record<string, unknown>;
      const issued = github.issuedTokens.at(-1);
      expect(response.status).toBe(200);
      expect(body["token"]).toBe(issued?.token);
      expect(issued?.repositories).toEqual(["app"]);
      expect(issued?.permissions).toEqual({ contents: "write" });
    });

    it("refuses a token signed by a key the issuer does not publish", async () => {
      const { env, github, issuer } = await setUp();
      const forged = await issuer.mintWithUntrustedKey();

      const response = await exchange(env, forged);

      expect(response.status).toBe(401);
      expect(github.issuedTokens).toEqual([]);
    });

    it("refuses a run on a branch other than the default branch", async () => {
      const { env, github, issuer } = await setUp();
      const oidcToken = await issuer.mint({
        job_workflow_ref: "me/app/.github/workflows/audit-fix.yml@refs/heads/other"
      });

      const response = await exchange(env, oidcToken);

      const writes = github.issuedTokens.filter(issued => "contents" in issued.permissions);
      expect(response.status).toBe(403);
      expect(writes).toEqual([]);
    });
  });
});
