import { describe, expect, it } from "bun:test";
import { join } from "node:path";
import { parseRepoConfig, repoConfigSchemaUrl, type ParsedRepoConfig } from "./repo-config";

describe("parseRepoConfig", () => {
  it("reads the lockfiles and the ignored lockfiles", () => {
    const parsed = parseRepoConfig(
      "lockfiles:\n  - ./bun.lock\n  - ./a/bun.lock\nignore:\n  - ./b/bun.lock\n"
    );

    expect(parsed).toEqual({
      kind: "config",
      config: {
        lockfiles: ["./bun.lock", "./a/bun.lock"],
        ignore: ["./b/bun.lock"],
        conventionalCommits: false
      }
    });
  });

  it("treats a missing file, an empty one and one of only comments as listing nothing", () => {
    const nothing: ParsedRepoConfig = {
      kind: "config",
      config: { lockfiles: [], ignore: [], conventionalCommits: false }
    };

    const firstActual = parseRepoConfig(null);
    expect(firstActual).toEqual(nothing);
    const secondActual = parseRepoConfig("");
    expect(secondActual).toEqual(nothing);
    const thirdActual = parseRepoConfig("# just a note\n");
    expect(thirdActual).toEqual(nothing);
  });

  it("treats a key with no value as an empty list", () => {
    const parsed = parseRepoConfig("lockfiles:\nignore:\n");

    expect(parsed).toEqual({
      kind: "config",
      config: { lockfiles: [], ignore: [], conventionalCommits: false }
    });
  });

  it("leaves keys it does not know alone", () => {
    const parsed = parseRepoConfig("schedule: weekly\nlockfiles:\n  - bun.lock\n");

    expect(parsed).toEqual({
      kind: "config",
      config: { lockfiles: ["bun.lock"], ignore: [], conventionalCommits: false }
    });
  });

  describe("conventionalCommits", () => {
    const valueOf = (text: string | null): boolean | null => {
      const parsed = parseRepoConfig(text);
      return parsed.kind === "config" ? parsed.config.conventionalCommits : null;
    };

    it("is true only when the file says true", () => {
      const actual = valueOf("conventionalCommits: true\nlockfiles:\n  - bun.lock\n");

      expect(actual).toBe(true);
    });

    it("is false when the file says false", () => {
      const actual = valueOf("conventionalCommits: false\nlockfiles:\n  - bun.lock\n");

      expect(actual).toBe(false);
    });

    it("is false when the key is missing, has no value, or the file is missing or empty", () => {
      const missing = valueOf("lockfiles:\n  - bun.lock\n");
      const noValue = valueOf("conventionalCommits:\nlockfiles:\n  - bun.lock\n");
      const noFile = valueOf(null);
      const empty = valueOf("# nothing yet\n");

      expect(missing).toBe(false);
      expect(noValue).toBe(false);
      expect(noFile).toBe(false);
      expect(empty).toBe(false);
    });

    it("reports a value that is not true or false, naming the key", () => {
      const parsed = parseRepoConfig("conventionalCommits: yes please\n");

      expect(parsed.kind).toBe("invalid");
      expect(parsed.kind === "invalid" ? parsed.reason : "").toContain("conventionalCommits");
    });
  });

  it("reports a file that is not YAML", () => {
    const parsed = parseRepoConfig("lockfiles: [unclosed\n");

    expect(parsed.kind).toBe("invalid");
    expect(parsed.kind === "invalid" ? parsed.reason : "").toContain(
      ".audit-fix.yml is not valid YAML"
    );
  });

  it("reports a file of the wrong shape", () => {
    const notAMapping = parseRepoConfig("- bun.lock\n");
    const notAList = parseRepoConfig("lockfiles: bun.lock\n");
    const notStrings = parseRepoConfig("lockfiles:\n  - 1\n");

    expect(notAMapping.kind).toBe("invalid");
    expect(notAList.kind).toBe("invalid");
    expect(notStrings.kind).toBe("invalid");
    expect(notAList.kind === "invalid" ? notAList.reason : "").toContain("lockfiles");
  });

  describe("the published schema", () => {
    const readSchema = async (): Promise<Record<string, unknown>> => {
      const path = join(import.meta.dir, "../../../website/public/schemas/audit-fix.json");
      const text = await Bun.file(path).text();
      return JSON.parse(text) as Record<string, unknown>;
    };

    it("is the file at the address the Worker writes into new configs", async () => {
      const schema = await readSchema();

      expect(schema["$id"]).toBe(repoConfigSchemaUrl);
    });

    it("describes the settings the Worker reads, and lets other keys through", async () => {
      const schema = await readSchema();
      const parsed = parseRepoConfig(null);
      const settings = parsed.kind === "config" ? Object.keys(parsed.config).sort() : [];

      const properties = schema["properties"] as Record<string, unknown>;
      const described = Object.keys(properties).sort();
      expect(described).toEqual(settings);
      expect(schema["additionalProperties"]).toBe(true);
    });
  });
});
