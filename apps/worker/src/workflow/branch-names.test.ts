import { describe, expect, it } from "bun:test";
import { bun } from "../package-managers/bun";
import { npm } from "../package-managers/npm";
import { targetKey } from "../targets/target-key";
import { auditFixBranchPrefix, isAuditFixBranch, syncBranch } from "./branch-names";

describe("branch names", () => {
  describe("isAuditFixBranch", () => {
    it("is true for every branch it makes, and for the older branch of a root lockfile", () => {
      for (const manager of [bun, npm]) {
        for (const directory of ["", "a", "a/b", "@scope/pkg.v2", "Apps/Web_2"]) {
          const branch = `${auditFixBranchPrefix}${targetKey({ manager, directory })}`;

          const recognised = isAuditFixBranch(branch);
          expect(recognised).toBe(true);
        }
      }
      const older = isAuditFixBranch("chore/audit-fix/bun");
      expect(older).toBe(true);
    });

    it.each([
      ["a branch with another prefix", "feature/bun-lock"],
      ["a sync branch", "chore/audit-fix-sync/0123abcd"],
      ["nothing after the prefix", "chore/audit-fix/"],
      ["a slash after the prefix", "chore/audit-fix/bun/lock"],
      ["characters a key never has", "chore/audit-fix/bun_lock"]
    ])("is false for %s", (_name, branch) => {
      const recognised = isAuditFixBranch(branch);
      expect(recognised).toBe(false);
    });
  });

  describe("syncBranch", () => {
    it("is under a prefix of its own, which is not an audit-fix branch", () => {
      const branch = syncBranch("0123abcd");

      const recognised = isAuditFixBranch(branch);
      expect(branch).toBe("chore/audit-fix-sync/0123abcd");
      expect(recognised).toBe(false);
    });
  });
});
