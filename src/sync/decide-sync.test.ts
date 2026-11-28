import { describe, expect, it } from "bun:test";
import { format } from "prettier";
import { bun } from "../package-managers/bun";
import { npm } from "../package-managers/npm";
import type { PackageManager } from "../package-managers/package-manager";
import { renderWorkflow } from "../workflow/render-workflow";
import {
  decideSync,
  planSync,
  removalBranch,
  type RepoFacts,
  type SyncHistory
} from "./decide-sync";

describe("syncing a repo's pipeline", () => {
  const render = { brokerUrl: "https://audit-fix.example.workers.dev", cron: "17 6 * * 1-5" };
  const generated = (managers: PackageManager[]) => renderWorkflow(managers, render);
  const bunPipeline = generated([bun]);
  const bunAndNpmPipeline = generated([bun, npm]);
  const removal = removalBranch();

  const facts = (overrides: Partial<RepoFacts> = {}): RepoFacts => ({
    repo: "me/app",
    archived: false,
    fork: false,
    managers: [bun],
    currentContent: null,
    render,
    ...overrides
  });
  const plan = (overrides: Partial<RepoFacts> = {}) => {
    const subject = facts(overrides);
    return planSync(subject);
  };
  const change = (overrides: Partial<RepoFacts> = {}) => {
    const result = plan(overrides);
    if (result.kind !== "change") {
      throw new Error(`Expected a change but got: ${result.reason}`);
    }
    return result;
  };

  describe("planSync", () => {
    describe("proposes creating the pipeline", () => {
      it("when there is a lockfile and no pipeline, with the generated content on a sync branch", () => {
        const result = change({ currentContent: null });

        expect(result.change).toBe("create");
        expect(result.content).toBe(bunPipeline);
        expect(result.branch).toMatch(/^chore\/audit-fix-sync\/[0-9a-f]{8}$/);
      });

      it("covering every manager the repo has", () => {
        const result = change({ managers: [bun, npm] });

        expect(result.content).toBe(bunAndNpmPipeline);
      });
    });

    describe("proposes updating the pipeline", () => {
      it("when someone changed a command", () => {
        const edited = bunPipeline.replace("bun install", "bun install --verbose");

        const result = change({ currentContent: edited });

        expect(result.change).toBe("update");
        expect(result.content).toBe(bunPipeline);
      });

      it.each([
        [
          "a permission was added",
          (text: string) => text.replace("contents: read", "contents: write")
        ],
        [
          "a step was removed",
          (text: string) => text.replace(/\n {6}- name: Create patch[\s\S]*?\n\n/, "\n\n")
        ],
        ["the schedule was changed", (text: string) => text.replace("17 6 * * 1-5", "0 0 * * *")],
        ["a job was renamed", (text: string) => text.replace("bun-fix:", "fixer:")],
        [
          "the broker was pointed elsewhere",
          (text: string) => text.replaceAll(render.brokerUrl, "https://evil.example")
        ],
        ["it was emptied", () => ""],
        ["it is not YAML", () => "name: [unclosed"],
        ["it is something else entirely", () => "just some prose"]
      ])("when %s", (_name, edit) => {
        const result = change({ currentContent: edit(bunPipeline) });

        expect(result.change).toBe("update");
      });

      it("when the repo gained a manager the pipeline does not cover", () => {
        const result = change({ managers: [bun, npm], currentContent: bunPipeline });

        expect(result.change).toBe("update");
        expect(result.content).toBe(bunAndNpmPipeline);
      });

      it("when the repo lost a manager the pipeline still covers", () => {
        const result = change({ managers: [bun], currentContent: bunAndNpmPipeline });

        expect(result.change).toBe("update");
      });
    });

    describe("proposes removing the pipeline", () => {
      it("when no supported lockfile remains but the file does", () => {
        const result = change({ managers: [], currentContent: bunPipeline });

        expect(result).toMatchObject({ change: "remove", content: null });
        expect(result.branch).toBe(removal);
      });
    });

    describe("proposes nothing", () => {
      it("when the pipeline is exactly what would be generated", () => {
        const result = plan({ currentContent: bunPipeline });

        expect(result).toEqual({ kind: "skip", reason: "the pipeline is up to date" });
      });

      it("when there is no supported lockfile and no pipeline", () => {
        const result = plan({ managers: [], currentContent: null });

        expect(result).toEqual({
          kind: "skip",
          reason: "there is no supported lockfile and no pipeline"
        });
      });

      it("for an archived repo, even one that needs the pipeline", () => {
        const result = plan({ archived: true });

        expect(result).toEqual({ kind: "skip", reason: "the repository is archived" });
      });

      it("for a fork, even one that needs the pipeline", () => {
        const result = plan({ fork: true });

        expect(result).toEqual({ kind: "skip", reason: "the repository is a fork" });
      });

      it("for an archived repo that has a pipeline but no lockfile left", () => {
        const result = plan({ archived: true, managers: [], currentContent: bunPipeline });

        expect(result.kind).toBe("skip");
      });
    });

    describe("does not count as a change", () => {
      const unchanged = (currentContent: string) => {
        const result = plan({ currentContent });
        expect(result).toEqual({ kind: "skip", reason: "the pipeline is up to date" });
      };

      it("reformatting the file with Prettier", async () => {
        const formatted = await format(bunPipeline, {
          parser: "yaml",
          singleQuote: true,
          proseWrap: "always"
        });

        unchanged(formatted);
      });

      it("reformatting it with different Prettier options", async () => {
        const formatted = await format(bunPipeline, {
          parser: "yaml",
          printWidth: 40,
          tabWidth: 4
        });

        unchanged(formatted);
      });

      it("adding or removing comments", () => {
        const commented = `# a note from the repo's owner\n${bunPipeline.replace("jobs:", "jobs: # all of them")}`;
        const stripped = bunPipeline.replace(/^#.*\n/gm, "");

        unchanged(commented);
        unchanged(stripped);
      });

      it("a dependency bot bumping every action to a different commit", () => {
        const bumped = bunPipeline.replace(/(uses: [^@\s]+)@[0-9a-f]{40}/g, `$1@${"f".repeat(40)}`);
        const retagged = bunPipeline.replace(
          /(uses: [^@\s]+)@[0-9a-f]{40}( # v[\d.]+)?/g,
          "$1@v99"
        );

        unchanged(bumped);
        unchanged(retagged);
      });

      it("reordering the keys of a mapping", () => {
        const reordered = bunPipeline.replace(
          /name: Audit fix\n\non:([\s\S]*?)\npermissions: \{\}/,
          "permissions: {}\n\nname: Audit fix\n\non:$1"
        );

        expect(reordered).not.toBe(bunPipeline);
        unchanged(reordered);
      });

      it("Windows line endings and a missing trailing newline", () => {
        const windows = bunPipeline.replaceAll("\n", "\r\n");
        const trimmed = bunPipeline.trimEnd();

        unchanged(windows);
        unchanged(trimmed);
      });
    });

    describe("names each version's branch", () => {
      it("the same for the same pipeline, whenever it is asked", () => {
        const first = change({ currentContent: null });
        const second = change({ currentContent: null });

        expect(first.branch).toBe(second.branch);
      });

      it("the same whatever a bot did to the pins, so a version is recognised after a bump", () => {
        const edited = bunPipeline.replace("bun install", "bun install --verbose");
        const bumped = edited.replace(/(uses: [^@\s]+)@[0-9a-f]{40}/g, `$1@${"f".repeat(40)}`);

        const fromEdit = change({ currentContent: edited });
        const fromBumped = change({ currentContent: bumped });

        expect(fromBumped.branch).toBe(fromEdit.branch);
      });

      it("differently for a different pipeline", () => {
        const bunOnly = change({ managers: [bun] });
        const both = change({ managers: [bun, npm] });
        const otherRepo = change({ render: { ...render, cron: "5 5 * * 1-5" } });

        expect(both.branch).not.toBe(bunOnly.branch);
        expect(otherRepo.branch).not.toBe(bunOnly.branch);
      });

      it("the same way for every removal", () => {
        const first = change({ managers: [], currentContent: bunPipeline });
        const second = change({ managers: [], currentContent: bunAndNpmPipeline });

        expect(first.branch).toBe(second.branch);
        expect(first.branch).not.toBe(change({ currentContent: null }).branch);
      });

      it("under a prefix of its own that the merge handler does not recognise as an audit-fix branch", () => {
        const result = change({ currentContent: null });

        const looksLikeAnAuditFixBranch = result.branch.startsWith("chore/audit-fix/");
        expect(looksLikeAnAuditFixBranch).toBe(false);
      });
    });
  });

  describe("decideSync", () => {
    const title = "Update the audit-fix pipeline";
    const pr = (
      number: number,
      headRef: string,
      state: "open" | "closed",
      merged = false,
      prTitle = title
    ) => ({ number, title: prTitle, headRef, state, merged });

    const noHistory: SyncHistory = { pullRequests: [], openSyncPullRequests: [] };
    const decide = (changeFacts: Partial<RepoFacts>, history: Partial<SyncHistory> = {}) => {
      const planned = change(changeFacts);
      const full = { ...noHistory, ...history };
      return { planned, decision: decideSync(planned, full) };
    };

    describe("creating the pipeline", () => {
      it("opens a pull request when the repo has never had a sync pull request", () => {
        const { planned, decision } = decide({ currentContent: null });

        expect(decision).toMatchObject({
          kind: "open",
          change: "create",
          branch: planned.branch,
          content: bunPipeline,
          title: "Add the audit-fix pipeline",
          supersede: []
        });
      });

      it("explains itself in the description", () => {
        const { decision } = decide({ currentContent: null });

        expect(decision).toMatchObject({
          body: expect.stringContaining("never merged automatically")
        });
      });

      it("skips when a pull request for this very version is open", () => {
        const planned = change({ currentContent: null });
        const history = {
          pullRequests: [pr(4, planned.branch, "open")],
          openSyncPullRequests: [pr(4, planned.branch, "open")]
        };

        const decision = decideSync(planned, history);

        expect(decision).toEqual({ kind: "skip", reason: "pull request #4 already proposes this" });
      });

      it("skips for good when a sync pull request was closed, which declines the pipeline", () => {
        const decision = decide(
          { currentContent: null },
          { pullRequests: [pr(3, "chore/audit-fix-sync/00000001", "closed")] }
        ).decision;

        expect(decision).toEqual({
          kind: "skip",
          reason: "pull request #3 was closed, so the pipeline stays off"
        });
      });

      it("skips for good when a sync pull request was merged and the file later deleted, which is opting out", () => {
        const decision = decide(
          { currentContent: null },
          { pullRequests: [pr(3, "chore/audit-fix-sync/00000001", "closed", true)] }
        ).decision;

        expect(decision).toEqual({
          kind: "skip",
          reason:
            "pull request #3 was merged and the pipeline later deleted, so the pipeline stays off"
        });
      });

      it("proposes again when audit-fix's own removal was the last thing, because the lockfiles are back", () => {
        const history = {
          pullRequests: [
            pr(9, removal, "closed", true),
            pr(2, "chore/audit-fix-sync/00000001", "closed", true)
          ]
        };

        const { decision } = decide({ currentContent: null }, history);

        expect(decision.kind).toBe("open");
      });

      it("does not forgive a declined pipeline just because an older removal merged", () => {
        const history = {
          pullRequests: [
            pr(12, "chore/audit-fix-sync/00000002", "closed"),
            pr(9, removal, "closed", true)
          ]
        };

        const { decision } = decide({ currentContent: null }, history);

        expect(decision.kind).toBe("skip");
      });

      it("does not forgive a removal that was itself declined", () => {
        const history = { pullRequests: [pr(9, removal, "closed")] };

        const { decision } = decide({ currentContent: null }, history);

        expect(decision.kind).toBe("skip");
      });

      it("replaces an open pull request for a different version, which is out of date", () => {
        const stale = pr(5, "chore/audit-fix-sync/00000003", "open");

        const { decision } = decide(
          { currentContent: null },
          { pullRequests: [stale], openSyncPullRequests: [stale] }
        );

        expect(decision).toMatchObject({ kind: "open", supersede: [{ number: 5, title }] });
      });

      it("a declined pipeline stays declined even while another version is open", () => {
        const history = {
          pullRequests: [
            pr(6, "chore/audit-fix-sync/00000004", "open"),
            pr(2, "chore/audit-fix-sync/00000001", "closed")
          ],
          openSyncPullRequests: [pr(6, "chore/audit-fix-sync/00000004", "open")]
        };

        const { decision } = decide({ currentContent: null }, history);

        expect(decision.kind).toBe("skip");
      });
    });

    describe("a proposal that audit-fix closed because a newer one replaced it", () => {
      const superseded = "[Superseded] Update the audit-fix pipeline";

      it("does not count as declined when the same version is wanted again (update)", () => {
        const edited = bunPipeline.replace("bun install", "bun install --verbose");
        const planned = change({ currentContent: edited });
        const history = {
          pullRequests: [pr(4, planned.branch, "closed", false, superseded)],
          openSyncPullRequests: []
        };

        const decision = decideSync(planned, history);

        expect(decision.kind).toBe("open");
      });

      it("does not count as declined when the same version is wanted again (create)", () => {
        const planned = change({ currentContent: null });
        const history = {
          pullRequests: [pr(4, planned.branch, "closed", false, superseded)],
          openSyncPullRequests: []
        };

        const decision = decideSync(planned, history);

        expect(decision.kind).toBe("open");
      });

      it("does not hide a decline that came before it", () => {
        const planned = change({ currentContent: null });
        const history = {
          pullRequests: [
            pr(6, "chore/audit-fix-sync/00000009", "closed", false, superseded),
            pr(2, "chore/audit-fix-sync/00000001", "closed")
          ],
          openSyncPullRequests: []
        };

        const decision = decideSync(planned, history);

        expect(decision.kind).toBe("skip");
      });

      it("is not superseded a second time", () => {
        const planned = change({ managers: [bun, npm], currentContent: bunPipeline });
        const stale = pr(5, "chore/audit-fix-sync/00000003", "open", false, superseded);

        const decision = decideSync(planned, { pullRequests: [], openSyncPullRequests: [stale] });

        expect(decision).toMatchObject({
          kind: "open",
          supersede: [{ number: 5, title: superseded }]
        });
      });
    });

    describe("updating the pipeline", () => {
      const edited = bunPipeline.replace("bun install", "bun install --verbose");

      it("opens a pull request that restores the generated content", () => {
        const { planned, decision } = decide({ currentContent: edited });

        expect(decision).toMatchObject({
          kind: "open",
          change: "update",
          branch: planned.branch,
          content: bunPipeline,
          title: "Update the audit-fix pipeline"
        });
      });

      it("skips while a pull request for this version is open", () => {
        const planned = change({ currentContent: edited });

        const decision = decideSync(planned, {
          pullRequests: [pr(7, planned.branch, "open")],
          openSyncPullRequests: [pr(7, planned.branch, "open")]
        });

        expect(decision).toEqual({ kind: "skip", reason: "pull request #7 already proposes this" });
      });

      it("skips for good once a pull request for this version was closed, which declines it", () => {
        const planned = change({ currentContent: edited });

        const decision = decideSync(planned, {
          pullRequests: [pr(7, planned.branch, "closed")],
          openSyncPullRequests: []
        });

        expect(decision).toEqual({
          kind: "skip",
          reason: "pull request #7 proposed this and was closed, which declines it"
        });
      });

      it("proposes again when this version's earlier pull request was merged and the file has since drifted", () => {
        const planned = change({ currentContent: edited });

        const decision = decideSync(planned, {
          pullRequests: [pr(7, planned.branch, "closed", true)],
          openSyncPullRequests: []
        });

        expect(decision.kind).toBe("open");
      });

      it("a declined version does not stop a different version being proposed", () => {
        const first = change({ currentContent: edited });
        const second = change({ managers: [bun, npm], currentContent: edited });

        const decision = decideSync(second, { pullRequests: [], openSyncPullRequests: [] });

        expect(second.branch).not.toBe(first.branch);
        expect(decision.kind).toBe("open");
      });

      it("replaces every open pull request for another version", () => {
        const planned = change({ currentContent: edited });
        const others = [
          pr(3, "chore/audit-fix-sync/0000000a", "open"),
          pr(4, "chore/audit-fix-sync/0000000b", "open")
        ];

        const decision = decideSync(planned, { pullRequests: [], openSyncPullRequests: others });

        expect(decision).toMatchObject({
          kind: "open",
          supersede: [
            { number: 3, title },
            { number: 4, title }
          ]
        });
      });

      it("does not supersede its own open pull request", () => {
        const planned = change({ currentContent: edited });
        const history = { pullRequests: [], openSyncPullRequests: [pr(3, planned.branch, "open")] };

        const decision = decideSync(planned, history);

        expect(decision).toMatchObject({ kind: "open", supersede: [] });
      });
    });

    describe("removing the pipeline", () => {
      it("opens a pull request that deletes the file", () => {
        const { decision } = decide({ managers: [], currentContent: bunPipeline });

        expect(decision).toMatchObject({
          kind: "open",
          change: "remove",
          content: null,
          branch: removal,
          title: "Remove the audit-fix pipeline"
        });
      });

      it("skips while a removal is open, and for good once one was closed", () => {
        const planned = change({ managers: [], currentContent: bunPipeline });

        const whileOpen = decideSync(planned, {
          pullRequests: [pr(8, removal, "open")],
          openSyncPullRequests: []
        });
        const afterClosed = decideSync(planned, {
          pullRequests: [pr(8, removal, "closed")],
          openSyncPullRequests: []
        });

        expect(whileOpen.kind).toBe("skip");
        expect(afterClosed.kind).toBe("skip");
      });

      it("replaces an open pull request that adds or updates the pipeline", () => {
        const stale = pr(2, "chore/audit-fix-sync/00000001", "open");

        const { decision } = decide(
          { managers: [], currentContent: bunPipeline },
          { openSyncPullRequests: [stale] }
        );

        expect(decision).toMatchObject({ kind: "open", supersede: [{ number: 2, title }] });
      });
    });
  });
});
