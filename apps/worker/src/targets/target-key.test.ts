import { describe, expect, it } from "bun:test";
import { bun } from "../package-managers/bun";
import { npm } from "../package-managers/npm";
import { targetKey } from "./target-key";

describe("target keys", () => {
  it("is the lockfile's path with its punctuation made into dashes", () => {
    const root = targetKey({ manager: bun, directory: "" });
    const nested = targetKey({ manager: bun, directory: "apps/web" });
    const npmNested = targetKey({ manager: npm, directory: "tools" });

    expect(root).toBe("bun-lock");
    expect(nested).toBe("apps-web-bun-lock");
    expect(npmNested).toBe("tools-package-lock-json");
    expect(nested).not.toContain("/");
  });

  it("turns every run of other characters into one dash", () => {
    const key = targetKey({ manager: bun, directory: "@scope//pkg.v2_x+y" });

    expect(key).toBe("-scope-pkg-v2-x-y-bun-lock");
  });

  it("keeps case, because branch names are case sensitive", () => {
    const key = targetKey({ manager: bun, directory: "Apps/Web" });

    expect(key).toBe("Apps-Web-bun-lock");
  });

  it("makes the same key for paths that differ only in their separators, which is why such a repo is not proposed", () => {
    const first = targetKey({ manager: bun, directory: "a-b" });
    const second = targetKey({ manager: bun, directory: "a/b" });

    expect(first).toBe(second);
  });

  it("makes a different key for each manager in one directory", () => {
    const first = targetKey({ manager: bun, directory: "" });
    const second = targetKey({ manager: npm, directory: "" });

    expect(first).not.toBe(second);
  });
});
