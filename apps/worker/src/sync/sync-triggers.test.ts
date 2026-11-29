import { describe, expect, it } from "bun:test";
import type { PushActivity } from "../webhooks/events";
import { pushRequestsSync } from "./sync-triggers";

describe("pushRequestsSync", () => {
  const push = (overrides: Partial<PushActivity> = {}): PushActivity => ({
    kind: "push",
    repo: "me/app",
    branch: "main",
    deleted: false,
    sha: "a".repeat(40),
    defaultBranch: "main",
    changes: { added: [], removed: [], modified: [], incomplete: false },
    senderLogin: "someone",
    senderIsBot: false,
    installationId: 1001,
    ...overrides
  });
  const pushed = (overrides: Partial<PushActivity> = {}) => {
    const activity = push(overrides);
    return pushRequestsSync(activity);
  };
  const changing = (changes: Partial<PushActivity["changes"]>) => {
    const full = { added: [], removed: [], modified: [], incomplete: false, ...changes };
    return pushed({ changes: full });
  };

  describe("syncs when a push to the default branch", () => {
    it.each([
      ["bun.lock"],
      ["package-lock.json"],
      ["packages/app/bun.lock"],
      ["a/b/c/d/package-lock.json"]
    ])("adds the lockfile %s", lockfile => {
      const result = changing({ added: [lockfile] });
      expect(result).toEqual({ kind: "sync" });
    });

    it.each([["bun.lock"], ["package-lock.json"], ["packages/app/bun.lock"]])(
      "removes the lockfile %s",
      lockfile => {
        const result = changing({ removed: [lockfile] });
        expect(result).toEqual({ kind: "sync" });
      }
    );

    it.each([["added"], ["removed"], ["modified"]] as const)("%s the config file", kind => {
      const result = changing({ [kind]: [".audit-fix.yml"] });

      expect(result).toEqual({ kind: "sync" });
    });

    it.each([["added"], ["removed"], ["modified"]] as const)("%s the pipeline file", kind => {
      const result = changing({ [kind]: [".github/workflows/audit-fix.yml"] });

      expect(result).toEqual({ kind: "sync" });
    });

    it("may have changed something it does not list, because it lists too many commits", () => {
      const result = changing({ incomplete: true });
      expect(result).toEqual({ kind: "sync" });
    });

    it("follows whatever the default branch is called", () => {
      const result = pushed({
        branch: "trunk",
        defaultBranch: "trunk",
        changes: { added: ["bun.lock"], removed: [], modified: [], incomplete: false }
      });

      expect(result).toEqual({ kind: "sync" });
    });
  });

  describe("does not sync", () => {
    it("when a lockfile is only modified, as every merged audit-fix pull request does", () => {
      const result = changing({ modified: ["bun.lock", "package.json"] });

      expect(result).toMatchObject({ kind: "skip" });
    });

    it("when unrelated files change", () => {
      const result = changing({
        added: ["src/new.ts"],
        modified: ["README.md"],
        removed: ["old.ts"]
      });

      expect(result).toMatchObject({ kind: "skip" });
    });

    it.each([
      ["a lockfile in a place that is never searched", "node_modules/dep/bun.lock"],
      ["a lockfile in a vendored directory", "packages/vendor/lib/package-lock.json"],
      ["a lockfile in a fixture directory", "test/fixtures/app/bun.lock"],
      ["a lockfile in a hidden directory", ".cache/bun.lock"],
      ["a config file that is not at the root", "docs/.audit-fix.yml"],
      ["a lockfile for a manager we do not support", "pnpm-lock.yaml"],
      ["a legacy binary lockfile", "bun.lockb"],
      ["another workflow", ".github/workflows/ci.yml"],
      ["a file that merely ends like the lockfile", "old-bun.lock"]
    ])("when %s is added", (_name, path) => {
      const result = changing({ added: [path] });

      expect(result).toMatchObject({ kind: "skip" });
    });

    it("when the push is to another branch, even one that adds a lockfile", () => {
      const result = pushed({
        branch: "feature/x",
        changes: { added: ["bun.lock"], removed: [], modified: [], incomplete: false }
      });

      expect(result).toEqual({
        kind: "skip",
        reason: "the push is not to the default branch"
      });
    });

    it("when the push is a tag", () => {
      const result = pushed({ branch: null });

      expect(result).toMatchObject({ kind: "skip" });
    });

    it("when the default branch was deleted", () => {
      const result = pushed({
        deleted: true,
        changes: { added: ["bun.lock"], removed: [], modified: [], incomplete: false }
      });

      expect(result).toEqual({ kind: "skip", reason: "the default branch was deleted" });
    });

    it("and says why when nothing relevant changed", () => {
      const result = changing({});

      expect(result).toEqual({
        kind: "skip",
        reason:
          "no lockfile was added or removed, and neither the pipeline nor the config was touched"
      });
    });
  });
});
