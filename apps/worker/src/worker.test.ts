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
  describe("the cron trigger and the queue, through the real adapters", () => {
    const stoppers: (() => Promise<void>)[] = [];

    afterEach(async () => {
      for (const stop of stoppers.splice(0)) {
        await stop();
      }
    });

    /** A queue producer binding that records what it is sent, as a Cloudflare Queue would receive it. */
    const recordingQueue = () => {
      const bodies: unknown[] = [];
      const binding = {
        send: async (message: unknown) => {
          bodies.push(message);
        },
        sendBatch: async (messages: Iterable<{ body: unknown }>) => {
          for (const message of messages) {
            bodies.push(message.body);
          }
        }
      };
      return { binding, bodies };
    };

    const setUp = async (options: { withQueue?: boolean } = {}) => {
      const key = await fakeAppKey();
      const github = new FakeGitHub();
      github.repo("me/app", { files: { "package.json": "{}", "bun.lock": "lock" } });
      github.install("me");
      const api = startFakeGitHubServer(github, { app: { id: "12345", publicKey: key.publicKey } });
      stoppers.push(async () => {
        await api.stop();
      });
      const queue = recordingQueue();
      const base = await testEnv({ APP_PRIVATE_KEY: key.pkcs1Pem, GITHUB_API_URL: api.url });
      const env: Record<string, unknown> =
        options.withQueue === false ? base : { ...base, SYNC_QUEUE: queue.binding };
      const waiting: Promise<unknown>[] = [];
      const waitContext = {
        waitUntil: (task: Promise<unknown>) => {
          waiting.push(task);
        }
      };
      const finish = async () => {
        await Promise.all(waiting);
      };
      return { env, github, queue, waitContext, finish };
    };

    it("sweeps on the cron trigger, by queueing a job for each installation", async () => {
      const { env, github, queue, waitContext, finish } = await setUp();
      const [installation] = await github.listInstallations();

      await worker.scheduled({}, env, waitContext);
      await finish();

      expect(queue.bodies).toEqual([
        { kind: "sync-installation", installationId: installation?.installationId }
      ]);
    });

    it("does the work of a queued repo, and acknowledges it, over real HTTP", async () => {
      const { env, github, queue } = await setUp();
      const [installation] = await github.listInstallations();
      const acked: number[] = [];
      const batch = {
        messages: [
          {
            body: {
              kind: "sync-repo",
              repo: "me/app",
              installationId: installation?.installationId
            },
            ack: () => acked.push(1),
            retry: () => undefined
          }
        ],
        retryAll: () => undefined
      };

      await worker.queue(batch, env);

      const pullRequests = github.pullRequestsOf("me/app");
      expect(acked).toEqual([1]);
      expect(pullRequests).toHaveLength(1);
      expect(pullRequests[0]?.title).toBe("Add the audit-fix pipeline");
      expect(queue.bodies).toEqual([]);
    });

    it("fans an installation out into one message per repo", async () => {
      const { env, github, queue } = await setUp();
      github.repo("me/second", { files: { "bun.lock": "lock" } });
      const [installation] = await github.listInstallations();
      const batch = {
        messages: [
          {
            body: { kind: "sync-installation", installationId: installation?.installationId },
            ack: () => undefined,
            retry: () => undefined
          }
        ],
        retryAll: () => undefined
      };

      await worker.queue(batch, env);

      const repos = queue.bodies.map(body => (body as { repo: string }).repo).sort();
      expect(repos).toEqual(["me/app", "me/second"]);
    });

    it("keeps the jobs for later when it is misconfigured, rather than dropping them", async () => {
      const retried: (number | undefined)[] = [];
      const batch = {
        messages: [],
        retryAll: (options?: { delaySeconds?: number }) => retried.push(options?.delaySeconds)
      };

      await worker.queue(batch, { WEBHOOK_SECRET: "short" });

      expect(retried).toEqual([300]);
    });

    it("does nothing on the cron trigger when it is misconfigured", async () => {
      const waiting: Promise<unknown>[] = [];

      await worker.scheduled({}, {}, { waitUntil: task => waiting.push(task) });

      expect(waiting).toEqual([]);
    });

    it("fails the sweep with a message that says what to do when the queue was never created", async () => {
      const { env, waitContext, finish } = await setUp({ withQueue: false });

      await worker.scheduled({}, env, waitContext);

      const finished = finish();
      await expect(finished).rejects.toThrow("SYNC_QUEUE binding is missing");
    });
  });
});
