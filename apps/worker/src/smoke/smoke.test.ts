import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import { createOidcTestIssuer, type OidcTestIssuer } from "../broker/mint-oidc";
import { fakeAppKey } from "../github/fake-app-key";
import { FakeGitHub } from "../github/fake-github";
import { startFakeGitHubServer, type FakeGitHubServer } from "../github/fake-github-server";
import type { RepoRef } from "../github/github";
import { packageManagers } from "../package-managers/registry";
import { systemClock } from "../platform/clock";
import { eventually, startWorkerDev, type WorkerDev } from "../testing/wrangler-dev";
import { pushEvent } from "../webhooks/event-builders";
import { signedWebhook } from "../webhooks/signed-webhook";
import { staggeredCron } from "../workflow/cron";
import { pipelinePath } from "../workflow/pipeline-path";
import { renderWorkflow } from "../workflow/render-workflow";

/**
 * Boots the real Worker in workerd, through `wrangler dev` and the repo's own wrangler.jsonc, with GitHub's API and
 * the OIDC key set replaced by fakes on localhost. Everything else in the test suite runs on Bun, so this is what
 * catches a library or API that works there but not on Cloudflare: WebCrypto key import, the `yaml` library, zod,
 * jose's remote key sets, the queue binding, and the scheduled entry point.
 *
 * It starts a real process and takes several seconds, so it only runs when asked for:  bun run smoke
 */
const enabled = process.env["SMOKE"] === "1";

describe.skipIf(!enabled)("the Worker, running in workerd", () => {
  const webhookSecret = "smoke-webhook-secret-0123456789";
  const startupMilliseconds = 120_000;

  let github: FakeGitHub;
  let api: FakeGitHubServer;
  let jwks: ReturnType<typeof Bun.serve>;
  let worker: WorkerDev;
  let issuer: OidcTestIssuer;

  beforeAll(async () => {
    const key = await fakeAppKey();
    github = new FakeGitHub();
    github.install("me");
    api = startFakeGitHubServer(github, { app: { id: "12345", publicKey: key.publicKey } });

    issuer = await createOidcTestIssuer({ clock: systemClock });
    jwks = Bun.serve({ port: 0, fetch: () => Response.json(issuer.jwks) });

    worker = await startWorkerDev({
      startupMilliseconds,
      vars: {
        APP_ID: "12345",
        // GitHub hands out PKCS#1 keys, so that is the format the Worker is given.
        APP_PRIVATE_KEY: key.pkcs1Pem,
        WEBHOOK_SECRET: webhookSecret,
        ALLOWED_OWNERS: "me",
        GITHUB_API_URL: api.url,
        OIDC_JWKS_URL: jwks.url.origin
      }
    });
    // Tokens are minted for the Worker's own address, which was only chosen when it started.
    issuer = await createOidcTestIssuer({ clock: systemClock, audience: worker.url });
    jwks.reload({ fetch: () => Response.json(issuer.jwks) });
  }, startupMilliseconds + 10_000);

  afterAll(async () => {
    await worker?.stop();
    await jwks?.stop(true);
    await api?.stop();
  });

  const deliver = async (event: string, payload: unknown, signature?: string | null) => {
    const request = await signedWebhook({
      event,
      payload,
      secret: webhookSecret,
      url: `${worker.url}/webhook`,
      ...(signature === undefined ? {} : { signature })
    });
    return fetch(request);
  };

  /** The sync pull request for a repo, once the Worker has opened one. */
  const syncPullRequest = (repo: RepoRef) => {
    const all = github.pullRequestsOf(repo);
    return all.find(pr => pr.headRef.startsWith("chore/audit-fix-sync/"));
  };

  const awaitSyncPullRequest = (repo: RepoRef) => {
    return eventually(`a sync pull request for ${repo}`, () => syncPullRequest(repo), {
      explain: worker.output
    });
  };

  /** What the Worker is meant to generate for a repo, whatever lockfiles it has. */
  const expectedPipeline = (repo: RepoRef) => {
    const cron = staggeredCron(repo);
    return renderWorkflow(packageManagers, { brokerUrl: worker.url, cron });
  };

  it("answers the health check, which means its configuration parsed", async () => {
    const response = await fetch(`${worker.url}/healthz`);

    const body: unknown = await response.json();
    expect(response.status).toBe(200);
    expect(body).toEqual({ ok: true });
  });

  it("serves a home page with an icon for the tab, and the icon it links", async () => {
    const page = await fetch(`${worker.url}/`);
    const icon = await fetch(`${worker.url}/favicon.svg`);

    const html = await page.text();
    const svg = await icon.text();
    const iconType = icon.headers.get("content-type");
    expect(page.status).toBe(200);
    expect(html).toContain("<title>audit-fix</title>");
    expect(iconType).toBe("image/svg+xml");
    expect(svg).toStartWith("<svg");
  });

  it("refuses a webhook whose signature is wrong", async () => {
    github.repo("me/forged", { files: { "package.json": "{}", "bun.lock": "lock" } });
    const payload = pushEvent({
      repo: "me/forged",
      ref: "main",
      sender: "me",
      senderType: "User",
      files: { added: ["bun.lock"] }
    });

    const response = await deliver("push", payload, "sha256=0000");

    expect(response.status).toBe(401);
    const proposals = github.pullRequestsOf("me/forged");
    expect(proposals).toEqual([]);
  });

  it("proposes the pipeline for a repo that gains a lockfile, through its queue", async () => {
    const repo = "me/pushed";
    github.repo(repo, { files: { "package.json": "{}", "bun.lock": "lock" } });
    const payload = pushEvent({
      repo,
      ref: "main",
      sender: "me",
      senderType: "User",
      files: { added: ["bun.lock"] }
    });

    const response = await deliver("push", payload);
    const proposal = await awaitSyncPullRequest(repo);

    // The webhook is acknowledged at once, and the work happens in a queue consumer afterwards.
    expect(response.status).toBe(202);
    // The file is the same bytes Bun renders, so the generator behaves identically in workerd.
    const proposed = github.fileContent(repo, pipelinePath, proposal.headRef);
    const expected = expectedPipeline(repo);
    expect(proposed).toBe(expected);
    expect(proposal.state).toBe("open");
  });

  it("proposes the pipeline for a repo nothing has touched, when the cron trigger fires", async () => {
    const repo = "me/swept";
    github.repo(repo, { files: { "package.json": "{}", "bun.lock": "lock" } });

    const response = await fetch(`${worker.url}/__scheduled?cron=41+3+*+*+*`);
    const proposal = await awaitSyncPullRequest(repo);

    expect(response.status).toBe(200);
    const proposed = github.fileContent(repo, pipelinePath, proposal.headRef);
    const expected = expectedPipeline(repo);
    expect(proposed).toBe(expected);
  });

  it("lists a repo's files at any depth in one request, and writes a config that lists a nested lockfile", async () => {
    const repo = "me/monorepo";
    const files = {
      "package.json": "{}",
      "apps/web/package.json": "{}",
      "apps/web/bun.lock": "lock"
    };
    github.repo(repo, { files });
    const payload = pushEvent({
      repo,
      ref: "main",
      sender: "me",
      senderType: "User",
      files: { added: ["apps/web/bun.lock"] }
    });

    await deliver("push", payload);
    const proposal = await awaitSyncPullRequest(repo);

    // The config is built and edited by the `yaml` library, which is what workerd has to run.
    const config = github.fileContent(repo, ".audit-fix.yml", proposal.headRef);
    expect(config).toContain("lockfiles:\n  - ./apps/web/bun.lock\n");
    const pipeline = github.fileContent(repo, pipelinePath, proposal.headRef);
    const expected = expectedPipeline(repo);
    expect(pipeline).toBe(expected);
  });

  describe("POST /token", () => {
    const exchange = (oidcToken: string) => {
      return fetch(`${worker.url}/token`, {
        method: "POST",
        headers: { authorization: `Bearer ${oidcToken}` }
      });
    };

    it("exchanges a GitHub OIDC token for an installation token scoped to the repo", async () => {
      github.repo("me/app");
      const oidcToken = await issuer.mint();

      const response = await exchange(oidcToken);

      const body = (await response.json()) as Record<string, unknown>;
      const issued = github.issuedTokens.at(-1);
      expect(response.status).toBe(200);
      expect(body["token"]).toBe(issued?.token);
      expect(issued?.repositories).toEqual(["app"]);
      expect(issued?.permissions).toEqual({ contents: "write" });
    });

    it("refuses a token signed by a key the issuer does not publish", async () => {
      github.repo("me/app");
      const issuedBefore = github.issuedTokens.length;
      const forged = await issuer.mintWithUntrustedKey();

      const response = await exchange(forged);

      expect(response.status).toBe(401);
      expect(github.issuedTokens).toHaveLength(issuedBefore);
    });
  });
});
