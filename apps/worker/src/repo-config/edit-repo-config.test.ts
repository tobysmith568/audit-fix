import { describe, expect, it } from "bun:test";
import { editRepoConfig, newRepoConfig } from "./edit-repo-config";
import { parseRepoConfig, repoConfigSchemaUrl } from "./repo-config";

describe("editing the repo config", () => {
  const lockfilesOf = (text: string): string[] => {
    const parsed = parseRepoConfig(text);
    return parsed.kind === "config" ? parsed.config.lockfiles : [];
  };

  describe("newRepoConfig", () => {
    it("lists the lockfiles, and explains the file and how to ignore a lockfile", () => {
      const text = newRepoConfig(["bun.lock", "apps/web/bun.lock"], false);

      const firstActual = lockfilesOf(text);
      expect(firstActual).toEqual(["./bun.lock", "./apps/web/bun.lock"]);
      expect(text).toContain("# The lockfiles that audit-fix keeps free of known vulnerabilities");
      expect(text).toContain("ignore:");
      const secondActual = text.endsWith("\n");
      expect(secondActual).toBe(true);
    });
  });

  describe("newRepoConfig and the schema", () => {
    it("points editors at the published schema on the first line, and leaves the file valid", () => {
      const text = newRepoConfig(["bun.lock"], false);

      const [firstLine] = text.split("\n");
      expect(firstLine).toBe(`# yaml-language-server: $schema=${repoConfigSchemaUrl}`);
      const actual = lockfilesOf(text);
      expect(actual).toEqual(["./bun.lock"]);
    });

    it("leaves the schema line of an edited file where it was", () => {
      const current = newRepoConfig(["bun.lock"], false);

      const edited = editRepoConfig(current, { add: ["apps/web/bun.lock"], remove: [] });

      const [firstLine] = edited.split("\n");
      expect(firstLine).toBe(`# yaml-language-server: $schema=${repoConfigSchemaUrl}`);
    });
  });

  describe("newRepoConfig and the conventional commits setting", () => {
    const settingOf = (text: string): boolean | null => {
      const parsed = parseRepoConfig(text);
      return parsed.kind === "config" ? parsed.config.conventionalCommits : null;
    };

    it("writes the setting it was given, with a comment saying what it is", () => {
      const on = newRepoConfig(["bun.lock"], true);
      const off = newRepoConfig(["bun.lock"], false);

      const firstActual = settingOf(on);
      expect(firstActual).toBe(true);
      expect(on).toContain("conventionalCommits: true");
      const secondActual = settingOf(off);
      expect(secondActual).toBe(false);
      expect(off).toContain("conventionalCommits: false");
      expect(off).toContain("audit-fix never changes it");
    });
  });

  describe("editRepoConfig", () => {
    it("never touches the conventional commits setting or its comment", () => {
      const current = [
        "# plain messages, please",
        "conventionalCommits: false # on purpose",
        "lockfiles:",
        "  - ./old/bun.lock",
        ""
      ].join("\n");

      const added = editRepoConfig(current, { add: ["new/bun.lock"], remove: [] });
      const removed = editRepoConfig(current, { add: [], remove: ["old/bun.lock"] });

      const expectedAdded = [
        "# plain messages, please",
        "conventionalCommits: false # on purpose",
        "lockfiles:",
        "  - ./old/bun.lock",
        "  - ./new/bun.lock",
        ""
      ].join("\n");
      expect(added).toBe(expectedAdded);
      expect(removed).toContain(
        "# plain messages, please\nconventionalCommits: false # on purpose\n"
      );
    });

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
