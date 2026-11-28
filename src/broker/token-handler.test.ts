import { describe, expect, it } from "bun:test";
import { createAppHarness, type AppHarness } from "../testing/app-harness";

describe("POST /token", () => {
  const setUp = async (envOverrides: Record<string, string> = {}) => {
    const harness = await createAppHarness(envOverrides);
    harness.github.repo("me/app");
    harness.github.install("me");
    return harness;
  };

  const exchange = (harness: AppHarness, token: string | null, scheme = "Bearer") => {
    const headers: Record<string, string> = {};
    if (token !== null) {
      headers["authorization"] = `${scheme} ${token}`;
    }
    return harness.request("/token", { method: "POST", headers });
  };

  const bodyOf = async (response: Response): Promise<Record<string, unknown>> => {
    return (await response.json()) as Record<string, unknown>;
  };

  describe("for a scheduled run of the pipeline on the default branch", () => {
    it("returns a token that can write to that repo only", async () => {
      const harness = await setUp();
      harness.github.repo("me/other");
      const oidcToken = await harness.oidc.mint();

      const response = await exchange(harness, oidcToken);

      const body = await bodyOf(response);
      const issued = harness.github.issuedTokens.at(-1);
      expect(response.status).toBe(200);
      expect(body["token"]).toBe(issued?.token);
      expect(body["expires_at"]).toBe(issued?.expiresAt);
      expect(issued?.repositories).toEqual(["app"]);
      expect(issued?.permissions).toEqual({ contents: "write" });
    });

    it("does not let the response be cached", async () => {
      const harness = await setUp();
      const oidcToken = await harness.oidc.mint();

      const response = await exchange(harness, oidcToken);

      const cacheControl = response.headers.get("cache-control");
      expect(cacheControl).toBe("no-store");
    });

    it("reads the default branch with a token that can only read metadata, and never returns that one", async () => {
      const harness = await setUp();
      const oidcToken = await harness.oidc.mint();

      const response = await exchange(harness, oidcToken);

      const body = await bodyOf(response);
      const [lookup, final] = harness.github.issuedTokens;
      expect(harness.github.issuedTokens).toHaveLength(2);
      expect(lookup?.permissions).toEqual({ metadata: "read" });
      expect(lookup?.repositories).toEqual(["app"]);
      expect(body["token"]).toBe(final?.token);
      expect(body["token"]).not.toBe(lookup?.token);
    });

    it("accepts a manually dispatched run", async () => {
      const harness = await setUp();
      const oidcToken = await harness.oidc.mint({ event_name: "workflow_dispatch" });

      const response = await exchange(harness, oidcToken);

      expect(response.status).toBe(200);
    });

    it("follows the repo's own default branch name", async () => {
      const harness = await createAppHarness();
      harness.github.repo("me/app", { defaultBranch: "trunk" });
      harness.github.install("me");
      const oidcToken = await harness.oidc.mint({
        job_workflow_ref: "me/app/.github/workflows/audit-fix.yml@refs/heads/trunk"
      });

      const response = await exchange(harness, oidcToken);

      expect(response.status).toBe(200);
    });

    it("accepts the scheme in any case", async () => {
      const harness = await setUp();
      const oidcToken = await harness.oidc.mint();

      const response = await exchange(harness, oidcToken, "bearer");

      expect(response.status).toBe(200);
    });

    it("serves the same request twice, each time with its own token", async () => {
      const harness = await setUp();
      const oidcToken = await harness.oidc.mint();

      const first = await exchange(harness, oidcToken);
      const second = await exchange(harness, oidcToken);

      const firstBody = await bodyOf(first);
      const secondBody = await bodyOf(second);
      expect(first.status).toBe(200);
      expect(second.status).toBe(200);
      expect(firstBody["token"]).not.toBe(secondBody["token"]);
    });
  });

  describe("when the OIDC token is not acceptable", () => {
    const refusesWith401 = async (harness: AppHarness, response: Response) => {
      const body = await bodyOf(response);
      expect(response.status).toBe(401);
      expect(body["token"]).toBeUndefined();
      expect(harness.github.calls).toEqual([]);
      expect(harness.github.issuedTokens).toEqual([]);
    };

    it("refuses a request with no Authorization header", async () => {
      const harness = await setUp();

      const response = await exchange(harness, null);

      await refusesWith401(harness, response);
    });

    it("refuses an Authorization header that is not a bearer token", async () => {
      const harness = await setUp();
      const oidcToken = await harness.oidc.mint();

      const response = await exchange(harness, oidcToken, "Basic");

      await refusesWith401(harness, response);
    });

    it("refuses text that is not a token", async () => {
      const harness = await setUp();

      const response = await exchange(harness, "not-a-jwt");

      await refusesWith401(harness, response);
    });

    it("refuses a token signed with a key GitHub does not publish", async () => {
      const harness = await setUp();
      const forged = await harness.oidc.mintWithUntrustedKey();

      const response = await exchange(harness, forged);

      await refusesWith401(harness, response);
    });

    it("refuses a token minted for another audience", async () => {
      const harness = await setUp();
      const oidcToken = await harness.oidc.mint({ aud: "https://someone-elses-broker.example" });

      const response = await exchange(harness, oidcToken);

      await refusesWith401(harness, response);
    });

    it("refuses an expired token", async () => {
      const harness = await setUp();
      const oidcToken = await harness.oidc.mint({}, { expiresInSeconds: 60 });
      harness.clock.advance(5 * 60 * 1000);

      const response = await exchange(harness, oidcToken);

      await refusesWith401(harness, response);
    });

    it("logs why, without the token", async () => {
      const harness = await setUp();
      const oidcToken = await harness.oidc.mint({}, { expiresInSeconds: 60 });
      harness.clock.advance(5 * 60 * 1000);

      await exchange(harness, oidcToken);

      const [entry] = harness.logger.find("warn", "token request refused");
      const logged = JSON.stringify(harness.logger.entries);
      expect(entry?.fields["reason"]).toBe("ERR_JWT_EXPIRED");
      expect(logged).not.toContain(oidcToken);
    });
  });

  describe("when the run is not one we serve", () => {
    const refusesWith403 = async (harness: AppHarness, response: Response, reason: string) => {
      const body = await bodyOf(response);
      const writes = harness.github.issuedTokens.filter(issued => "contents" in issued.permissions);
      expect(response.status).toBe(403);
      expect(body["token"]).toBeUndefined();
      expect(body["error"]).toContain(reason);
      expect(writes).toEqual([]);
    };

    it("refuses an owner that is not allowed, without asking GitHub anything", async () => {
      const harness = await setUp();
      harness.github.repo("stranger/app");
      harness.github.install("stranger");
      const oidcToken = await harness.oidc.mint({
        repository: "stranger/app",
        repository_owner: "stranger",
        job_workflow_ref: "stranger/app/.github/workflows/audit-fix.yml@refs/heads/main"
      });

      const response = await exchange(harness, oidcToken);

      await refusesWith403(harness, response, "stranger is not allowed");
      expect(harness.github.calls).toEqual([]);
    });

    it.each(["push", "pull_request", "pull_request_target", "workflow_run"])(
      "refuses a run triggered by %s, without asking GitHub anything",
      async event => {
        const harness = await setUp();
        const oidcToken = await harness.oidc.mint({ event_name: event });

        const response = await exchange(harness, oidcToken);

        await refusesWith403(harness, response, "event");
        expect(harness.github.calls).toEqual([]);
      }
    );

    it("refuses a repository the app is not installed on", async () => {
      const harness = await setUp();
      const oidcToken = await harness.oidc.mint({
        repository: "me/not-installed",
        job_workflow_ref: "me/not-installed/.github/workflows/audit-fix.yml@refs/heads/main"
      });

      const response = await exchange(harness, oidcToken);

      await refusesWith403(harness, response, "not installed");
      expect(harness.github.issuedTokens).toEqual([]);
    });

    it("refuses a workflow on a branch other than the default branch", async () => {
      const harness = await setUp();
      const oidcToken = await harness.oidc.mint({
        job_workflow_ref: "me/app/.github/workflows/audit-fix.yml@refs/heads/attacker-branch"
      });

      const response = await exchange(harness, oidcToken);

      await refusesWith403(harness, response, "default branch");
    });

    it("refuses a workflow run from a pull request ref", async () => {
      const harness = await setUp();
      const oidcToken = await harness.oidc.mint({
        job_workflow_ref: "me/app/.github/workflows/audit-fix.yml@refs/pull/7/merge"
      });

      const response = await exchange(harness, oidcToken);

      await refusesWith403(harness, response, "default branch");
    });

    it("refuses another workflow file in the repo", async () => {
      const harness = await setUp();
      const oidcToken = await harness.oidc.mint({
        job_workflow_ref: "me/app/.github/workflows/evil.yml@refs/heads/main"
      });

      const response = await exchange(harness, oidcToken);

      await refusesWith403(harness, response, "default branch");
    });

    it("refuses a reusable workflow that lives in another repo", async () => {
      const harness = await setUp();
      const oidcToken = await harness.oidc.mint({
        job_workflow_ref: "evil/shared/.github/workflows/audit-fix.yml@refs/heads/main"
      });

      const response = await exchange(harness, oidcToken);

      await refusesWith403(harness, response, "default branch");
    });

    it("refuses a repo that was renamed away from the token's claim", async () => {
      const harness = await setUp();
      const oidcToken = await harness.oidc.mint({
        repository: "me/gone",
        job_workflow_ref: "me/gone/.github/workflows/audit-fix.yml@refs/heads/main"
      });

      const response = await exchange(harness, oidcToken);

      await refusesWith403(harness, response, "not installed");
    });

    it("logs the repository and why", async () => {
      const harness = await setUp();
      const oidcToken = await harness.oidc.mint({ event_name: "push", run_id: "99" });

      await exchange(harness, oidcToken);

      const [entry] = harness.logger.find("warn", "token request refused");
      expect(entry?.fields["repository"]).toBe("me/app");
      expect(entry?.fields["runId"]).toBe("99");
      expect(entry?.fields["reason"]).toContain("push");
    });
  });

  describe("when GitHub fails", () => {
    it("answers 502 without detail, and logs the cause, when the lookup of the installation fails", async () => {
      const harness = await setUp();
      harness.github.failNext("getInstallationForRepo", 500, "database on fire");
      const oidcToken = await harness.oidc.mint();

      const response = await exchange(harness, oidcToken);

      const text = await response.text();
      const [entry] = harness.logger.find("error", "token request failed at GitHub");
      expect(response.status).toBe(502);
      expect(text).not.toContain("database on fire");
      expect(entry?.fields["status"]).toBe(500);
      expect(entry?.fields["error"]).toBe("database on fire");
    });

    it("answers 502 when minting the token fails, and returns no token", async () => {
      const harness = await setUp();
      harness.github.failNext("createInstallationToken", 422, "nope");
      const oidcToken = await harness.oidc.mint();

      const response = await exchange(harness, oidcToken);

      const body = await bodyOf(response);
      expect(response.status).toBe(502);
      expect(body["token"]).toBeUndefined();
    });

    it("never hands out a write token when reading the default branch fails", async () => {
      const harness = await setUp();
      harness.github.failNext("getRepoSettings", 500);
      const oidcToken = await harness.oidc.mint();

      const response = await exchange(harness, oidcToken);

      const writes = harness.github.issuedTokens.filter(issued => "contents" in issued.permissions);
      expect(response.status).toBe(502);
      expect(writes).toEqual([]);
    });
  });

  describe("secrets", () => {
    it("never appear in the log, for a success or a failure", async () => {
      const harness = await setUp();
      const good = await harness.oidc.mint();
      const bad = await harness.oidc.mint({ event_name: "push" });

      const success = await exchange(harness, good);
      await exchange(harness, bad);

      const body = await bodyOf(success);
      const logged = JSON.stringify(harness.logger.entries);
      const issuedToken = String(body["token"]);
      expect(logged).not.toContain(issuedToken);
      expect(logged).not.toContain(good);
      expect(logged).not.toContain(bad);
      for (const issued of harness.github.issuedTokens) {
        expect(logged).not.toContain(issued.token);
      }
    });
  });

  describe("other requests", () => {
    it("does not answer GET", async () => {
      const harness = await setUp();

      const response = await harness.request("/token");

      expect(response.status).toBe(404);
    });
  });
});
