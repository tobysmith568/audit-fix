import { describe, expect, it } from "bun:test";
import { format } from "prettier";
import { bun } from "../package-managers/bun";
import { npm } from "../package-managers/npm";
import type { PackageManager } from "../package-managers/package-manager";
import { createAppHarness, type AppHarness } from "../testing/app-harness";
import { checkSuiteEvent, pushEvent, type PushOptions } from "../webhooks/event-builders";
import { staggeredCron } from "../workflow/cron";
import { pipelinePath } from "../workflow/pipeline-path";
import { renderWorkflow } from "../workflow/render-workflow";
import { removalBranch } from "./decide-sync";

describe("keeping a repo's pipeline up to date", () => {
  const repoName = "me/app";

  const setUp = async (
    repoOptions: { files?: Record<string, string>; archived?: boolean; fork?: boolean } = {}
  ) => {
    const harness = await createAppHarness();
    harness.github.repo(repoName, { files: { "package.json": "{}" }, ...repoOptions });
    harness.github.install("me");
    return harness;
  };

  /** What the Worker would generate for the repo: the pipeline it is meant to have. */
  const generated = (harness: AppHarness, managers: PackageManager[]): string => {
    const brokerUrl = harness.config.publicUrl;
    const cron = staggeredCron(repoName);
    return renderWorkflow(managers, { brokerUrl, cron });
  };

  /** A person pushes to the default branch; the webhook is delivered and the queue worked through. */
  const pushToMain = async (harness: AppHarness, options: PushOptions, deliveryId?: string) => {
    const payload = pushEvent({ ref: "main", sender: "me", senderType: "User", ...options });
    const response = await harness.deliver("push", payload, deliveryId);
    await harness.drain();
    await harness.runQueue();
    return response;
  };

  const lockfilesOf = (managers: PackageManager[]): Record<string, string> => {
    const files: Record<string, string> = { "package.json": "{}" };
    for (const manager of managers) {
      files[manager.lockfile] = "lock";
    }
    return files;
  };

  const syncPullRequests = (harness: AppHarness) => {
    const all = harness.github.pullRequestsOf(repoName);
    return all.filter(pr => pr.headRef.startsWith("chore/audit-fix-sync/"));
  };
  const openSyncPullRequests = (harness: AppHarness) => {
    const all = syncPullRequests(harness);
    return all.filter(pr => pr.state === "open");
  };
  const mainFile = (harness: AppHarness) => harness.github.fileContent(repoName, pipelinePath);

  const expectSyncPrs = (harness: AppHarness, count: number) => {
    const prs = syncPullRequests(harness);
    expect(prs).toHaveLength(count);
  };
  const expectOpenSyncPrs = (harness: AppHarness, count: number) => {
    const prs = openSyncPullRequests(harness);
    expect(prs).toHaveLength(count);
  };
  const expectCreated = (harness: AppHarness, count: number) => {
    const calls = harness.github.callsTo("createPullRequest");
    expect(calls).toHaveLength(count);
  };
  /** The text is what would be generated for these managers. */
  const expectGenerated = (
    harness: AppHarness,
    actual: string | undefined,
    managers: PackageManager[]
  ) => {
    const expected = generated(harness, managers);
    expect(actual).toBe(expected);
  };
  /** The pipeline on the default branch is what would be generated, or (with undefined) is absent. */
  const expectMainPipeline = (harness: AppHarness, managers: PackageManager[] | undefined) => {
    const actual = mainFile(harness);
    if (managers === undefined) {
      expect(actual).toBeUndefined();
      return;
    }
    expectGenerated(harness, actual, managers);
  };
  const expectBranchPipeline = (
    harness: AppHarness,
    branch: string | undefined,
    managers: PackageManager[]
  ) => {
    const actual = harness.github.fileContent(repoName, pipelinePath, branch);
    expectGenerated(harness, actual, managers);
  };

  /** A lockfile appears on the default branch, and the webhook for it arrives. */
  const addLockfile = async (harness: AppHarness, lockfile: string, deliveryId?: string) => {
    harness.github.seedFiles(repoName, { [lockfile]: "lock" });
    await pushToMain(harness, { files: { added: [lockfile] } }, deliveryId);
  };

  describe("onboarding a repo that gains a lockfile", () => {
    it("opens a pull request that adds the generated pipeline, and does not merge it", async () => {
      const harness = await setUp();

      await addLockfile(harness, bun.lockfile);

      const [pr] = syncPullRequests(harness);
      const onBranch = harness.github.fileContent(repoName, pipelinePath, pr?.headRef);
      expectSyncPrs(harness, 1);
      expect(pr).toMatchObject({
        title: "Add the audit-fix pipeline",
        baseRef: "main",
        state: "open",
        merged: false,
        authorLogin: harness.github.botLogin
      });
      expect(pr?.headRef).toMatch(/^chore\/audit-fix-sync\/[0-9a-f]{8}$/);
      expectGenerated(harness, onBranch, [bun]);
      expectMainPipeline(harness, undefined);
    });

    it("tells the reader what it is, and how to decline it", async () => {
      const harness = await setUp();

      await addLockfile(harness, bun.lockfile);

      const [pr] = syncPullRequests(harness);
      expect(pr?.body).toContain(`\`${bun.lockfile}\``);
      expect(pr?.body).toContain("never merged automatically");
      expect(pr?.body).toContain("Closing it declines it");
    });

    it("covers every supported lockfile the repo has", async () => {
      const harness = await setUp({ files: { "package.json": "{}", [npm.lockfile]: "{}" } });

      await addLockfile(harness, bun.lockfile);

      const [pr] = syncPullRequests(harness);
      const onBranch = harness.github.fileContent(repoName, pipelinePath, pr?.headRef);
      expectGenerated(harness, onBranch, [bun, npm]);
    });

    it("acts with a token for that repo alone, that can write the workflows directory", async () => {
      const harness = await setUp();

      await addLockfile(harness, bun.lockfile);

      const issued = harness.github.issuedTokens.at(-1);
      expect(issued?.repositories).toEqual(["app"]);
      expect(issued?.permissions).toEqual({
        contents: "write",
        pull_requests: "write",
        workflows: "write"
      });
    });

    it("does nothing for a lockfile the tool does not support", async () => {
      const harness = await setUp();
      harness.github.seedFiles(repoName, { "pnpm-lock.yaml": "x" });

      await pushToMain(harness, { files: { added: ["pnpm-lock.yaml"] } });

      expectSyncPrs(harness, 0);
      expect(harness.queue.sent).toEqual([]);
    });

    it("does nothing for a lockfile that is only in a subdirectory", async () => {
      const harness = await setUp();
      harness.github.seedFiles(repoName, { "packages/a/bun.lock": "x" });

      await pushToMain(harness, { files: { added: ["packages/a/bun.lock"] } });

      expect(harness.queue.sent).toEqual([]);
      expectSyncPrs(harness, 0);
    });

    it("does nothing when a lockfile is added on another branch", async () => {
      const harness = await setUp();

      await pushToMain(harness, { ref: "feature/x", files: { added: [bun.lockfile] } });

      expect(harness.queue.sent).toEqual([]);
    });

    it("does nothing when a lockfile is only modified, as every merged audit-fix pull request does", async () => {
      const harness = await setUp({ files: { "package.json": "{}", [bun.lockfile]: "lock" } });
      harness.github.seedFiles(repoName, { [bun.lockfile]: "lock v2" });

      await pushToMain(harness, { files: { modified: [bun.lockfile] } });

      expect(harness.queue.sent).toEqual([]);
    });

    it("never touches a repo whose owner is not allowed", async () => {
      const harness = await setUp();
      harness.github.repo("stranger/app", { files: { [bun.lockfile]: "x" } });
      harness.github.install("stranger");

      const payload = pushEvent({
        repo: "stranger/app",
        ref: "main",
        sender: "stranger",
        files: { added: [bun.lockfile] }
      });
      await harness.deliver("push", payload);
      await harness.drain();
      await harness.runQueue();

      expect(harness.queue.sent).toEqual([]);
      const strangers = harness.github.pullRequestsOf("stranger/app");
      expect(strangers).toEqual([]);
    });
  });

  describe("never merging what it proposes", () => {
    it("leaves a pipeline pull request open however green its checks and whoever opened it", async () => {
      const harness = await setUp();
      await addLockfile(harness, bun.lockfile);
      const [pr] = syncPullRequests(harness);
      harness.github.seedCheckRuns(repoName, pr?.headSha ?? "", ["success", "success"]);
      const payload = checkSuiteEvent({ sha: pr?.headSha ?? "", branch: pr?.headRef ?? "" });

      await harness.deliver("check_suite", payload);
      await harness.drain();

      const merges = harness.github.callsTo("mergePullRequest");
      expect(merges).toEqual([]);
      expectOpenSyncPrs(harness, 1);
      expectMainPipeline(harness, undefined);
    });
  });

  describe("when the same thing is heard more than once", () => {
    it("leaves one pull request when the delivery is redelivered", async () => {
      const harness = await setUp();
      harness.github.seedFiles(repoName, { [bun.lockfile]: "lock" });
      await pushToMain(harness, { files: { added: [bun.lockfile] } }, "delivery-1");

      await pushToMain(harness, { files: { added: [bun.lockfile] } }, "delivery-1");

      expectSyncPrs(harness, 1);
      expectCreated(harness, 1);
    });

    it("leaves one pull request when the same job is run twice", async () => {
      const harness = await setUp();
      await addLockfile(harness, bun.lockfile);
      const [job] = harness.queue.sent;

      harness.queue.sendBatch(job ? [job] : []);
      await harness.runQueue();

      expectSyncPrs(harness, 1);
      expectCreated(harness, 1);
    });

    it("leaves exactly one open pull request when two runs race, once any failure has been retried", async () => {
      const harness = await setUp();
      harness.github.seedFiles(repoName, { [bun.lockfile]: "lock" });
      const payload = pushEvent({
        ref: "main",
        sender: "me",
        senderType: "User",
        files: { added: [bun.lockfile] }
      });
      await harness.deliver("push", payload, "delivery-a");
      await harness.deliver("push", payload, "delivery-b");
      await harness.drain();
      const jobs = harness.queue.take();
      expect(jobs).toHaveLength(2);
      const { runSyncJob } = await import("./sync-jobs");
      const deps = {
        config: harness.config,
        logger: harness.logger,
        appGitHub: harness.github,
        installationGitHub: () => harness.github,
        queue: harness.queue
      };

      const firstRound = jobs.map(job => runSyncJob(job, deps));
      await Promise.allSettled(firstRound);
      // A job that collided is retried by the queue; here that is simply running it again.
      const secondRound = jobs.map(job => runSyncJob(job, deps));
      await Promise.allSettled(secondRound);

      const open = openSyncPullRequests(harness);
      expect(open).toHaveLength(1);
      expectBranchPipeline(harness, open[0]?.headRef, [bun]);
    });
  });

  describe("when the person declines", () => {
    it("never proposes it again, however often the repo is looked at", async () => {
      const harness = await setUp();
      await addLockfile(harness, bun.lockfile);
      const [pr] = syncPullRequests(harness);
      await harness.github.closePullRequest(repoName, pr?.number ?? 0);

      await harness.sweep();
      await harness.runQueue();
      await addLockfile(harness, npm.lockfile);
      await harness.sweep();
      await harness.runQueue();

      const declined = syncPullRequests(harness).filter(
        candidate => candidate.number === pr?.number
      );
      expectSyncPrs(harness, 1);
      expect(declined[0]?.state).toBe("closed");
      expectOpenSyncPrs(harness, 0);
    });

    it("says why it did nothing", async () => {
      const harness = await setUp();
      await addLockfile(harness, bun.lockfile);
      const [pr] = syncPullRequests(harness);
      await harness.github.closePullRequest(repoName, pr?.number ?? 0);

      await harness.sweep();
      await harness.runQueue();

      const skips = harness.logger.find("info", "sync skipped");
      const reasons = skips.map(entry => String(entry.fields["reason"]));
      expect(reasons).toContain(
        `pull request #${pr?.number} was closed, so the pipeline stays off`
      );
    });

    it("stays off for good when the pipeline was merged and the owner later deleted the file", async () => {
      const harness = await setUp();
      await addLockfile(harness, bun.lockfile);
      const [pr] = syncPullRequests(harness);
      await harness.github.mergePullRequest(repoName, pr?.number ?? 0, {
        sha: pr?.headSha ?? "",
        method: "squash"
      });
      harness.github.seedFiles(repoName, { [pipelinePath]: null });

      await harness.sweep();
      await harness.runQueue();

      expectSyncPrs(harness, 1);
      expectMainPipeline(harness, undefined);
    });
  });

  describe("when a pipeline that is in place drifts", () => {
    const withPipeline = async (managerList: PackageManager[] = [bun]) => {
      const harness = await setUp({
        files: lockfilesOf(managerList)
      });
      harness.github.seedFiles(repoName, { [pipelinePath]: generated(harness, managerList) });
      return harness;
    };
    const editPipeline = async (harness: AppHarness, edit: (text: string) => string) => {
      const current = mainFile(harness) ?? "";
      harness.github.seedFiles(repoName, { [pipelinePath]: edit(current) });
      await pushToMain(harness, { files: { modified: [pipelinePath] } });
    };

    it("proposes restoring it when it is edited by hand, and does not merge that", async () => {
      const harness = await withPipeline();

      await editPipeline(harness, text => text.replace("bun install", "bun install --verbose"));

      const [pr] = syncPullRequests(harness);
      const onBranch = harness.github.fileContent(repoName, pipelinePath, pr?.headRef);
      expect(pr).toMatchObject({ title: "Update the audit-fix pipeline", state: "open" });
      expectGenerated(harness, onBranch, [bun]);
      const current = mainFile(harness);
      expect(current).toContain("--verbose");
    });

    it.each([
      [
        "reformatting it with Prettier",
        async (text: string) => format(text, { parser: "yaml", singleQuote: true, printWidth: 50 })
      ],
      [
        "adding comments",
        async (text: string) => `# a note\n${text.replace("jobs:", "jobs: # all of them")}`
      ],
      ["removing its comments", async (text: string) => text.replace(/^#.*\n/gm, "")],
      [
        "a dependency bot bumping the action pins",
        async (text: string) =>
          text.replace(/(uses: [^@\s]+)@[0-9a-f]{40}/g, `$1@${"f".repeat(40)}`)
      ]
    ])("proposes nothing for %s", async (_name, edit) => {
      const harness = await withPipeline();
      const edited = await edit(mainFile(harness) ?? "");
      harness.github.seedFiles(repoName, { [pipelinePath]: edited });

      await pushToMain(harness, { files: { modified: [pipelinePath] } });

      expectSyncPrs(harness, 0);
      const skips = harness.logger.find("info", "sync skipped");
      const reasons = skips.map(entry => entry.fields["reason"]);
      expect(reasons).toContain("the pipeline is up to date");
    });

    it("proposes nothing for a pipeline that is exactly right", async () => {
      const harness = await withPipeline();

      await pushToMain(harness, { files: { modified: [pipelinePath] } });

      expectSyncPrs(harness, 0);
    });

    it("proposes nothing after its own pull request is merged, because the merge made it right", async () => {
      const harness = await setUp({ files: { "package.json": "{}" } });
      await addLockfile(harness, bun.lockfile);
      const [pr] = syncPullRequests(harness);
      await harness.github.mergePullRequest(repoName, pr?.number ?? 0, {
        sha: pr?.headSha ?? "",
        method: "squash"
      });

      await pushToMain(harness, { files: { added: [pipelinePath] } });

      expectSyncPrs(harness, 1);
      expectMainPipeline(harness, [bun]);
    });

    it("proposes again when a merged pull request's pipeline has drifted since", async () => {
      const harness = await setUp({ files: { "package.json": "{}" } });
      await addLockfile(harness, bun.lockfile);
      const [first] = syncPullRequests(harness);
      await harness.github.mergePullRequest(repoName, first?.number ?? 0, {
        sha: first?.headSha ?? "",
        method: "squash"
      });
      await harness.github.deleteBranch(repoName, first?.headRef ?? "");

      await editPipeline(harness, text => text.replace("bun install", "bun install --verbose"));

      expectOpenSyncPrs(harness, 1);
      expectSyncPrs(harness, 2);
    });

    it("leaves a stale branch from a merged version alone until it needs it, then rebuilds it", async () => {
      const harness = await setUp({ files: { "package.json": "{}" } });
      await addLockfile(harness, bun.lockfile);
      const [first] = syncPullRequests(harness);
      await harness.github.mergePullRequest(repoName, first?.number ?? 0, {
        sha: first?.headSha ?? "",
        method: "squash"
      });
      // The merged branch is not deleted, as when the repo does not delete branches on merge.

      await editPipeline(harness, text => text.replace("bun install", "bun install --verbose"));

      const [newest] = syncPullRequests(harness);
      expect(newest?.state).toBe("open");
      expectBranchPipeline(harness, newest?.headRef, [bun]);
    });

    it("does not propose the same restoration twice while the first is open", async () => {
      const harness = await withPipeline();
      await editPipeline(harness, text => text.replace("bun install", "bun install --verbose"));

      await editPipeline(harness, text => `${text}\n# and again`);

      expectSyncPrs(harness, 1);
    });

    it("never restores a version the person closed, even if the file drifts again", async () => {
      const harness = await withPipeline();
      await editPipeline(harness, text => text.replace("bun install", "bun install --verbose"));
      const [pr] = syncPullRequests(harness);
      await harness.github.closePullRequest(repoName, pr?.number ?? 0);

      await editPipeline(harness, text => text.replace("--verbose", "--silent"));
      await harness.sweep();
      await harness.runQueue();

      expectSyncPrs(harness, 1);
      expectOpenSyncPrs(harness, 0);
    });

    it("extends the pipeline to a lockfile that is added later", async () => {
      const harness = await withPipeline([bun]);

      await addLockfile(harness, npm.lockfile);

      const [pr] = syncPullRequests(harness);
      expect(pr?.title).toBe("Update the audit-fix pipeline");
      expectBranchPipeline(harness, pr?.headRef, [bun, npm]);
    });

    it("replaces an out-of-date open proposal with a new one, and closes the old one saying so", async () => {
      const harness = await setUp();
      await addLockfile(harness, bun.lockfile);
      const [bunOnly] = syncPullRequests(harness);

      await addLockfile(harness, npm.lockfile);

      const open = openSyncPullRequests(harness);
      const comments = harness.github.commentsOn(repoName, bunOnly?.number ?? 0);
      expect(open).toHaveLength(1);
      expect(open[0]?.number).not.toBe(bunOnly?.number);
      expectBranchPipeline(harness, open[0]?.headRef, [bun, npm]);
      expect(comments).toEqual([
        `Superseded by #${open[0]?.number}, which proposes the current version of the pipeline.`
      ]);
    });

    it("marks the replaced proposal's title, so it is never mistaken for one a person declined", async () => {
      const harness = await setUp();
      await addLockfile(harness, bun.lockfile);
      const [bunOnly] = syncPullRequests(harness);

      await addLockfile(harness, npm.lockfile);

      const replaced = harness.github
        .pullRequestsOf(repoName)
        .find(pr => pr.number === bunOnly?.number);
      expect(replaced).toMatchObject({
        state: "closed",
        title: "[Superseded] Add the audit-fix pipeline"
      });
    });

    it("proposes a version again that was replaced earlier, when the repo returns to it", async () => {
      const harness = await setUp();
      await addLockfile(harness, bun.lockfile);
      await addLockfile(harness, npm.lockfile);
      // The bun lockfile goes, so the pipeline should cover only npm, which replaces the bun and npm proposal.
      harness.github.seedFiles(repoName, { [bun.lockfile]: null });
      await pushToMain(harness, { files: { removed: [bun.lockfile] } });
      const afterRemoval = openSyncPullRequests(harness);

      await addLockfile(harness, bun.lockfile);

      const open = openSyncPullRequests(harness);
      expect(afterRemoval).toHaveLength(1);
      expect(open).toHaveLength(1);
      expectBranchPipeline(harness, open[0]?.headRef, [bun, npm]);
    });

    it("still opens the new proposal when closing the old one fails", async () => {
      const harness = await setUp();
      await addLockfile(harness, bun.lockfile);
      harness.github.failNext("closePullRequest", 500, "Server Error");

      await addLockfile(harness, npm.lockfile);

      const [warning] = harness.logger.find("warn", "sync pull request not closed");
      expectSyncPrs(harness, 2);
      expect(warning?.fields["error"]).toBe("Server Error");
    });
  });

  describe("when the last lockfile goes", () => {
    const withBunPipeline = async () => {
      const harness = await setUp({ files: { "package.json": "{}", [bun.lockfile]: "lock" } });
      harness.github.seedFiles(repoName, { [pipelinePath]: generated(harness, [bun]) });
      return harness;
    };
    const removeLockfile = async (harness: AppHarness) => {
      harness.github.seedFiles(repoName, { [bun.lockfile]: null });
      await pushToMain(harness, { files: { removed: [bun.lockfile] } });
    };

    it("proposes removing the pipeline, and does not merge that", async () => {
      const harness = await withBunPipeline();

      await removeLockfile(harness);

      const [pr] = syncPullRequests(harness);
      const onBranch = harness.github.fileContent(repoName, pipelinePath, pr?.headRef);
      expect(pr).toMatchObject({
        title: "Remove the audit-fix pipeline",
        state: "open",
        headRef: removalBranch()
      });
      expect(onBranch).toBeUndefined();
      expectMainPipeline(harness, [bun]);
    });

    it("proposes nothing when another supported lockfile remains", async () => {
      const harness = await withBunPipeline();
      harness.github.seedFiles(repoName, { [npm.lockfile]: "{}" });

      await removeLockfile(harness);

      const [pr] = syncPullRequests(harness);
      expect(pr?.title).toBe("Update the audit-fix pipeline");
    });

    it("never proposes the removal again once it was closed", async () => {
      const harness = await withBunPipeline();
      await removeLockfile(harness);
      const [pr] = syncPullRequests(harness);
      await harness.github.closePullRequest(repoName, pr?.number ?? 0);

      await harness.sweep();
      await harness.runQueue();

      expectSyncPrs(harness, 1);
      expectOpenSyncPrs(harness, 0);
    });

    it("brings the pipeline back when a lockfile returns after the removal was merged", async () => {
      const harness = await withBunPipeline();
      await removeLockfile(harness);
      const [removal] = syncPullRequests(harness);
      await harness.github.mergePullRequest(repoName, removal?.number ?? 0, {
        sha: removal?.headSha ?? "",
        method: "squash"
      });

      await addLockfile(harness, bun.lockfile);

      const open = openSyncPullRequests(harness);
      expectMainPipeline(harness, undefined);
      expect(open).toHaveLength(1);
      expect(open[0]?.title).toBe("Add the audit-fix pipeline");
    });

    it("proposes nothing for a repo with no lockfile and no pipeline", async () => {
      const harness = await setUp();

      await harness.sweep();
      await harness.runQueue();

      expectSyncPrs(harness, 0);
    });
  });

  describe("repos that are left alone", () => {
    it.each([
      ["an archived repo", { archived: true }],
      ["a fork", { fork: true }]
    ])("%s, even with a lockfile and no pipeline", async (_name, options) => {
      const harness = await setUp({
        files: { "package.json": "{}", [bun.lockfile]: "lock" },
        ...options
      });

      await harness.sweep();
      await harness.runQueue();

      expectSyncPrs(harness, 0);
      const branches = harness.github.branchNames(repoName);
      expect(branches).toEqual(["main"]);
    });

    it("a repo with no commits", async () => {
      const harness = await createAppHarness();
      harness.github.repo(repoName);
      harness.github.install("me");

      await harness.sweep();
      await harness.runQueue();

      expectSyncPrs(harness, 0);
    });
  });

  describe("when GitHub fails part way", () => {
    it("picks up where it left off on the next run, with one pull request", async () => {
      const harness = await setUp();
      harness.github.seedFiles(repoName, { [bun.lockfile]: "lock" });
      harness.github.failNext("createPullRequest", 500, "Server Error");
      const payload = pushEvent({
        ref: "main",
        sender: "me",
        senderType: "User",
        files: { added: [bun.lockfile] }
      });
      await harness.deliver("push", payload);
      await harness.drain();
      const [job] = harness.queue.take();
      const { runSyncJob } = await import("./sync-jobs");
      const deps = {
        config: harness.config,
        logger: harness.logger,
        appGitHub: harness.github,
        installationGitHub: () => harness.github,
        queue: harness.queue
      };

      const firstAttempt = runSyncJob(job as NonNullable<typeof job>, deps);
      await expect(firstAttempt).rejects.toMatchObject({ status: 500 });
      const leftover = harness.github
        .branchNames(repoName)
        .filter(name => name.startsWith("chore/audit-fix-sync/"));
      await runSyncJob(job as NonNullable<typeof job>, deps);

      expect(leftover).toHaveLength(1);
      expectSyncPrs(harness, 1);
      const [pr] = syncPullRequests(harness);
      expectBranchPipeline(harness, pr?.headRef, [bun]);
    });

    it("does not throw when the installation is gone, because there is nothing to retry", async () => {
      const harness = await setUp();
      harness.github.seedFiles(repoName, { [bun.lockfile]: "lock" });
      harness.github.failNext("createInstallationToken", 404, "Not Found");

      await pushToMain(harness, { files: { added: [bun.lockfile] } });

      const [entry] = harness.logger.find("warn", "sync skipped");
      expect(entry?.fields["reason"]).toBe("the app cannot act on the repository (404)");
      expectSyncPrs(harness, 0);
    });
  });

  describe("within the free plan's budget of 50 requests per invocation", () => {
    const requestsFor = async (harness: AppHarness) => {
      const before = harness.github.calls.length;
      await harness.runQueue();
      return harness.github.calls.length - before;
    };

    it("a repo that is already in order costs a handful", async () => {
      const harness = await setUp({ files: { "package.json": "{}", [bun.lockfile]: "lock" } });
      harness.github.seedFiles(repoName, { [pipelinePath]: generated(harness, [bun]) });
      await harness.queue.send({ kind: "sync-repo", repo: repoName, installationId: 1001 });

      const requests = await requestsFor(harness);

      expect(requests).toBeLessThanOrEqual(5);
    });

    it("a repo that needs a pull request stays well inside the limit", async () => {
      const harness = await setUp({ files: { "package.json": "{}", [bun.lockfile]: "lock" } });
      await harness.queue.send({ kind: "sync-repo", repo: repoName, installationId: 1001 });

      const requests = await requestsFor(harness);

      expect(requests).toBeLessThanOrEqual(20);
    });
  });
});
