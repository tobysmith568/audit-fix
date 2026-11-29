import { describe, expect, it } from "bun:test";
import { format } from "prettier";
import { bun } from "../package-managers/bun";
import { npm } from "../package-managers/npm";
import type { PackageManager } from "../package-managers/package-manager";
import { packageManagers } from "../package-managers/registry";
import { pipelinePath } from "../workflow/pipeline-path";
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
  const pipeline = renderWorkflow(packageManagers, render);
  const removal = removalBranch();

  /** The files and config of a repo whose config lists a lockfile at the root for each of these managers. */
  const lockfiles = (...managers: PackageManager[]): Pick<RepoFacts, "paths" | "configContent"> => {
    const paths = managers.flatMap(manager => ["package.json", manager.lockfile]);
    const lines = managers.map(manager => `  - ./${manager.lockfile}`);
    const configContent = managers.length === 0 ? null : `lockfiles:\n${lines.join("\n")}\n`;
    return { paths: [...new Set(paths)], configContent };
  };

  const facts = (overrides: Partial<RepoFacts> = {}): RepoFacts => ({
    repo: "me/app",
    archived: false,
    fork: false,
    truncated: false,
    pipelineContent: null,
    render,
    recentCommits: [],
    ...lockfiles(bun),
    ...overrides
  });
  const plan = (overrides: Partial<RepoFacts> = {}) => {
    const subject = facts(overrides);
    return planSync(subject);
  };
  const written = (result: { files: { path: string; content: string | null }[] }, path: string) => {
    return result.files.find(file => file.path === path)?.content;
  };
  const change = (overrides: Partial<RepoFacts> = {}) => {
    const result = plan(overrides);
    if (result.kind !== "change") {
      throw new Error(`Expected a change but got: ${JSON.stringify(result)}`);
    }
    return result;
  };

  describe("planSync", () => {
    describe("proposes creating the pipeline", () => {
      it("when there is a lockfile and no pipeline, with the generated content on a sync branch", () => {
        const result = change({ pipelineContent: null });

        expect(result.change).toBe("create");
        const result7 = result.files.map(file => file.path);
        expect(result7).toEqual([pipelinePath]);
        const actual = written(result, pipelinePath);
        expect(actual).toBe(pipeline);
        expect(result.branch).toMatch(/^chore\/audit-fix-sync\/[0-9a-f]{8}$/);
      });

      it("with the config too when the repo has none, listing the lockfiles it found", () => {
        const result = change({ ...lockfiles(bun, npm), configContent: null });

        const result6 = result.files.map(file => file.path);
        expect(result6).toEqual([pipelinePath, ".audit-fix.yml"]);
        const actual = written(result, ".audit-fix.yml");
        expect(actual).toContain("  - ./bun.lock\n  - ./package-lock.json");
      });

      it("with the pipeline only when the config already lists the lockfiles", () => {
        const result = change({ ...lockfiles(bun, npm) });

        const result5 = result.files.map(file => file.path);
        expect(result5).toEqual([pipelinePath]);
      });
    });

    describe("proposes updating the pipeline", () => {
      it("when someone changed a command", () => {
        const edited = pipeline.replace("bun install", "bun install --verbose");

        const result = change({ pipelineContent: edited });

        expect(result.change).toBe("update");
        const actual = written(result, pipelinePath);
        expect(actual).toBe(pipeline);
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
        ["a job was renamed", (text: string) => text.replace("  bun-fix:", "  bun-fixer:")],
        [
          "the broker was pointed elsewhere",
          (text: string) => text.replaceAll(render.brokerUrl, "https://evil.example")
        ],
        ["it was emptied", () => ""],
        ["it is not YAML", () => "name: [unclosed"],
        ["it is something else entirely", () => "just some prose"]
      ])("when %s", (_name, edit) => {
        const result = change({ pipelineContent: edit(pipeline) });

        expect(result.change).toBe("update");
      });

      it("and the config together when both are out of date", () => {
        const edited = pipeline.replace("bun install", "bun install --verbose");

        const result = change({
          ...lockfiles(bun, npm),
          configContent: null,
          pipelineContent: edited
        });

        const result4 = result.files.map(file => file.path);
        expect(result4).toEqual([pipelinePath, ".audit-fix.yml"]);
      });
    });

    describe("proposes changing the config only", () => {
      it("when the repo gained a lockfile the config does not list, adding it and leaving the rest alone", () => {
        const current = "# mine\nlockfiles:\n  - ./bun.lock\n";
        const paths = ["package.json", "bun.lock", "apps/web/package.json", "apps/web/bun.lock"];

        const result = change({ paths, configContent: current, pipelineContent: pipeline });

        expect(result.change).toBe("update");
        const result3 = result.files.map(file => file.path);
        expect(result3).toEqual([".audit-fix.yml"]);
        const actual = written(result, ".audit-fix.yml");
        expect(actual).toBe("# mine\nlockfiles:\n  - ./bun.lock\n  - ./apps/web/bun.lock\n");
        expect(result.summary).toMatchObject({ pipeline: false, added: ["apps/web/bun.lock"] });
      });

      it("when a listed lockfile has gone, removing it", () => {
        const current = "lockfiles:\n  - ./bun.lock\n  - ./old/bun.lock\n";

        const result = change({ configContent: current, pipelineContent: pipeline });

        const actual = written(result, ".audit-fix.yml");
        expect(actual).toBe("lockfiles:\n  - ./bun.lock\n");
        expect(result.summary).toMatchObject({ removed: ["old/bun.lock"] });
      });

      it("when the config is missing but the pipeline is there, creating it", () => {
        const result = change({ configContent: null, pipelineContent: pipeline });

        expect(result.change).toBe("update");
        const result2 = result.files.map(file => file.path);
        expect(result2).toEqual([".audit-fix.yml"]);
      });

      it("leaves a lockfile the config ignores out of it", () => {
        const current = "lockfiles:\n  - ./bun.lock\nignore:\n  - ./tests/bun.lock\n";
        const paths = ["package.json", "bun.lock", "tests/package.json", "tests/bun.lock"];

        const result = plan({ paths, configContent: current, pipelineContent: pipeline });

        expect(result).toEqual({
          kind: "skip",
          reason: "the pipeline and the config are up to date"
        });
      });

      it("finds a lockfile at any depth that nothing lists yet", () => {
        const paths = ["package.json", "bun.lock", "a/b/c/package.json", "a/b/c/bun.lock"];

        const result = change({ paths, pipelineContent: pipeline });

        const actual = written(result, ".audit-fix.yml");
        expect(actual).toContain("  - ./a/b/c/bun.lock");
      });
    });

    describe("proposes removing the pipeline", () => {
      it("when no supported lockfile remains but the file does", () => {
        const result = change({ ...lockfiles(), pipelineContent: pipeline });

        expect(result).toMatchObject({ change: "remove" });
        const actual = written(result, pipelinePath);
        expect(actual).toBeNull();
        expect(result.branch).toBe(removal);
      });
    });

    describe("proposes nothing", () => {
      it("when the pipeline is exactly what would be generated", () => {
        const result = plan({ pipelineContent: pipeline });

        expect(result).toEqual({
          kind: "skip",
          reason: "the pipeline and the config are up to date"
        });
      });

      it("when there is no supported lockfile and no pipeline", () => {
        const result = plan({ ...lockfiles(), pipelineContent: null });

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
        const result = plan({ archived: true, ...lockfiles(), pipelineContent: pipeline });

        expect(result.kind).toBe("skip");
      });
    });

    describe("does not count as a change", () => {
      const unchanged = (pipelineContent: string) => {
        const result = plan({ pipelineContent });
        expect(result).toEqual({
          kind: "skip",
          reason: "the pipeline and the config are up to date"
        });
      };

      it("reformatting the file with Prettier", async () => {
        const formatted = await format(pipeline, {
          parser: "yaml",
          singleQuote: true,
          proseWrap: "always"
        });

        unchanged(formatted);
      });

      it("reformatting it with different Prettier options", async () => {
        const formatted = await format(pipeline, {
          parser: "yaml",
          printWidth: 40,
          tabWidth: 4
        });

        unchanged(formatted);
      });

      it("adding or removing comments", () => {
        const commented = `# a note from the repo's owner\n${pipeline.replace("jobs:", "jobs: # all of them")}`;
        const stripped = pipeline.replace(/^#.*\n/gm, "");

        unchanged(commented);
        unchanged(stripped);
      });

      it("a dependency bot bumping every action to a different commit", () => {
        const bumped = pipeline.replace(/(uses: [^@\s]+)@[0-9a-f]{40}/g, `$1@${"f".repeat(40)}`);
        const retagged = pipeline.replace(/(uses: [^@\s]+)@[0-9a-f]{40}( # v[\d.]+)?/g, "$1@v99");

        unchanged(bumped);
        unchanged(retagged);
      });

      it("reordering the keys of a mapping", () => {
        const reordered = pipeline.replace(
          /name: Audit fix\n\non:([\s\S]*?)\npermissions: \{\}/,
          "permissions: {}\n\nname: Audit fix\n\non:$1"
        );

        expect(reordered).not.toBe(pipeline);
        unchanged(reordered);
      });

      it("Windows line endings and a missing trailing newline", () => {
        const windows = pipeline.replaceAll("\n", "\r\n");
        const trimmed = pipeline.trimEnd();

        unchanged(windows);
        unchanged(trimmed);
      });
    });

    describe("names each version's branch", () => {
      it("the same for the same pipeline, whenever it is asked", () => {
        const first = change({ pipelineContent: null });
        const second = change({ pipelineContent: null });

        expect(first.branch).toBe(second.branch);
      });

      it("the same whatever a bot did to the pins, so a version is recognised after a bump", () => {
        const edited = pipeline.replace("bun install", "bun install --verbose");
        const bumped = edited.replace(/(uses: [^@\s]+)@[0-9a-f]{40}/g, `$1@${"f".repeat(40)}`);

        const fromEdit = change({ pipelineContent: edited });
        const fromBumped = change({ pipelineContent: bumped });

        expect(fromBumped.branch).toBe(fromEdit.branch);
      });

      it("differently for a different set of lockfiles or a different pipeline", () => {
        const bunOnly = change({ ...lockfiles(bun) });
        const both = change({ ...lockfiles(bun, npm) });
        const otherRepo = change({ render: { ...render, cron: "5 5 * * 1-5" } });

        expect(both.branch).not.toBe(bunOnly.branch);
        expect(otherRepo.branch).not.toBe(bunOnly.branch);
      });

      it("the same way for every removal", () => {
        const first = change({ ...lockfiles(), pipelineContent: pipeline });
        const second = change({ ...lockfiles(), pipelineContent: pipeline });

        expect(first.branch).toBe(second.branch);
        expect(first.branch).not.toBe(change({ pipelineContent: null }).branch);
      });

      it("under a prefix of its own that the merge handler does not recognise as an audit-fix branch", () => {
        const result = change({ pipelineContent: null });

        const looksLikeAnAuditFixBranch = result.branch.startsWith("chore/audit-fix/");
        expect(looksLikeAnAuditFixBranch).toBe(false);
      });
    });

    describe("the style of commit messages", () => {
      const person = (message: string) => ({ message, authorLogin: "alice" });
      const conventionalHistory = [person("feat: a"), person("fix: b"), person("chore: c")];
      const plainHistory = [person("Add a"), person("Fix b"), person("Tidy c")];
      const messagesOf = (result: { files: { message: string }[] }) => {
        return result.files.map(file => file.message);
      };
      const withConfig = (text: string) => ({
        configContent: text,
        paths: ["package.json", "bun.lock"]
      });

      describe("for a repo with no config yet", () => {
        it("asks for the repo's recent commits before it can plan", () => {
          const result = plan({
            ...lockfiles(),
            paths: ["package.json", "bun.lock"],
            recentCommits: null
          });

          expect(result).toEqual({ kind: "needs-commits" });
        });

        it("writes conventionalCommits: true, and conventional messages, when the commits are conventional", () => {
          const result = change({
            ...lockfiles(),
            paths: ["package.json", "bun.lock"],
            recentCommits: conventionalHistory
          });

          const config = written(result, ".audit-fix.yml");
          expect(config).toContain("conventionalCommits: true");
          const messages = messagesOf(result);
          expect(messages).toEqual([
            "chore(ci): add the audit-fix pipeline",
            "chore(ci): list the lockfiles audit-fix fixes"
          ]);
        });

        it("writes conventionalCommits: false, and plain messages, when the commits are plain", () => {
          const result = change({
            ...lockfiles(),
            paths: ["package.json", "bun.lock"],
            recentCommits: plainHistory
          });

          const config = written(result, ".audit-fix.yml");
          expect(config).toContain("conventionalCommits: false");
          const messages = messagesOf(result);
          expect(messages).toEqual([
            "Add the audit-fix pipeline",
            "List the lockfiles audit-fix fixes"
          ]);
        });

        it("writes false when there are too few commits to tell", () => {
          const result = change({
            ...lockfiles(),
            paths: ["package.json", "bun.lock"],
            recentCommits: [person("feat: only one")]
          });

          const config = written(result, ".audit-fix.yml");
          expect(config).toContain("conventionalCommits: false");
        });

        it("does not ask for the commits when there is nothing to propose", () => {
          const result = plan({ ...lockfiles(), paths: [], recentCommits: null });

          expect(result.kind).toBe("skip");
        });

        it("does not ask for the commits to remove a pipeline, which writes no config", () => {
          const result = plan({
            ...lockfiles(),
            paths: [],
            pipelineContent: pipeline,
            recentCommits: null
          });

          expect(result.kind).toBe("change");
        });
      });

      describe("for a repo that has a config", () => {
        const listed = "lockfiles:\n  - ./bun.lock\n";

        it("never asks for the commits, whatever the file says", () => {
          const missing = plan({ ...withConfig(listed), recentCommits: null });
          const on = plan({
            ...withConfig(`conventionalCommits: true\n${listed}`),
            recentCommits: null
          });

          expect(missing.kind).toBe("change");
          expect(on.kind).toBe("change");
        });

        it("uses conventional messages when the file says true, even if the commits are plain", () => {
          const result = change({
            ...withConfig(`conventionalCommits: true\n${listed}`),
            recentCommits: plainHistory
          });

          const messages = messagesOf(result);
          expect(messages).toEqual(["chore(ci): add the audit-fix pipeline"]);
        });

        it("uses plain messages when the file says false, even if the commits are conventional", () => {
          const result = change({
            ...withConfig(`conventionalCommits: false\n${listed}`),
            recentCommits: conventionalHistory
          });

          const messages = messagesOf(result);
          expect(messages).toEqual(["Add the audit-fix pipeline"]);
        });

        it("treats a missing setting as false, and does not add it", () => {
          const result = change({
            ...withConfig(`${listed}ignore:\n  - ./x/bun.lock\n`),
            paths: ["package.json", "bun.lock", "a/package.json", "a/bun.lock"],
            recentCommits: conventionalHistory
          });

          const messages = messagesOf(result);
          expect(messages).toEqual([
            "Add the audit-fix pipeline",
            "List the lockfiles audit-fix fixes"
          ]);
          const config = written(result, ".audit-fix.yml");
          expect(config).not.toContain("conventionalCommits");
        });

        it("keeps the setting and its comment when it adds a lockfile to the list", () => {
          const current =
            "# mine\nconventionalCommits: true # on purpose\nlockfiles:\n  - ./bun.lock\n";

          const result = change({
            ...withConfig(current),
            paths: ["package.json", "bun.lock", "a/package.json", "a/bun.lock"]
          });

          const config = written(result, ".audit-fix.yml");
          expect(config).toContain("# mine\nconventionalCommits: true # on purpose\n");
          expect(config).toContain("- ./a/bun.lock");
        });

        it("uses the file's setting for the commit that removes the pipeline", () => {
          const on = change({
            ...lockfiles(),
            configContent: "conventionalCommits: true\n",
            paths: [],
            pipelineContent: pipeline
          });
          const off = change({
            ...lockfiles(),
            configContent: null,
            paths: [],
            pipelineContent: pipeline
          });

          const onMessages = messagesOf(on);
          const offMessages = messagesOf(off);
          expect(onMessages).toEqual(["chore(ci): remove the audit-fix pipeline"]);
          expect(offMessages).toEqual(["Remove the audit-fix pipeline"]);
        });
      });

      it("does not change the branch, so flipping the setting never makes a new version", () => {
        const conventional = change({
          ...withConfig("conventionalCommits: true\nlockfiles:\n  - ./bun.lock\n")
        });
        const plain = change({
          ...withConfig("conventionalCommits: false\nlockfiles:\n  - ./bun.lock\n")
        });

        expect(plain.branch).toBe(conventional.branch);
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
        const { planned, decision } = decide({ pipelineContent: null });

        expect(decision).toMatchObject({
          kind: "open",
          change: "create",
          branch: planned.branch,
          files: [expect.objectContaining({ path: pipelinePath, content: pipeline })],
          title: "Add the audit-fix pipeline",
          supersede: []
        });
      });

      it("explains itself in the description", () => {
        const { decision } = decide({ pipelineContent: null });

        expect(decision).toMatchObject({
          body: expect.stringContaining("never merged automatically")
        });
      });

      it("skips when a pull request for this very version is open", () => {
        const planned = change({ pipelineContent: null });
        const history = {
          pullRequests: [pr(4, planned.branch, "open")],
          openSyncPullRequests: [pr(4, planned.branch, "open")]
        };

        const decision = decideSync(planned, history);

        expect(decision).toEqual({ kind: "skip", reason: "pull request #4 already proposes this" });
      });

      it("skips for good when a sync pull request was closed, which declines the pipeline", () => {
        const decision = decide(
          { pipelineContent: null },
          { pullRequests: [pr(3, "chore/audit-fix-sync/00000001", "closed")] }
        ).decision;

        expect(decision).toEqual({
          kind: "skip",
          reason: "pull request #3 was closed, so the pipeline stays off"
        });
      });

      it("skips for good when a sync pull request was merged and the file later deleted, which is opting out", () => {
        const decision = decide(
          { pipelineContent: null },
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

        const { decision } = decide({ pipelineContent: null }, history);

        expect(decision.kind).toBe("open");
      });

      it("does not forgive a declined pipeline just because an older removal merged", () => {
        const history = {
          pullRequests: [
            pr(12, "chore/audit-fix-sync/00000002", "closed"),
            pr(9, removal, "closed", true)
          ]
        };

        const { decision } = decide({ pipelineContent: null }, history);

        expect(decision.kind).toBe("skip");
      });

      it("does not forgive a removal that was itself declined", () => {
        const history = { pullRequests: [pr(9, removal, "closed")] };

        const { decision } = decide({ pipelineContent: null }, history);

        expect(decision.kind).toBe("skip");
      });

      it("replaces an open pull request for a different version, which is out of date", () => {
        const stale = pr(5, "chore/audit-fix-sync/00000003", "open");

        const { decision } = decide(
          { pipelineContent: null },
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

        const { decision } = decide({ pipelineContent: null }, history);

        expect(decision.kind).toBe("skip");
      });
    });

    describe("a proposal that audit-fix closed because a newer one replaced it", () => {
      const superseded = "[Superseded] Update the audit-fix pipeline";

      it("does not count as declined when the same version is wanted again (update)", () => {
        const edited = pipeline.replace("bun install", "bun install --verbose");
        const planned = change({ pipelineContent: edited });
        const history = {
          pullRequests: [pr(4, planned.branch, "closed", false, superseded)],
          openSyncPullRequests: []
        };

        const decision = decideSync(planned, history);

        expect(decision.kind).toBe("open");
      });

      it("does not count as declined when the same version is wanted again (create)", () => {
        const planned = change({ pipelineContent: null });
        const history = {
          pullRequests: [pr(4, planned.branch, "closed", false, superseded)],
          openSyncPullRequests: []
        };

        const decision = decideSync(planned, history);

        expect(decision.kind).toBe("open");
      });

      it("does not hide a decline that came before it", () => {
        const planned = change({ pipelineContent: null });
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
        const planned = change({
          ...lockfiles(bun, npm),
          configContent: "lockfiles:\n  - ./bun.lock\n",
          pipelineContent: pipeline
        });
        const stale = pr(5, "chore/audit-fix-sync/00000003", "open", false, superseded);

        const decision = decideSync(planned, { pullRequests: [], openSyncPullRequests: [stale] });

        expect(decision).toMatchObject({
          kind: "open",
          supersede: [{ number: 5, title: superseded }]
        });
      });
    });

    describe("updating the pipeline", () => {
      const edited = pipeline.replace("bun install", "bun install --verbose");

      it("opens a pull request that restores the generated content", () => {
        const { planned, decision } = decide({ pipelineContent: edited });

        expect(decision).toMatchObject({
          kind: "open",
          change: "update",
          branch: planned.branch,
          files: [expect.objectContaining({ path: pipelinePath, content: pipeline })],
          title: "Update the audit-fix pipeline"
        });
      });

      it("skips while a pull request for this version is open", () => {
        const planned = change({ pipelineContent: edited });

        const decision = decideSync(planned, {
          pullRequests: [pr(7, planned.branch, "open")],
          openSyncPullRequests: [pr(7, planned.branch, "open")]
        });

        expect(decision).toEqual({ kind: "skip", reason: "pull request #7 already proposes this" });
      });

      it("skips for good once a pull request for this version was closed, which declines it", () => {
        const planned = change({ pipelineContent: edited });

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
        const planned = change({ pipelineContent: edited });

        const decision = decideSync(planned, {
          pullRequests: [pr(7, planned.branch, "closed", true)],
          openSyncPullRequests: []
        });

        expect(decision.kind).toBe("open");
      });

      it("a declined version does not stop a different version being proposed", () => {
        const first = change({ pipelineContent: edited });
        const second = change({ ...lockfiles(bun, npm), pipelineContent: edited });

        const decision = decideSync(second, { pullRequests: [], openSyncPullRequests: [] });

        expect(second.branch).not.toBe(first.branch);
        expect(decision.kind).toBe("open");
      });

      it("replaces every open pull request for another version", () => {
        const planned = change({ pipelineContent: edited });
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
        const planned = change({ pipelineContent: edited });
        const history = { pullRequests: [], openSyncPullRequests: [pr(3, planned.branch, "open")] };

        const decision = decideSync(planned, history);

        expect(decision).toMatchObject({ kind: "open", supersede: [] });
      });
    });

    describe("removing the pipeline", () => {
      it("opens a pull request that deletes the file", () => {
        const { decision } = decide({ ...lockfiles(), pipelineContent: pipeline });

        expect(decision).toMatchObject({
          kind: "open",
          change: "remove",
          files: [expect.objectContaining({ path: pipelinePath, content: null })],
          branch: removal,
          title: "Remove the audit-fix pipeline"
        });
      });

      it("skips while a removal is open, and for good once one was closed", () => {
        const planned = change({ ...lockfiles(), pipelineContent: pipeline });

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
          { ...lockfiles(), pipelineContent: pipeline },
          { openSyncPullRequests: [stale] }
        );

        expect(decision).toMatchObject({ kind: "open", supersede: [{ number: 2, title }] });
      });
    });
  });
});
