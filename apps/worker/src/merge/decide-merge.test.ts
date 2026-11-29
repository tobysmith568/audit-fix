import { describe, expect, it } from "bun:test";
import type { CheckRun, MergeMethod, PullRequest } from "../github/github";
import { decideMerge, type MergeFacts } from "./decide-merge";

describe("decideMerge", () => {
  const botLogin = "audit-fix-test[bot]";
  const headSha = "a".repeat(40);
  const green: CheckRun = { name: "test", status: "completed", conclusion: "success" };

  const pullRequest = (overrides: Partial<PullRequest> = {}): PullRequest => ({
    number: 7,
    title: "fix(deps): bun audit fix",
    body: "",
    state: "open",
    merged: false,
    draft: false,
    headRef: "chore/audit-fix/bun",
    headSha,
    baseRef: "main",
    authorLogin: botLogin,
    ...overrides
  });

  /** A pull request that should merge, which each test spoils in one way. */
  const facts = (overrides: Partial<MergeFacts> = {}): MergeFacts => ({
    eventSha: headSha,
    botLogin,
    defaultBranch: "main",
    allowedMergeMethods: ["squash", "rebase", "merge"],
    pullRequest: pullRequest(),
    changedFiles: ["bun.lock"],
    checkRuns: [green],
    combinedStatus: { state: "pending", totalCount: 0 },
    ...overrides
  });

  const decide = (overrides: Partial<MergeFacts> = {}) => {
    const subject = facts(overrides);
    return decideMerge(subject);
  };
  const decideWithPr = (changes: Partial<PullRequest>) => {
    const changed = pullRequest(changes);
    return decide({ pullRequest: changed });
  };
  const checks = (...runs: CheckRun[]) => decide({ checkRuns: runs });

  describe("merges", () => {
    it("a green audit-fix pull request, at its head, with the method chosen from the repo's", () => {
      const decision = decide();

      expect(decision).toEqual({ kind: "merge", sha: headSha, method: "squash" });
    });

    it.each<[MergeMethod[], MergeMethod]>([
      [["rebase", "merge"], "rebase"],
      [["merge"], "merge"]
    ])("using whichever of %p the repo allows", (allowed, expected) => {
      const decision = decide({ allowedMergeMethods: allowed });

      expect(decision).toEqual({ kind: "merge", sha: headSha, method: expected });
    });

    it("when it changes package.json as well as the lockfile, as a pinned fix does", () => {
      const decision = decide({ changedFiles: ["package.json", "bun.lock"] });

      expect(decision.kind).toBe("merge");
    });

    it("a lockfile in a subdirectory, from its own branch", () => {
      const decision = decide({
        pullRequest: pullRequest({ headRef: "chore/audit-fix/apps-web-bun-lock" }),
        changedFiles: ["apps/web/package.json", "apps/web/bun.lock"]
      });

      expect(decision).toEqual({ kind: "merge", sha: headSha, method: "squash" });
    });

    it("when it changes only one of the manager's files", () => {
      const decision = decide({ changedFiles: ["package.json"] });

      expect(decision.kind).toBe("merge");
    });

    it.each(["neutral", "skipped"])("when a check concluded %s", conclusion => {
      const decision = checks(green, { name: "optional", status: "completed", conclusion });

      expect(decision.kind).toBe("merge");
    });

    it("with several green checks", () => {
      const decision = checks(green, { ...green, name: "lint" }, { ...green, name: "build" });

      expect(decision.kind).toBe("merge");
    });

    it("when statuses exist and are all successful", () => {
      const decision = decide({ combinedStatus: { state: "success", totalCount: 2 } });

      expect(decision.kind).toBe("merge");
    });

    it("ignoring GitHub's 'pending' for a commit that has no statuses at all", () => {
      const decision = decide({ combinedStatus: { state: "pending", totalCount: 0 } });

      expect(decision.kind).toBe("merge");
    });

    it("an npm audit-fix pull request, with the npm manager's own files", () => {
      const decision = decide({
        pullRequest: pullRequest({ headRef: "chore/audit-fix/npm" }),
        changedFiles: ["package-lock.json"]
      });

      expect(decision.kind).toBe("merge");
    });

    it("by the head the pull request has now, so the merge can be refused if it moves", () => {
      const decision = decide();

      expect(decision).toMatchObject({ sha: headSha });
    });
  });

  describe("does not merge, and says why, when", () => {
    it.each<[string, Partial<PullRequest>, string]>([
      ["it is closed", { state: "closed" }, "the pull request is closed"],
      [
        "it is already merged",
        { state: "closed", merged: true },
        "the pull request is already merged"
      ],
      ["it is a draft", { draft: true }, "the pull request is a draft"],
      [
        "it is from a branch that is not an audit-fix branch",
        { headRef: "feature/x" },
        "the pull request is not from an audit-fix branch"
      ],
      [
        "it is from a branch that only starts like one",
        { headRef: "chore/audit-fixes/bun" },
        "the pull request is not from an audit-fix branch"
      ],
      [
        "it was opened by a person using an audit-fix branch",
        { authorLogin: "mallory" },
        `the pull request was opened by mallory, not ${botLogin}`
      ],
      [
        "it was opened by some other app",
        { authorLogin: "dependabot[bot]" },
        `the pull request was opened by dependabot[bot], not ${botLogin}`
      ],
      [
        "it targets a branch other than the default",
        { baseRef: "release" },
        "the pull request targets release, not the default branch"
      ]
    ])("%s", (_name, changes, reason) => {
      const decision = decideWithPr(changes);

      expect(decision).toEqual({ kind: "skip", reason });
    });

    it("the event is for an older commit than the pull request's head", () => {
      const decision = decide({ eventSha: "b".repeat(40) });

      expect(decision).toEqual({
        kind: "skip",
        reason: "the event is for a commit that is no longer the head of the pull request"
      });
    });

    it("the pull request changes no files", () => {
      const decision = decide({ changedFiles: [] });

      expect(decision).toEqual({ kind: "skip", reason: "the pull request changes no files" });
    });

    it.each([
      [".github/workflows/audit-fix.yml"],
      [".github/workflows/ci.yml"],
      [".github/workflows/nested/deploy.yml"]
    ])("it changes the workflow file %s, even alongside the lockfile", file => {
      const decision = decide({ changedFiles: ["bun.lock", file] });

      expect(decision).toEqual({
        kind: "skip",
        reason: `the pull request changes ${file}, and workflow changes are never auto-merged`
      });
    });

    describe("a pull request for a lockfile in a subdirectory", () => {
      const nested = (changedFiles: string[], headRef = "chore/audit-fix/apps-web-bun-lock") => {
        return decide({ pullRequest: pullRequest({ headRef }), changedFiles });
      };

      it("when it changes files in more than one directory", () => {
        const decision = nested(["apps/web/bun.lock", "apps/api/bun.lock"]);

        expect(decision).toEqual({
          kind: "skip",
          reason: "the pull request changes files in more than one directory"
        });
      });

      it("when it changes the root and a subdirectory together", () => {
        const decision = nested(["bun.lock", "apps/web/bun.lock"], "chore/audit-fix/bun");

        expect(decision).toEqual({
          kind: "skip",
          reason: "the pull request changes files in more than one directory"
        });
      });

      it("when it changes a file inside the directory that is not the manager's", () => {
        const decision = nested(["apps/web/bun.lock", "apps/web/src/index.ts"]);

        expect(decision).toMatchObject({ kind: "skip" });
      });
    });

    it.each([["README.md"], ["src/index.ts"], ["sub/README.md"], ["bun.lockb"], [".npmrc"]])(
      "it also changes %s, which is not the bun manager's own file",
      file => {
        const decision = decide({ changedFiles: ["bun.lock", file] });

        expect(decision).toEqual({
          kind: "skip",
          reason: `the pull request changes ${file}, which is not one of the manager's own files`
        });
      }
    );

    it("it changes the lockfiles of two package managers at once", () => {
      const decision = decide({ changedFiles: ["bun.lock", "package-lock.json"] });

      expect(decision).toEqual({
        kind: "skip",
        reason: "the pull request changes the files of more than one package manager"
      });
    });

    it("a path only looks like a workflow directory by its prefix", () => {
      const decision = decide({ changedFiles: ["bun.lock", ".github/workflowsx/a.yml"] });

      expect(decision).toMatchObject({ kind: "skip" });
    });

    it("there are no check runs at all, because nothing has vouched for the change", () => {
      const decision = checks();

      expect(decision).toEqual({
        kind: "skip",
        reason: "there are no check runs on the head commit"
      });
    });

    it.each<["queued" | "in_progress"]>([["queued"], ["in_progress"]])(
      "a check is %s, even if the others passed",
      status => {
        const decision = checks(green, { name: "slow", status, conclusion: null });

        expect(decision).toEqual({ kind: "skip", reason: "the check slow has not finished" });
      }
    );

    it.each(["failure", "cancelled", "timed_out", "action_required", "stale", "startup_failure"])(
      "a check concluded %s",
      conclusion => {
        const decision = checks(green, { name: "bad", status: "completed", conclusion });

        expect(decision).toEqual({
          kind: "skip",
          reason: `the check bad concluded ${conclusion}`
        });
      }
    );

    it("a completed check has no conclusion", () => {
      const decision = checks({ name: "odd", status: "completed", conclusion: null });

      expect(decision).toEqual({
        kind: "skip",
        reason: "the check odd concluded with no result"
      });
    });

    it.each<["pending" | "failure"]>([["pending"], ["failure"]])(
      "statuses exist and are %s",
      state => {
        const decision = decide({ combinedStatus: { state, totalCount: 1 } });

        expect(decision).toEqual({ kind: "skip", reason: `the commit statuses are ${state}` });
      }
    );

    it("the repo allows no merge method", () => {
      const decision = decide({ allowedMergeMethods: [] });

      expect(decision).toEqual({
        kind: "skip",
        reason: "the repository allows no merge method we use"
      });
    });
  });

  it("reports the identity problem before the state of the checks, so a stranger's pull request learns nothing about them", () => {
    const decision = decide({
      pullRequest: pullRequest({ authorLogin: "mallory" }),
      checkRuns: [{ name: "x", status: "queued", conclusion: null }]
    });

    expect(decision).toMatchObject({ kind: "skip", reason: expect.stringContaining("mallory") });
  });
});
