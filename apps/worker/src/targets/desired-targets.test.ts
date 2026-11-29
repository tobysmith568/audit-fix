import { describe, expect, it } from "bun:test";
import { desiredTargets, recognised } from "./desired-targets";
import { maxTargets } from "./find-targets";
import { lockfilePath } from "./target";

describe("desiredTargets", () => {
  const files = (...lockfileDirectories: string[]): string[] => {
    return lockfileDirectories.flatMap(directory => {
      const prefix = directory === "" ? "" : `${directory}/`;
      return [`${prefix}package.json`, `${prefix}bun.lock`];
    });
  };

  const paths = (result: ReturnType<typeof desiredTargets>): string[] | string => {
    return result.kind === "targets" ? result.targets.map(lockfilePath) : result.reason;
  };

  it("lists what is found when the config lists nothing", () => {
    const result = desiredTargets({ paths: files("", "apps/web"), listed: [], ignored: [] });

    const actual = paths(result);
    expect(actual).toEqual(["bun.lock", "apps/web/bun.lock"]);
  });

  it("keeps what is listed, in the order it is listed, and adds what is new after it", () => {
    const result = desiredTargets({
      paths: files("", "a", "b"),
      listed: ["./b/bun.lock", "./bun.lock"],
      ignored: []
    });

    const actual = paths(result);
    expect(actual).toEqual(["b/bun.lock", "bun.lock", "a/bun.lock"]);
  });

  it("drops a listed lockfile that has gone, or whose package.json has", () => {
    const result = desiredTargets({
      paths: ["bun.lock", "package.json", "a/bun.lock"],
      listed: ["./bun.lock", "./a/bun.lock", "./gone/bun.lock"],
      ignored: []
    });

    const actual = paths(result);
    expect(actual).toEqual(["bun.lock"]);
  });

  it("does not add what the config ignores", () => {
    const result = desiredTargets({
      paths: files("", "fixtures2"),
      listed: [],
      ignored: ["./fixtures2/bun.lock"]
    });

    const actual = paths(result);
    expect(actual).toEqual(["bun.lock"]);
  });

  it("keeps a listed lockfile in a place that is not searched", () => {
    const result = desiredTargets({
      paths: files("vendor/lib"),
      listed: ["./vendor/lib/bun.lock"],
      ignored: []
    });

    const actual = paths(result);
    expect(actual).toEqual(["vendor/lib/bun.lock"]);
  });

  it("does not add a lockfile in a place that is not searched", () => {
    const result = desiredTargets({ paths: files("", "vendor/lib"), listed: [], ignored: [] });

    const actual = paths(result);
    expect(actual).toEqual(["bun.lock"]);
  });

  it("lists a lockfile once however it is written", () => {
    const result = desiredTargets({
      paths: files(""),
      listed: ["./bun.lock", "bun.lock"],
      ignored: []
    });

    const actual = paths(result);
    expect(actual).toEqual(["bun.lock"]);
  });

  it("ignores entries it does not understand", () => {
    const result = desiredTargets({
      paths: files(""),
      listed: ["pnpm-lock.yaml", "../bun.lock", "; rm -rf /"],
      ignored: ["???"]
    });

    const actual = paths(result);
    expect(actual).toEqual(["bun.lock"]);
  });

  it("is empty for a repo with no lockfile", () => {
    const result = desiredTargets({ paths: ["README.md"], listed: [], ignored: [] });

    const actual = paths(result);
    expect(actual).toEqual([]);
  });

  it("proposes nothing for a repo with too many lockfiles", () => {
    const directories = Array.from({ length: maxTargets + 1 }, (_, index) => `p${index}`);

    const result = desiredTargets({ paths: files(...directories), listed: [], ignored: [] });

    const actual = paths(result);
    expect(actual).toContain(`more than the ${maxTargets}`);
  });

  it("proposes nothing when two lockfiles would share a branch name", () => {
    const result = desiredTargets({ paths: files("a-b", "a/b"), listed: [], ignored: [] });

    const actual = paths(result);
    expect(actual).toContain("would both use the branch name a-b-bun-lock");
  });

  describe("recognised", () => {
    it("keeps only supported lockfiles, once each", () => {
      const targets = recognised(["./bun.lock", "bun.lock", "yarn.lock", "a/package-lock.json"]);

      const result2 = targets.map(lockfilePath);
      expect(result2).toEqual(["bun.lock", "a/package-lock.json"]);
    });
  });
});
