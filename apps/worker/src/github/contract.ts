import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import type { FakeCheckOutcome, FakeGitHub, FakeStatusState } from "./fake-github";
import { GitHubError, type InstallationGitHub, type MergeMethod, type RepoRef } from "./github";

/*
 * One suite of behaviour that every InstallationGitHub must have. It is run against:
 *   - FakeGitHub directly,
 *   - the real fetch client talking to the fake HTTP server,
 *   - (later, gated) the real client talking to real GitHub in a sandbox.
 * This is what keeps the fake honest: a behaviour the fake gets wrong shows up as a failure in the real-client run.
 *
 * The suite registers its tests inside whatever `describe` calls it, so each test file keeps its single
 * top-level `describe`.
 */

export interface SeedRepoOptions {
  files?: Record<string, string>;
  defaultBranch?: string;
  archived?: boolean;
  fork?: boolean;
  mergeMethods?: MergeMethod[];
}

export interface SeedPullRequestOptions {
  branch: string;
  /** Changes on the branch relative to the default branch. A null value deletes the file. */
  files?: Record<string, string | null>;
  title?: string;
  draft?: boolean;
  checks?: FakeCheckOutcome[];
  statuses?: FakeStatusState[];
}

/** Sets up state in the system under test, which the port itself cannot (and should not) do. */
export interface ContractSeed {
  /** The login that pull requests created through the port will have as their author. */
  readonly botLogin: string;
  repo(name: RepoRef, options?: SeedRepoOptions): Promise<void>;
  /** Creates a branch off the default branch, optionally with changes. Returns its head SHA. */
  branch(repo: RepoRef, branch: string, files?: Record<string, string | null>): Promise<string>;
  /** Adds a commit to an existing branch. Returns the new head SHA. */
  pushTo(repo: RepoRef, branch: string, files: Record<string, string | null>): Promise<string>;
  pullRequest(
    repo: RepoRef,
    options: SeedPullRequestOptions
  ): Promise<{ number: number; headSha: string }>;
}

export interface ContractWorld {
  github: InstallationGitHub;
  seed: ContractSeed;
  dispose?: () => Promise<void>;
}

export const fakeContractSeed = (fake: FakeGitHub): ContractSeed => ({
  botLogin: fake.botLogin,
  repo: async (name, options) => {
    fake.repo(name, options);
  },
  branch: async (repo, branch, files) => fake.seedBranch(repo, branch, files),
  pushTo: async (repo, branch, files) => fake.pushTo(repo, branch, files),
  pullRequest: async (repo, options) => fake.seedPullRequest(repo, options)
});

export const defineInstallationGitHubContract = (makeWorld: () => Promise<ContractWorld>): void => {
  describe("InstallationGitHub contract", () => {
    const repo: RepoRef = "me/app";
    let world: ContractWorld;
    let github: InstallationGitHub;
    let seed: ContractSeed;

    beforeEach(async () => {
      world = await makeWorld();
      github = world.github;
      seed = world.seed;
    });

    afterEach(async () => {
      await world.dispose?.();
    });

    describe("getRepoSettings", () => {
      it("reports the defaults of a new repo", async () => {
        await seed.repo(repo);

        const settings = await github.getRepoSettings(repo);

        expect(settings).toEqual({
          defaultBranch: "main",
          archived: false,
          fork: false,
          allowedMergeMethods: ["squash", "rebase", "merge"]
        });
      });

      it("reflects the repo's own settings, with merge methods in preference order", async () => {
        await seed.repo(repo, {
          defaultBranch: "trunk",
          archived: true,
          fork: true,
          mergeMethods: ["merge", "squash"]
        });

        const settings = await github.getRepoSettings(repo);

        expect(settings).toEqual({
          defaultBranch: "trunk",
          archived: true,
          fork: true,
          allowedMergeMethods: ["squash", "merge"]
        });
      });

      it("rejects with 404 for a repo that does not exist", async () => {
        const attempt = github.getRepoSettings("me/missing");

        await expectStatus(attempt, 404);
      });
    });

    describe("listFiles", () => {
      it("lists every file at any depth, and no directories", async () => {
        await seed.repo(repo, {
          files: {
            "bun.lock": "",
            "package.json": "{}",
            "apps/web/bun.lock": "",
            ".github/workflows/ci.yml": "x"
          }
        });

        const listing = await github.listFiles(repo, "main");

        const paths = [...listing.paths].sort();
        expect(paths).toEqual([
          ".github/workflows/ci.yml",
          "apps/web/bun.lock",
          "bun.lock",
          "package.json"
        ]);
        expect(listing.truncated).toBe(false);
      });

      it("returns nothing for an empty repo", async () => {
        await seed.repo(repo);

        const listing = await github.listFiles(repo, "main");

        expect(listing).toEqual({ paths: [], truncated: false });
      });

      it("rejects with 404 for a branch that does not exist", async () => {
        await seed.repo(repo, { files: { "a.txt": "x" } });

        const attempt = github.listFiles(repo, "missing");

        await expectStatus(attempt, 404);
      });
    });

    describe("getFile", () => {
      it("returns the content and a blob SHA", async () => {
        await seed.repo(repo, { files: { "a.txt": "hello" } });

        const file = await github.getFile(repo, "a.txt");

        expect(file?.content).toBe("hello");
        expect(file?.sha).toMatch(/^[0-9a-f]{40}$/);
      });

      it("round-trips unicode content in a path that needs encoding", async () => {
        const path = "docs/notes file.txt";
        await seed.repo(repo, { files: { [path]: "naïve café 🚀\n" } });

        const file = await github.getFile(repo, path);

        expect(file?.content).toBe("naïve café 🚀\n");
      });

      it("returns null for a missing file", async () => {
        await seed.repo(repo, { files: { "a.txt": "x" } });

        const file = await github.getFile(repo, "missing.txt");

        expect(file).toBeNull();
      });

      it("returns null for a directory", async () => {
        await seed.repo(repo, { files: { "src/a.ts": "x" } });

        const file = await github.getFile(repo, "src");

        expect(file).toBeNull();
      });

      it("returns null for a ref that does not exist", async () => {
        await seed.repo(repo, { files: { "a.txt": "x" } });

        const file = await github.getFile(repo, "a.txt", "nope");

        expect(file).toBeNull();
      });

      it("reads the file as it is on the given ref", async () => {
        await seed.repo(repo, { files: { "a.txt": "main version" } });
        await seed.branch(repo, "feature", { "a.txt": "feature version" });

        const onMain = await github.getFile(repo, "a.txt");
        const onFeature = await github.getFile(repo, "a.txt", "feature");

        expect(onMain?.content).toBe("main version");
        expect(onFeature?.content).toBe("feature version");
      });
    });

    describe("putFile", () => {
      it("creates a file on a branch, and moves the branch to the new commit", async () => {
        await seed.repo(repo);
        await seed.branch(repo, "feature");

        const result = await github.putFile(repo, {
          path: "new.txt",
          content: "hi",
          message: "add new.txt",
          branch: "feature"
        });

        const onFeature = await github.getFile(repo, "new.txt", "feature");
        const onMain = await github.getFile(repo, "new.txt");
        const head = await github.getBranchSha(repo, "feature");
        expect(onFeature?.content).toBe("hi");
        expect(onMain).toBeNull();
        expect(head).toBe(result.commitSha);
      });

      it("refuses to update an existing file without its current SHA", async () => {
        await seed.repo(repo, { files: { "a.txt": "v1" } });

        const attempt = github.putFile(repo, {
          path: "a.txt",
          content: "v2",
          message: "update",
          branch: "main"
        });

        await expectStatus(attempt, 422);
      });

      it("refuses to update an existing file with a stale SHA", async () => {
        await seed.repo(repo, { files: { "a.txt": "v1" } });

        const attempt = github.putFile(repo, {
          path: "a.txt",
          content: "v2",
          message: "update",
          branch: "main",
          sha: missingSha
        });

        await expectStatus(attempt, 409);
      });

      it("updates an existing file given its current SHA", async () => {
        await seed.repo(repo, { files: { "a.txt": "v1" } });
        const current = await github.getFile(repo, "a.txt");

        await github.putFile(repo, {
          path: "a.txt",
          content: "v2",
          message: "update",
          branch: "main",
          sha: current?.sha
        });

        const updated = await github.getFile(repo, "a.txt");
        expect(updated?.content).toBe("v2");
      });

      it("rejects with 404 for a branch that does not exist", async () => {
        await seed.repo(repo);

        const attempt = github.putFile(repo, {
          path: "a.txt",
          content: "x",
          message: "add",
          branch: "nope"
        });

        await expectStatus(attempt, 404);
      });
    });

    describe("deleteFile", () => {
      it("removes a file given its current SHA", async () => {
        await seed.repo(repo, { files: { "a.txt": "x" } });
        const current = await github.getFile(repo, "a.txt");

        await github.deleteFile(repo, {
          path: "a.txt",
          message: "remove",
          branch: "main",
          sha: current?.sha ?? ""
        });

        const after = await github.getFile(repo, "a.txt");
        expect(after).toBeNull();
      });

      it("refuses a stale SHA", async () => {
        await seed.repo(repo, { files: { "a.txt": "x" } });

        const attempt = github.deleteFile(repo, {
          path: "a.txt",
          message: "remove",
          branch: "main",
          sha: missingSha
        });

        await expectStatus(attempt, 409);
      });

      it("rejects with 404 for a file that does not exist", async () => {
        await seed.repo(repo, { files: { "a.txt": "x" } });

        const attempt = github.deleteFile(repo, {
          path: "missing.txt",
          message: "remove",
          branch: "main",
          sha: missingSha
        });

        await expectStatus(attempt, 404);
      });
    });

    describe("branches", () => {
      it("getBranchSha returns the head of a branch, and null for a missing one", async () => {
        await seed.repo(repo);

        const main = await github.getBranchSha(repo, "main");
        const missing = await github.getBranchSha(repo, "nope");

        expect(main).toMatch(/^[0-9a-f]{40}$/);
        expect(missing).toBeNull();
      });

      it("creates a branch, including one with slashes in its name, at a given SHA", async () => {
        await seed.repo(repo);
        const main = await github.getBranchSha(repo, "main");

        await github.createBranch(repo, "chore/audit-fix/bun", main ?? "");

        const created = await github.getBranchSha(repo, "chore/audit-fix/bun");
        expect(created).toBe(main);
      });

      it("refuses to create a branch that already exists", async () => {
        await seed.repo(repo);
        const main = await github.getBranchSha(repo, "main");

        const attempt = github.createBranch(repo, "main", main ?? "");

        await expectStatus(attempt, 422);
      });

      it("refuses to create a branch at a SHA that does not exist", async () => {
        await seed.repo(repo);

        const attempt = github.createBranch(repo, "feature", missingSha);

        await expectStatus(attempt, 422);
      });

      it("deletes a branch", async () => {
        await seed.repo(repo);
        await seed.branch(repo, "chore/audit-fix/bun");

        await github.deleteBranch(repo, "chore/audit-fix/bun");

        const after = await github.getBranchSha(repo, "chore/audit-fix/bun");
        expect(after).toBeNull();
      });

      it("treats deleting a branch that is already gone as a no-op", async () => {
        await seed.repo(repo);

        await github.deleteBranch(repo, "never-existed");
      });
    });

    describe("getCommit", () => {
      it("returns the SHA and message", async () => {
        await seed.repo(repo);
        await seed.branch(repo, "feature");
        const { commitSha } = await github.putFile(repo, {
          path: "a.txt",
          content: "x",
          message: "add a.txt\n\nmore detail",
          branch: "feature"
        });

        const commit = await github.getCommit(repo, commitSha);

        expect(commit.sha).toBe(commitSha);
        expect(commit.message).toBe("add a.txt\n\nmore detail");
      });

      it("rejects for a commit that does not exist", async () => {
        await seed.repo(repo);

        const attempt = github.getCommit(repo, missingSha);

        await expect(attempt).rejects.toBeInstanceOf(GitHubError);
      });
    });

    describe("listCommits", () => {
      const addCommits = async (branch: string, messages: string[]): Promise<void> => {
        for (const [index, message] of messages.entries()) {
          await github.putFile(repo, {
            path: `${branch}-${index}.txt`,
            content: message,
            message,
            branch
          });
        }
      };

      it("lists the newest commits first, with their messages", async () => {
        await seed.repo(repo);
        await addCommits("main", ["first", "second", "third"]);

        const commits = await github.listCommits(repo, "main", 10);

        const messages = commits.map(commit => commit.message);
        expect(messages).toEqual(["third", "second", "first", "Initial commit"]);
      });

      it("returns no more than the limit, keeping the newest", async () => {
        await seed.repo(repo);
        await addCommits("main", ["first", "second", "third"]);

        const commits = await github.listCommits(repo, "main", 2);

        const messages = commits.map(commit => commit.message);
        expect(messages).toEqual(["third", "second"]);
      });

      it("lists the commits of the branch asked for", async () => {
        await seed.repo(repo);
        await addCommits("main", ["on main"]);
        await seed.branch(repo, "feature");
        await addCommits("feature", ["on feature"]);

        const commits = await github.listCommits(repo, "feature", 1);

        const messages = commits.map(commit => commit.message);
        expect(messages).toEqual(["on feature"]);
      });

      it("says who wrote a commit, and gives its SHA", async () => {
        await seed.repo(repo);
        const { commitSha } = await github.putFile(repo, {
          path: "a.txt",
          content: "x",
          message: "add a.txt",
          branch: "main"
        });

        const [newest] = await github.listCommits(repo, "main", 1);

        expect(newest?.sha).toBe(commitSha);
        expect(newest?.authorLogin).toBe(seed.botLogin);
      });

      it("rejects for a branch that does not exist", async () => {
        await seed.repo(repo);

        const attempt = github.listCommits(repo, "never-existed", 10);

        await expect(attempt).rejects.toBeInstanceOf(GitHubError);
      });
    });

    describe("createPullRequest", () => {
      it("opens a pull request authored by the app", async () => {
        await seed.repo(repo);
        const head = await seed.branch(repo, "feature", { "a.txt": "x" });

        const pr = await github.createPullRequest(repo, {
          title: "Title",
          body: "Body",
          head: "feature",
          base: "main"
        });

        expect(pr.number).toBeGreaterThan(0);
        expect(pr).toMatchObject({
          title: "Title",
          body: "Body",
          state: "open",
          merged: false,
          draft: false,
          headRef: "feature",
          headSha: head,
          baseRef: "main",
          authorLogin: seed.botLogin
        });
      });

      it("round-trips an empty body as an empty string", async () => {
        await seed.repo(repo);
        await seed.branch(repo, "feature", { "a.txt": "x" });

        const pr = await github.createPullRequest(repo, {
          title: "Title",
          body: "",
          head: "feature",
          base: "main"
        });

        expect(pr.body).toBe("");
      });

      it("refuses a second open pull request from the same branch", async () => {
        await seed.repo(repo);
        await seed.branch(repo, "feature", { "a.txt": "x" });
        const input = { title: "T", body: "", head: "feature", base: "main" };
        await github.createPullRequest(repo, input);

        const attempt = github.createPullRequest(repo, input);

        await expectStatus(attempt, 422);
      });

      it("refuses a branch with no changes", async () => {
        await seed.repo(repo);
        await seed.branch(repo, "same");

        const attempt = github.createPullRequest(repo, {
          title: "T",
          body: "",
          head: "same",
          base: "main"
        });

        await expectStatus(attempt, 422);
      });

      it("refuses a head branch that does not exist", async () => {
        await seed.repo(repo);

        const attempt = github.createPullRequest(repo, {
          title: "T",
          body: "",
          head: "nope",
          base: "main"
        });

        await expectStatus(attempt, 422);
      });
    });

    describe("getPullRequest", () => {
      it("returns what createPullRequest returned", async () => {
        await seed.repo(repo);
        await seed.branch(repo, "feature", { "a.txt": "x" });
        const created = await github.createPullRequest(repo, {
          title: "T",
          body: "B",
          head: "feature",
          base: "main"
        });

        const fetched = await github.getPullRequest(repo, created.number);

        expect(fetched).toEqual(created);
      });

      it("rejects with 404 for a pull request that does not exist", async () => {
        await seed.repo(repo);

        const attempt = github.getPullRequest(repo, 999);

        await expectStatus(attempt, 404);
      });
    });

    describe("findPullRequests", () => {
      const seedThree = async () => {
        await seed.repo(repo);
        await seed.pullRequest(repo, { branch: "chore/audit-fix/bun" });
        const sync = await seed.pullRequest(repo, { branch: "chore/audit-fix-sync/abc12345" });
        await github.closePullRequest(repo, sync.number);
        await seed.pullRequest(repo, { branch: "feature/x" });
      };

      it("filters by state, newest first", async () => {
        await seedThree();

        const open = await github.findPullRequests(repo, { state: "open" });
        const closed = await github.findPullRequests(repo, { state: "closed" });
        const all = await github.findPullRequests(repo, { state: "all" });

        const openHeads = open.map(pr => pr.headRef);
        const closedHeads = closed.map(pr => pr.headRef);
        const allHeads = all.map(pr => pr.headRef);
        expect(openHeads).toEqual(["feature/x", "chore/audit-fix/bun"]);
        expect(closedHeads).toEqual(["chore/audit-fix-sync/abc12345"]);
        expect(allHeads).toEqual([
          "feature/x",
          "chore/audit-fix-sync/abc12345",
          "chore/audit-fix/bun"
        ]);
      });

      it("finds by exact head branch", async () => {
        await seedThree();

        const found = await github.findPullRequests(repo, {
          state: "all",
          head: "chore/audit-fix/bun"
        });

        const heads = found.map(pr => pr.headRef);
        expect(heads).toEqual(["chore/audit-fix/bun"]);
      });

      it("finds by head branch prefix, without matching a sibling prefix", async () => {
        await seedThree();

        const found = await github.findPullRequests(repo, {
          state: "all",
          headPrefix: "chore/audit-fix/"
        });

        const heads = found.map(pr => pr.headRef);
        expect(heads).toEqual(["chore/audit-fix/bun"]);
      });

      it("returns nothing when nothing matches", async () => {
        await seedThree();

        const found = await github.findPullRequests(repo, { state: "all", head: "nope" });

        expect(found).toEqual([]);
      });
    });

    describe("closePullRequest", () => {
      it("closes an open pull request without merging it", async () => {
        await seed.repo(repo);
        const { number } = await seed.pullRequest(repo, { branch: "feature" });

        await github.closePullRequest(repo, number);

        const pr = await github.getPullRequest(repo, number);
        expect(pr.state).toBe("closed");
        expect(pr.merged).toBe(false);
      });

      it("closes with a comment", async () => {
        await seed.repo(repo);
        const { number } = await seed.pullRequest(repo, { branch: "feature" });

        await github.closePullRequest(repo, number, "Superseded");

        const pr = await github.getPullRequest(repo, number);
        expect(pr.state).toBe("closed");
      });
    });

    describe("updatePullRequestTitle", () => {
      it("changes the title and nothing else", async () => {
        await seed.repo(repo);
        const { number } = await seed.pullRequest(repo, { branch: "feature", title: "Before" });
        const original = await github.getPullRequest(repo, number);

        await github.updatePullRequestTitle(repo, number, "After");

        const updated = await github.getPullRequest(repo, number);
        expect(updated).toEqual({ ...original, title: "After" });
      });

      it("works on a closed pull request, and leaves it closed", async () => {
        await seed.repo(repo);
        const { number } = await seed.pullRequest(repo, { branch: "feature", title: "Before" });
        await github.closePullRequest(repo, number);

        await github.updatePullRequestTitle(repo, number, "[Closed] Before");

        const updated = await github.getPullRequest(repo, number);
        expect(updated).toMatchObject({ title: "[Closed] Before", state: "closed", merged: false });
      });

      it("refuses a pull request that does not exist", async () => {
        await seed.repo(repo);

        const attempt = github.updatePullRequestTitle(repo, 999, "Nope");

        await expect(attempt).rejects.toMatchObject({ name: "GitHubError", status: 404 });
      });
    });

    describe("listPullRequestFiles", () => {
      it("lists every changed path, across pages", async () => {
        await seed.repo(repo);
        const files = { "a.txt": "1", "b.txt": "2", "c.txt": "3", "d.txt": "4", "e.txt": "5" };
        const { number } = await seed.pullRequest(repo, { branch: "feature", files });

        const paths = await github.listPullRequestFiles(repo, number);

        const sorted = [...paths].sort();
        expect(sorted).toEqual(["a.txt", "b.txt", "c.txt", "d.txt", "e.txt"]);
      });

      it("includes deleted files", async () => {
        await seed.repo(repo, { files: { "old.txt": "x" } });
        const { number } = await seed.pullRequest(repo, {
          branch: "feature",
          files: { "old.txt": null, "new.txt": "y" }
        });

        const paths = await github.listPullRequestFiles(repo, number);

        const sorted = [...paths].sort();
        expect(sorted).toEqual(["new.txt", "old.txt"]);
      });
    });

    describe("listCheckRuns", () => {
      it("reports status and conclusion for every run, across pages", async () => {
        await seed.repo(repo);
        const { headSha } = await seed.pullRequest(repo, {
          branch: "feature",
          checks: ["success", "failure", "pending", "skipped", "neutral"]
        });

        const runs = await github.listCheckRuns(repo, headSha);

        const described = runs.map(run => `${run.status}:${run.conclusion}`).sort();
        expect(described).toEqual([
          "completed:failure",
          "completed:neutral",
          "completed:skipped",
          "completed:success",
          "in_progress:null"
        ]);
      });

      it("returns nothing for a commit with no checks", async () => {
        await seed.repo(repo);
        const { headSha } = await seed.pullRequest(repo, { branch: "feature" });

        const runs = await github.listCheckRuns(repo, headSha);

        expect(runs).toEqual([]);
      });
    });

    describe("getCombinedStatus", () => {
      const statusFor = async (statuses?: FakeStatusState[]) => {
        await seed.repo(repo);
        const { headSha } = await seed.pullRequest(repo, { branch: "feature", statuses });
        return github.getCombinedStatus(repo, headSha);
      };

      it("is pending with a count of zero when there are no statuses", async () => {
        const status = await statusFor();

        expect(status).toEqual({ state: "pending", totalCount: 0 });
      });

      it("is success when every status succeeded", async () => {
        const status = await statusFor(["success"]);

        expect(status).toEqual({ state: "success", totalCount: 1 });
      });

      it("is failure when any status failed", async () => {
        const status = await statusFor(["success", "failure"]);

        expect(status).toEqual({ state: "failure", totalCount: 2 });
      });

      it("is pending when one status is still pending and none failed", async () => {
        const status = await statusFor(["pending", "success"]);

        expect(status).toEqual({ state: "pending", totalCount: 2 });
      });
    });

    describe("mergePullRequest", () => {
      it("merges at the current head, closing the pull request and updating the base", async () => {
        await seed.repo(repo, { files: { "bun.lock": "old" } });
        const { number, headSha } = await seed.pullRequest(repo, {
          branch: "feature",
          files: { "bun.lock": "new" }
        });

        await github.mergePullRequest(repo, number, { sha: headSha, method: "squash" });

        const pr = await github.getPullRequest(repo, number);
        const lock = await github.getFile(repo, "bun.lock");
        expect(pr.state).toBe("closed");
        expect(pr.merged).toBe(true);
        expect(lock?.content).toBe("new");
      });

      it("refuses with 409 when the head has moved since the given SHA", async () => {
        await seed.repo(repo);
        const { number, headSha } = await seed.pullRequest(repo, { branch: "feature" });
        await seed.pushTo(repo, "feature", { "extra.txt": "sneaky" });

        const attempt = github.mergePullRequest(repo, number, { sha: headSha, method: "squash" });

        await expectStatus(attempt, 409);
        const pr = await github.getPullRequest(repo, number);
        expect(pr.state).toBe("open");
      });

      it("refuses with 405 for a merge method the repo does not allow", async () => {
        await seed.repo(repo, { mergeMethods: ["squash"] });
        const { number, headSha } = await seed.pullRequest(repo, { branch: "feature" });

        const attempt = github.mergePullRequest(repo, number, { sha: headSha, method: "merge" });

        await expectStatus(attempt, 405);
      });

      it("refuses with 405 for a pull request that is already closed", async () => {
        await seed.repo(repo);
        const { number, headSha } = await seed.pullRequest(repo, { branch: "feature" });
        await github.closePullRequest(repo, number);

        const attempt = github.mergePullRequest(repo, number, { sha: headSha, method: "squash" });

        await expectStatus(attempt, 405);
      });

      it("refuses with 405 for a draft pull request", async () => {
        await seed.repo(repo);
        const { number, headSha } = await seed.pullRequest(repo, {
          branch: "feature",
          draft: true
        });

        const attempt = github.mergePullRequest(repo, number, { sha: headSha, method: "squash" });

        await expectStatus(attempt, 405);
      });
    });
  });
};

const missingSha = "0".repeat(40);

const expectStatus = async (attempt: Promise<unknown>, status: number): Promise<void> => {
  await expect(attempt).rejects.toMatchObject({ status });
};
