import { describe, expect, it } from "bun:test";
import { format } from "prettier";
import { bun } from "../package-managers/bun";
import { npm } from "../package-managers/npm";
import type { PackageManager } from "../package-managers/package-manager";
import { packageManagers } from "../package-managers/registry";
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

  /** What the Worker would generate for the repo: the pipeline it is meant to have, whatever lockfiles it has. */
  const generated = (harness: AppHarness): string => {
    const brokerUrl = harness.config.publicUrl;
    const cron = staggeredCron(repoName);
    return renderWorkflow(packageManagers, { brokerUrl, cron });
  };

  /** A config that lists these lockfiles, as paths from the repo root. */
  const configListing = (...lockfiles: string[]): string => {
    return `lockfiles:\n${lockfiles.map(path => `  - ./${path}`).join("\n")}\n`;
  };
  const configOf = (harness: AppHarness, branch?: string) => {
    return harness.github.fileContent(repoName, ".audit-fix.yml", branch);
  };
  /** Puts the pipeline and a config for these lockfiles in place, so the repo is in order. */
  const putInOrder = (harness: AppHarness, lockfiles: string[]): void => {
    harness.github.seedFiles(repoName, {
      [pipelinePath]: generated(harness),
      ".audit-fix.yml": configListing(...lockfiles)
    });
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
  /** The text is what would be generated. */
  const expectGenerated = (harness: AppHarness, actual: string | undefined) => {
    const expected = generated(harness);
    expect(actual).toBe(expected);
  };
  /** The pipeline on the default branch is what would be generated, or (with false) is absent. */
  const expectMainPipeline = (harness: AppHarness, present: boolean) => {
    const actual = mainFile(harness);
    if (!present) {
      expect(actual).toBeUndefined();
      return;
    }
    expectGenerated(harness, actual);
  };
  const expectBranchPipeline = (harness: AppHarness, branch: string | undefined) => {
    const actual = harness.github.fileContent(repoName, pipelinePath, branch);
    expectGenerated(harness, actual);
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
      expectGenerated(harness, onBranch);
      expectMainPipeline(harness, false);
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
      expectGenerated(harness, onBranch);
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

    it("does nothing for a lockfile in a place that is never searched", async () => {
      const harness = await setUp();
      harness.github.seedFiles(repoName, {
        "node_modules/dep/package.json": "{}",
        "node_modules/dep/bun.lock": "x"
      });

      await pushToMain(harness, { files: { added: ["node_modules/dep/bun.lock"] } });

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

  describe("the style of commit messages", () => {
    const people = (...messages: string[]) => {
      return messages.map(message => ({ message, authorLogin: "alice" }));
    };
    const conventionalHistory = people("feat: a", "fix: b", "chore: c", "docs: d");
    const plainHistory = people("Add a", "Fix b", "Tidy c", "Update d");

    const messagesOn = async (harness: AppHarness, branch: string | undefined) => {
      const commits = await harness.github.listCommits(repoName, branch ?? "", 5);
      return commits.map(commit => commit.message);
    };

    it("writes conventionalCommits: true and conventional commits for a repo whose commits are conventional", async () => {
      const harness = await setUp();
      harness.github.seedCommits(repoName, conventionalHistory);

      await addLockfile(harness, bun.lockfile);

      const [pr] = syncPullRequests(harness);
      const config = configOf(harness, pr?.headRef);
      expect(config).toContain("conventionalCommits: true");
      const messages = await messagesOn(harness, pr?.headRef);
      const newest = messages.slice(0, 2);
      expect(newest).toEqual([
        "chore(ci): list the lockfiles audit-fix fixes",
        "chore(ci): add the audit-fix pipeline"
      ]);
    });

    it("writes conventionalCommits: false and plain commits for a repo whose commits are plain", async () => {
      const harness = await setUp();
      harness.github.seedCommits(repoName, plainHistory);

      await addLockfile(harness, bun.lockfile);

      const [pr] = syncPullRequests(harness);
      const config = configOf(harness, pr?.headRef);
      expect(config).toContain("conventionalCommits: false");
      const messages = await messagesOn(harness, pr?.headRef);
      const newest = messages.slice(0, 2);
      expect(newest).toEqual(["List the lockfiles audit-fix fixes", "Add the audit-fix pipeline"]);
    });

    it("writes false for a repo with too little history to tell", async () => {
      const harness = await setUp();

      await addLockfile(harness, bun.lockfile);

      const [pr] = syncPullRequests(harness);
      const config = configOf(harness, pr?.headRef);
      expect(config).toContain("conventionalCommits: false");
    });

    it("ignores commits by bots, audit-fix's own among them", async () => {
      const harness = await setUp();
      const bots = ["chore(deps): a", "chore(deps): b", "chore(deps): c", "chore(deps): d"];
      const botCommits = bots.map(message => ({ message, authorLogin: "dependabot[bot]" }));
      harness.github.seedCommits(repoName, botCommits);

      await addLockfile(harness, bun.lockfile);

      const [pr] = syncPullRequests(harness);
      const config = configOf(harness, pr?.headRef);
      expect(config).toContain("conventionalCommits: false");
    });

    it("reads the commits once, and only for a repo about to get its config", async () => {
      const harness = await setUp({ files: { "package.json": "{}", [bun.lockfile]: "lock" } });
      await harness.queue.send({ kind: "sync-repo", repo: repoName, installationId: 1001 });
      await harness.runQueue();
      const reads = harness.github.callsTo("listCommits");

      expect(reads).toHaveLength(1);
      expect(reads[0]?.args).toEqual([repoName, "main", 10]);
    });

    it("does not read the commits for a repo that is already in order, or has a config", async () => {
      const harness = await setUp({ files: { "package.json": "{}", [bun.lockfile]: "lock" } });
      putInOrder(harness, [bun.lockfile]);
      await harness.queue.send({ kind: "sync-repo", repo: repoName, installationId: 1001 });
      await harness.runQueue();

      const reads = harness.github.callsTo("listCommits");
      expect(reads).toHaveLength(0);
    });

    it("leaves the person's setting alone, and follows it, when a lockfile is added later", async () => {
      const harness = await setUp({ files: { "package.json": "{}", [bun.lockfile]: "lock" } });
      harness.github.seedCommits(repoName, conventionalHistory);
      const config = `# plain, please\nconventionalCommits: false\n${configListing(bun.lockfile)}`;
      harness.github.seedFiles(repoName, {
        [pipelinePath]: generated(harness),
        ".audit-fix.yml": config
      });

      const added = { "apps/web/package.json": "{}", [`apps/web/${bun.lockfile}`]: "lock" };
      harness.github.seedFiles(repoName, added);
      await pushToMain(harness, { files: { added: Object.keys(added) } });

      const [pr] = syncPullRequests(harness);
      const edited = configOf(harness, pr?.headRef);
      expect(edited).toContain("# plain, please\nconventionalCommits: false\n");
      const messages = await messagesOn(harness, pr?.headRef);
      expect(messages[0]).toBe("Update the lockfiles audit-fix fixes");
    });

    it("leaves the same pull request and config when the same repo is synced twice", async () => {
      const harness = await setUp();
      harness.github.seedCommits(repoName, plainHistory);

      await addLockfile(harness, bun.lockfile, "delivery-1");
      const [first] = syncPullRequests(harness);
      const configAfterFirst = configOf(harness, first?.headRef);
      await harness.queue.send({ kind: "sync-repo", repo: repoName, installationId: 1001 });
      await harness.runQueue();

      expectSyncPrs(harness, 1);
      const configAfterSecond = configOf(harness, first?.headRef);
      expect(configAfterSecond).toBe(configAfterFirst);
    });
  });

  describe("lockfiles at any depth", () => {
    const nested = "apps/web";
    const nestedFiles = (directory: string, lockfile: string): Record<string, string> => ({
      [`${directory}/package.json`]: "{}",
      [`${directory}/${lockfile}`]: "lock"
    });

    it("onboards a repo whose only lockfile is in a subdirectory, listing it in the config", async () => {
      const harness = await setUp();
      const files = nestedFiles(nested, bun.lockfile);
      harness.github.seedFiles(repoName, files);

      await pushToMain(harness, { files: { added: Object.keys(files) } });

      const [pr] = syncPullRequests(harness);
      expect(pr?.title).toBe("Add the audit-fix pipeline");
      expectBranchPipeline(harness, pr?.headRef);
      const firstActual = configOf(harness, pr?.headRef);
      expect(firstActual).toContain(`lockfiles:\n  - ./${nested}/${bun.lockfile}\n`);
      expect(pr?.body).toContain(`- \`${nested}/${bun.lockfile}\``);
      expectMainPipeline(harness, false);
      const secondActual = configOf(harness);
      expect(secondActual).toBeUndefined();
    });

    it("proposes a config edit, and nothing else, for a lockfile added to a repo that is in order", async () => {
      const harness = await setUp({ files: lockfilesOf([bun]) });
      putInOrder(harness, [bun.lockfile]);
      const files = nestedFiles(nested, npm.lockfile);
      harness.github.seedFiles(repoName, files);

      await pushToMain(harness, { files: { added: Object.keys(files) } });

      const [pr] = syncPullRequests(harness);
      expect(pr?.title).toBe("Update the lockfiles audit-fix fixes");
      const actual = configOf(harness, pr?.headRef);
      expect(actual).toBe(`lockfiles:\n  - ./${bun.lockfile}\n  - ./${nested}/${npm.lockfile}\n`);
      const pipelineOnBranch = harness.github.fileContent(repoName, pipelinePath, pr?.headRef);
      const pipelineOnMain = mainFile(harness);
      expect(pipelineOnBranch).toBe(pipelineOnMain);
      expect(pr?.body).toContain(`this pull request adds \`${nested}/${npm.lockfile}\``);
      expect(pr?.body).toContain("`ignore:`");
    });

    it("keeps a person's comments and other entries when it edits the config", async () => {
      const harness = await setUp({ files: lockfilesOf([bun]) });
      harness.github.seedFiles(repoName, {
        [pipelinePath]: generated(harness),
        ".audit-fix.yml":
          "# mine\nlockfiles:\n  - ./bun.lock # the main one\nignore:\n  - ./legacy/bun.lock\n"
      });
      const files = nestedFiles(nested, bun.lockfile);
      harness.github.seedFiles(repoName, files);

      await pushToMain(harness, { files: { added: Object.keys(files) } });

      const [pr] = syncPullRequests(harness);
      const actual = configOf(harness, pr?.headRef);
      expect(actual).toBe(
        "# mine\nlockfiles:\n  - ./bun.lock # the main one\n  - ./apps/web/bun.lock\nignore:\n  - ./legacy/bun.lock\n"
      );
    });

    it("takes a lockfile that has gone out of the config", async () => {
      const files = nestedFiles(nested, bun.lockfile);
      const harness = await setUp({ files: { ...lockfilesOf([bun]), ...files } });
      putInOrder(harness, [bun.lockfile, `${nested}/${bun.lockfile}`]);
      harness.github.seedFiles(repoName, { [`${nested}/${bun.lockfile}`]: null });

      await pushToMain(harness, { files: { removed: [`${nested}/${bun.lockfile}`] } });

      const [pr] = syncPullRequests(harness);
      const actual = configOf(harness, pr?.headRef);
      expect(actual).toBe(`lockfiles:\n  - ./${bun.lockfile}\n`);
      expect(pr?.body).toContain(`it removes \`${nested}/${bun.lockfile}\``);
    });

    it("removes the pipeline when the last lockfile, nested or not, has gone", async () => {
      const files = nestedFiles(nested, bun.lockfile);
      const harness = await setUp({ files });
      putInOrder(harness, [`${nested}/${bun.lockfile}`]);
      harness.github.seedFiles(repoName, { [`${nested}/${bun.lockfile}`]: null });

      await pushToMain(harness, { files: { removed: [`${nested}/${bun.lockfile}`] } });

      const [pr] = syncPullRequests(harness);
      expect(pr).toMatchObject({
        title: "Remove the audit-fix pipeline",
        headRef: removalBranch()
      });
    });

    it("does not propose a lockfile the config ignores", async () => {
      const harness = await setUp({ files: lockfilesOf([bun]) });
      harness.github.seedFiles(repoName, {
        [pipelinePath]: generated(harness),
        ".audit-fix.yml": `lockfiles:\n  - ./${bun.lockfile}\nignore:\n  - ./${nested}/${bun.lockfile}\n`
      });
      const files = nestedFiles(nested, bun.lockfile);
      harness.github.seedFiles(repoName, files);

      await pushToMain(harness, { files: { added: Object.keys(files) } });

      expectSyncPrs(harness, 0);
    });

    it("does not propose a lockfile in a fixtures directory, but keeps one the config lists there", async () => {
      const fixture = nestedFiles("test/fixtures/app", bun.lockfile);
      const harness = await setUp({ files: { ...lockfilesOf([bun]), ...fixture } });
      putInOrder(harness, [bun.lockfile]);

      await harness.sweep();
      await harness.runQueue();
      expectSyncPrs(harness, 0);

      harness.github.seedFiles(repoName, {
        ".audit-fix.yml": configListing(bun.lockfile, `test/fixtures/app/${bun.lockfile}`)
      });
      await harness.sweep();
      await harness.runQueue();
      expectSyncPrs(harness, 0);
    });

    it("proposes nothing, and says why, when the config is not valid", async () => {
      const harness = await setUp({ files: lockfilesOf([bun]) });
      harness.github.seedFiles(repoName, {
        [pipelinePath]: generated(harness),
        ".audit-fix.yml": "lockfiles: [unclosed\n"
      });

      await harness.sweep();
      await harness.runQueue();

      expectSyncPrs(harness, 0);
      const reasons = harness.logger
        .find("info", "sync skipped")
        .map(entry => String(entry.fields["reason"]));
      expect(reasons[0]).toContain(".audit-fix.yml is not valid YAML");
    });

    it("proposes nothing when GitHub cannot list all of the repo's files", async () => {
      const harness = await setUp({ files: lockfilesOf([bun]) });
      harness.github.limitFileListings(1);

      await harness.sweep();
      await harness.runQueue();

      expectSyncPrs(harness, 0);
      const reasons = harness.logger
        .find("info", "sync skipped")
        .map(entry => String(entry.fields["reason"]));
      expect(reasons).toContain("the repository has too many files for GitHub to list in full");
    });

    it("proposes nothing for a repo with more lockfiles than it handles", async () => {
      const files: Record<string, string> = { "package.json": "{}" };
      for (let index = 0; index < 101; index += 1) {
        const directoryFiles = nestedFiles(`p${index}`, bun.lockfile);
        Object.assign(files, directoryFiles);
      }
      const harness = await setUp({ files });

      await harness.sweep();
      await harness.runQueue();

      expectSyncPrs(harness, 0);
    });

    it("is moved along by a push that only touches the config", async () => {
      const harness = await setUp({ files: lockfilesOf([bun]) });
      putInOrder(harness, [bun.lockfile]);
      harness.github.seedFiles(repoName, {
        ".audit-fix.yml": configListing(bun.lockfile, "gone/bun.lock")
      });

      await pushToMain(harness, { files: { modified: [".audit-fix.yml"] } });

      const [pr] = syncPullRequests(harness);
      const actual = configOf(harness, pr?.headRef);
      expect(actual).toBe(`lockfiles:\n  - ./${bun.lockfile}\n`);
    });

    it("leaves one pull request when the same push is delivered twice", async () => {
      const harness = await setUp();
      const files = nestedFiles(nested, bun.lockfile);
      harness.github.seedFiles(repoName, files);
      await pushToMain(harness, { files: { added: Object.keys(files) } }, "delivery-1");

      await pushToMain(harness, { files: { added: Object.keys(files) } }, "delivery-1");

      expectSyncPrs(harness, 1);
      expectCreated(harness, 1);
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
      expectMainPipeline(harness, false);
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
      expectBranchPipeline(harness, open[0]?.headRef);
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
      expectMainPipeline(harness, false);
    });
  });

  describe("when a pipeline that is in place drifts", () => {
    const withPipeline = async (managerList: PackageManager[] = [bun]) => {
      const harness = await setUp({
        files: lockfilesOf(managerList)
      });
      const lockfiles = managerList.map(manager => manager.lockfile);
      putInOrder(harness, lockfiles);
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
      expectGenerated(harness, onBranch);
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
      expect(reasons).toContain("the pipeline and the config are up to date");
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
      expectMainPipeline(harness, true);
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
      expectBranchPipeline(harness, newest?.headRef);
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

    it("extends the config to a lockfile that is added later, and leaves the pipeline as it is", async () => {
      const harness = await withPipeline([bun]);

      await addLockfile(harness, npm.lockfile);

      const [pr] = syncPullRequests(harness);
      expect(pr?.title).toBe("Update the lockfiles audit-fix fixes");
      const actual = configOf(harness, pr?.headRef);
      expect(actual).toBe(`lockfiles:\n  - ./${bun.lockfile}\n  - ./${npm.lockfile}\n`);
      expectBranchPipeline(harness, pr?.headRef);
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
      expectBranchPipeline(harness, open[0]?.headRef);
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
      expectBranchPipeline(harness, open[0]?.headRef);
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
      putInOrder(harness, [bun.lockfile]);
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
      expectMainPipeline(harness, true);
    });

    it("keeps the pipeline and updates the config when another supported lockfile remains", async () => {
      const harness = await withBunPipeline();
      harness.github.seedFiles(repoName, { [npm.lockfile]: "{}" });

      await removeLockfile(harness);

      const [pr] = syncPullRequests(harness);
      expect(pr?.title).toBe("Update the lockfiles audit-fix fixes");
      const pipelineOnBranch = harness.github.fileContent(repoName, pipelinePath, pr?.headRef);
      const pipelineOnMain = mainFile(harness);
      expect(pipelineOnBranch).toBe(pipelineOnMain);
      const actual = configOf(harness, pr?.headRef);
      expect(actual).toBe(`lockfiles:\n  - ./${npm.lockfile}\n`);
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
      expectMainPipeline(harness, false);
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
      expectBranchPipeline(harness, pr?.headRef);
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
      putInOrder(harness, [bun.lockfile]);
      await harness.queue.send({ kind: "sync-repo", repo: repoName, installationId: 1001 });

      const requests = await requestsFor(harness);

      expect(requests).toBeLessThanOrEqual(5);
    });

    it("costs no more for a repo with many lockfiles, because all of its files come in one request", async () => {
      const directories = Array.from({ length: 30 }, (_, index) => `packages/p${index}`);
      const files: Record<string, string> = { "package.json": "{}", [bun.lockfile]: "lock" };
      for (const directory of directories) {
        files[`${directory}/package.json`] = "{}";
        files[`${directory}/${bun.lockfile}`] = "lock";
      }
      const harness = await setUp({ files });
      putInOrder(harness, [
        bun.lockfile,
        ...directories.map(directory => `${directory}/${bun.lockfile}`)
      ]);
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
