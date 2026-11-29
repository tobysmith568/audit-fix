import { describe, expect, it } from "bun:test";
import { bun } from "../package-managers/bun";
import { packageManagers } from "../package-managers/registry";
import { createAppHarness, type AppHarness } from "../testing/app-harness";
import { installationEvent, installationRepositoriesEvent } from "../webhooks/event-builders";
import { staggeredCron } from "../workflow/cron";
import { pipelinePath } from "../workflow/pipeline-path";
import { renderWorkflow } from "../workflow/render-workflow";
import { parseSyncJob, type SyncJob } from "./jobs";
import { consumeSyncMessages, type QueueMessage } from "./sync-jobs";

describe("the sweep, the queue and the installation webhooks", () => {
  const lockfileRepo = { files: { "package.json": "{}", [bun.lockfile]: "lock" } };

  const setUp = async () => {
    const harness = await createAppHarness();
    harness.github.install("me");
    return harness;
  };

  const syncPullRequestsOf = (harness: AppHarness, repo: `${string}/${string}`) => {
    const all = harness.github.pullRequestsOf(repo);
    return all.filter(pr => pr.headRef.startsWith("chore/audit-fix-sync/"));
  };

  const expectPullRequests = (harness: AppHarness, repo: `${string}/${string}`, count: number) => {
    const prs = syncPullRequestsOf(harness, repo);
    expect(prs).toHaveLength(count);
  };

  describe("the sweep", () => {
    it("queues one job per installation, and does the work of no repo itself", async () => {
      const harness = await setUp();
      const second = harness.github.install("me");
      harness.github.repo("me/a", lockfileRepo);

      await harness.sweep();

      const kinds = harness.queue.sent.map(job => job.kind);
      const methods = harness.github.calls.map(call => call.method);
      expect(kinds).toEqual(["sync-installation", "sync-installation"]);
      expect(harness.queue.sent).toContainEqual({
        kind: "sync-installation",
        installationId: second
      });
      expect(methods).toEqual(["listInstallations"]);
    });

    it("leaves out an installation on an account that is not allowed", async () => {
      const harness = await setUp();
      harness.github.install("stranger");

      await harness.sweep();

      expect(harness.queue.sent).toHaveLength(1);
    });

    it("queues nothing when the app is installed nowhere", async () => {
      const harness = await createAppHarness();

      await harness.sweep();

      expect(harness.queue.sent).toEqual([]);
      const logged = harness.logger.find("info", "sweep queued");
      expect(logged).toHaveLength(1);
    });

    it("backfills every repo that has a lockfile and no pipeline, and no others", async () => {
      const harness = await setUp();
      harness.github.repo("me/a", lockfileRepo);
      harness.github.repo("me/b", lockfileRepo);
      harness.github.repo("me/plain", { files: { "package.json": "{}" } });
      harness.github.repo("stranger/c", lockfileRepo);
      harness.github.install("stranger");

      await harness.sweep();
      const ran = await harness.runQueue();

      expectPullRequests(harness, "me/a", 1);
      expectPullRequests(harness, "me/b", 1);
      expectPullRequests(harness, "me/plain", 0);
      expectPullRequests(harness, "stranger/c", 0);
      // Two installations were queued, but only one account is allowed: one installation job, three repo jobs.
      expect(ran).toBe(4);
    });

    it("sweeping twice leaves the same pull requests as sweeping once", async () => {
      const harness = await setUp();
      harness.github.repo("me/a", lockfileRepo);

      await harness.sweep();
      await harness.runQueue();
      await harness.sweep();
      await harness.runQueue();

      expectPullRequests(harness, "me/a", 1);
      const created = harness.github.callsTo("createPullRequest");
      expect(created).toHaveLength(1);
    });

    it("proposes an update everywhere after the generated pipeline has changed", async () => {
      const harness = await setUp();
      for (const name of ["me/a", "me/b"] as const) {
        harness.github.repo(name, lockfileRepo);
        // Each repo has the pipeline an earlier version of the Worker generated, for a different broker.
        const earlier = renderWorkflow(packageManagers, {
          brokerUrl: "https://old-address.example.workers.dev",
          cron: staggeredCron(name)
        });
        harness.github.seedFiles(name, {
          [pipelinePath]: earlier,
          ".audit-fix.yml": "lockfiles:\n  - ./bun.lock\n"
        });
      }

      await harness.sweep();
      await harness.runQueue();

      for (const name of ["me/a", "me/b"] as const) {
        const [pr] = syncPullRequestsOf(harness, name);
        const proposed = harness.github.fileContent(name, pipelinePath, pr?.headRef);
        expect(pr?.title).toBe("Update the audit-fix pipeline");
        expect(proposed).toContain(harness.config.publicUrl);
        const onMain = harness.github.fileContent(name, pipelinePath);
        expect(onMain).toContain("old-address");
      }
    });

    it("shares the work among invocations: one job per repo, so no invocation handles them all", async () => {
      const harness = await setUp();
      for (let index = 0; index < 30; index += 1) {
        harness.github.repo(`me/repo-${index}`, lockfileRepo);
      }

      await harness.sweep();
      const [installationJob] = harness.queue.take();
      harness.queue.sendBatch(installationJob ? [installationJob] : []);
      await harness.runQueue();

      const repoJobs = harness.queue.sent.filter(job => job.kind === "sync-repo");
      expect(repoJobs).toHaveLength(30);
      expect(harness.queue.batches).toBeGreaterThan(0);
    });

    it("does not fail when an installation has since gone", async () => {
      const harness = await setUp();
      await harness.sweep();
      harness.github.failNext("listInstallationRepos", 404, "Not Found");

      await harness.runQueue();

      const [entry] = harness.logger.find("warn", "installation skipped");
      expect(entry?.fields["reason"]).toBe("the installation is not available (404)");
    });
  });

  describe("installation webhooks", () => {
    const deliverInstallation = async (
      harness: AppHarness,
      payload: Record<string, unknown>,
      event = "installation",
      id?: string
    ) => {
      const response = await harness.deliver(event, payload, id);
      await harness.drain();
      await harness.runQueue();
      return response;
    };

    it("backfills the repos a new installation lists, and only the allowed ones", async () => {
      const harness = await createAppHarness();
      const id = harness.github.install("me");
      harness.github.repo("me/a", lockfileRepo);
      harness.github.repo("me/b", lockfileRepo);
      harness.github.repo("me/not-listed", lockfileRepo);

      const payload = installationEvent({
        installationId: id,
        repositories: ["me/a", "me/b", "stranger/x"]
      });
      await deliverInstallation(harness, payload);

      expectPullRequests(harness, "me/a", 1);
      expectPullRequests(harness, "me/b", 1);
      expectPullRequests(harness, "me/not-listed", 0);
      expect(harness.queue.sent).toHaveLength(2);
    });

    it("looks at the whole installation when the event does not say which repos", async () => {
      const harness = await createAppHarness();
      const id = harness.github.install("me");
      harness.github.repo("me/a", lockfileRepo);
      harness.github.repo("me/b", lockfileRepo);

      const payload = installationEvent({ installationId: id });
      await deliverInstallation(harness, payload);

      expectPullRequests(harness, "me/a", 1);
      expectPullRequests(harness, "me/b", 1);
    });

    it("looks only at repos that were added to an installation", async () => {
      const harness = await createAppHarness();
      const id = harness.github.install("me");
      harness.github.repo("me/old", lockfileRepo);
      harness.github.repo("me/new", lockfileRepo);

      const payload = installationRepositoriesEvent({ installationId: id, added: ["me/new"] });
      await deliverInstallation(harness, payload, "installation_repositories");

      expectPullRequests(harness, "me/new", 1);
      expectPullRequests(harness, "me/old", 0);
    });

    it("ignores repos being removed from an installation", async () => {
      const harness = await createAppHarness();
      const id = harness.github.install("me");
      harness.github.repo("me/a", lockfileRepo);

      const payload = installationRepositoriesEvent({
        installationId: id,
        action: "removed",
        added: []
      });
      await deliverInstallation(harness, payload, "installation_repositories");

      expect(harness.queue.sent).toEqual([]);
    });

    it("leaves one pull request when the delivery is redelivered", async () => {
      const harness = await createAppHarness();
      const id = harness.github.install("me");
      harness.github.repo("me/a", lockfileRepo);
      const payload = installationEvent({ installationId: id, repositories: ["me/a"] });

      await deliverInstallation(harness, payload, "installation", "same-delivery");
      await deliverInstallation(harness, payload, "installation", "same-delivery");

      expectPullRequests(harness, "me/a", 1);
    });
  });

  describe("consuming the queue", () => {
    const messageFor = (body: unknown) => {
      const record = { acked: 0, retried: [] as (number | undefined)[] };
      const message: QueueMessage = {
        body,
        ack: () => {
          record.acked += 1;
        },
        retry: options => {
          record.retried.push(options?.delaySeconds);
        }
      };
      return { message, record };
    };
    const depsFor = (harness: AppHarness) => ({
      config: harness.config,
      logger: harness.logger,
      appGitHub: harness.github,
      installationGitHub: () => harness.github,
      queue: harness.queue
    });

    const consume = async (harness: AppHarness, messages: QueueMessage[]) => {
      const deps = depsFor(harness);
      await consumeSyncMessages(messages, deps);
    };

    it("acknowledges a job that was done", async () => {
      const harness = await setUp();
      harness.github.repo("me/a", lockfileRepo);
      const { message, record } = messageFor({
        kind: "sync-repo",
        repo: "me/a",
        installationId: 1001
      });

      await consume(harness, [message]);

      expect(record).toEqual({ acked: 1, retried: [] });
      expectPullRequests(harness, "me/a", 1);
    });

    it("asks for a job that failed to be tried again later, and says which job and why", async () => {
      const harness = await setUp();
      harness.github.repo("me/a", lockfileRepo);
      harness.github.failNext("getRepoSettings", 500, "Server Error");
      const job = { kind: "sync-repo", repo: "me/a", installationId: 1001 };
      const { message, record } = messageFor(job);

      await consume(harness, [message]);

      const [entry] = harness.logger.find("error", "sync job failed");
      expect(record).toEqual({ acked: 0, retried: [60] });
      expect(entry?.fields["job"]).toEqual(job);
      expect(entry?.fields["error"]).toBe("Server Error");
    });

    it("drops a message it cannot understand, because trying again would not help", async () => {
      const harness = await setUp();
      const { message, record } = messageFor({ kind: "something-else" });

      await consume(harness, [message]);

      const [entry] = harness.logger.find("error", "queue message not understood");
      expect(record).toEqual({ acked: 1, retried: [] });
      expect(entry).toBeDefined();
    });

    it.each([
      [null],
      ["text"],
      [{ kind: "sync-repo" }],
      [{ kind: "sync-repo", repo: "no-slash", installationId: 1 }]
    ])("drops the malformed message %p without throwing", async body => {
      const harness = await setUp();
      const { message, record } = messageFor(body);

      await consume(harness, [message]);

      expect(record.acked).toBe(1);
    });

    it("gives every message its turn, even after one fails", async () => {
      const harness = await setUp();
      harness.github.repo("me/a", lockfileRepo);
      harness.github.repo("me/b", lockfileRepo);
      harness.github.failNext("getRepoSettings", 500, "Server Error");
      const first = messageFor({ kind: "sync-repo", repo: "me/a", installationId: 1001 });
      const second = messageFor({ kind: "sync-repo", repo: "me/b", installationId: 1001 });

      await consume(harness, [first.message, second.message]);

      expect(first.record.retried).toEqual([60]);
      expect(second.record.acked).toBe(1);
      expectPullRequests(harness, "me/b", 1);
    });
  });

  describe("job messages", () => {
    it.each<SyncJob>([
      { kind: "sync-repo", repo: "me/app", installationId: 7 },
      { kind: "sync-installation", installationId: 7 }
    ])("accepts %p", job => {
      const parsed = parseSyncJob(job);

      expect(parsed).toEqual({ ok: true, job });
    });

    it("names the problem with a message it rejects", () => {
      const parsed = parseSyncJob({ kind: "sync-repo", repo: "nope", installationId: "x" });

      expect(parsed.ok).toBe(false);
      const described = JSON.stringify(parsed);
      expect(described).toContain("repo");
    });
  });
});
