import { describe, expect, it } from "bun:test";
import { parseRepoConfig, type ParsedRepoConfig } from "./repo-config";

describe("parseRepoConfig", () => {
  it("reads the lockfiles and the ignored lockfiles", () => {
    const parsed = parseRepoConfig(
      "lockfiles:\n  - ./bun.lock\n  - ./a/bun.lock\nignore:\n  - ./b/bun.lock\n"
    );

    expect(parsed).toEqual({
      kind: "config",
      config: { lockfiles: ["./bun.lock", "./a/bun.lock"], ignore: ["./b/bun.lock"] }
    });
  });

  it("treats a missing file, an empty one and one of only comments as listing nothing", () => {
    const nothing: ParsedRepoConfig = { kind: "config", config: { lockfiles: [], ignore: [] } };

    const firstActual = parseRepoConfig(null);
    expect(firstActual).toEqual(nothing);
    const secondActual = parseRepoConfig("");
    expect(secondActual).toEqual(nothing);
    const thirdActual = parseRepoConfig("# just a note\n");
    expect(thirdActual).toEqual(nothing);
  });

  it("treats a key with no value as an empty list", () => {
    const parsed = parseRepoConfig("lockfiles:\nignore:\n");

    expect(parsed).toEqual({ kind: "config", config: { lockfiles: [], ignore: [] } });
  });

  it("leaves keys it does not know alone", () => {
    const parsed = parseRepoConfig("schedule: weekly\nlockfiles:\n  - bun.lock\n");

    expect(parsed).toEqual({ kind: "config", config: { lockfiles: ["bun.lock"], ignore: [] } });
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
});
