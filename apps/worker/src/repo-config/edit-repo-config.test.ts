import { describe, expect, it } from "bun:test";
import { editRepoConfig, newRepoConfig } from "./edit-repo-config";
import { parseRepoConfig } from "./repo-config";

describe("editing the repo config", () => {
  const lockfilesOf = (text: string): string[] => {
    const parsed = parseRepoConfig(text);
    return parsed.kind === "config" ? parsed.config.lockfiles : [];
  };

  describe("newRepoConfig", () => {
    it("lists the lockfiles, and explains the file and how to ignore a lockfile", () => {
      const text = newRepoConfig(["bun.lock", "apps/web/bun.lock"]);

      const firstActual = lockfilesOf(text);
      expect(firstActual).toEqual(["./bun.lock", "./apps/web/bun.lock"]);
      expect(text).toContain("# The lockfiles that audit-fix keeps free of known vulnerabilities");
      expect(text).toContain("ignore:");
      const secondActual = text.endsWith("\n");
      expect(secondActual).toBe(true);
    });
  });

  describe("editRepoConfig", () => {
    it("adds entries at the end of the list", () => {
      const text = editRepoConfig("lockfiles:\n  - ./bun.lock\n", {
        add: ["apps/web/bun.lock"],
        remove: []
      });

      expect(text).toBe("lockfiles:\n  - ./bun.lock\n  - ./apps/web/bun.lock\n");
    });

    it("removes an entry however it was written", () => {
      const text = editRepoConfig("lockfiles:\n  - bun.lock\n  - ./a/bun.lock\n", {
        add: [],
        remove: ["bun.lock", "a/bun.lock"]
      });

      const actual = lockfilesOf(text);
      expect(actual).toEqual([]);
    });

    it("keeps comments, other keys and the order of everything else", () => {
      const current = [
        "# mine",
        "schedule: weekly # keep",
        "lockfiles:",
        "  # the main one",
        "  - ./bun.lock # root",
        "  - ./old/bun.lock",
        "ignore:",
        "  - ./fixtures2/bun.lock",
        ""
      ].join("\n");

      const text = editRepoConfig(current, { add: ["new/bun.lock"], remove: ["old/bun.lock"] });

      const expected = [
        "# mine",
        "schedule: weekly # keep",
        "lockfiles:",
        "  # the main one",
        "  - ./bun.lock # root",
        "  - ./new/bun.lock",
        "ignore:",
        "  - ./fixtures2/bun.lock",
        ""
      ].join("\n");
      expect(text).toBe(expected);
    });

    it("leaves entries it does not understand where they are", () => {
      const current = "lockfiles:\n  - ./pnpm-lock.yaml\n  - ./bun.lock\n";

      const text = editRepoConfig(current, { add: [], remove: ["bun.lock"] });

      expect(text).toBe("lockfiles:\n  - ./pnpm-lock.yaml\n");
    });

    it("does not add an entry that is already there", () => {
      const text = editRepoConfig("lockfiles:\n  - bun.lock\n", { add: ["bun.lock"], remove: [] });

      const actual = lockfilesOf(text);
      expect(actual).toEqual(["bun.lock"]);
    });

    it("adds to an empty list written in flow style", () => {
      const text = editRepoConfig("lockfiles: []\n", { add: ["bun.lock"], remove: [] });

      expect(text).toBe("lockfiles:\n  - ./bun.lock\n");
    });

    it("creates the list when the file has none", () => {
      const withOtherKey = editRepoConfig("ignore:\n  - ./x/bun.lock\n", {
        add: ["bun.lock"],
        remove: []
      });
      const withNoValue = editRepoConfig("lockfiles:\n", { add: ["bun.lock"], remove: [] });
      const onlyComments = editRepoConfig("# nothing yet\n", { add: ["bun.lock"], remove: [] });

      const firstActual = lockfilesOf(withOtherKey);
      expect(firstActual).toEqual(["./bun.lock"]);
      const secondActual = lockfilesOf(withNoValue);
      expect(secondActual).toEqual(["./bun.lock"]);
      const thirdActual = lockfilesOf(onlyComments);
      expect(thirdActual).toEqual(["./bun.lock"]);
      expect(onlyComments).toContain("# nothing yet");
    });

    it("refuses a file that is not valid YAML", () => {
      const edit = () =>
        editRepoConfig("lockfiles: [unclosed\n", { add: ["bun.lock"], remove: [] });

      expect(edit).toThrow("not valid YAML");
    });
  });
});
