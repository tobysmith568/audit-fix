import { describe, expect, it } from "bun:test";
import { findTargets, isCandidateLockfile, isIgnoredLocation } from "./find-targets";
import { lockfilePath } from "./target";

describe("finding targets", () => {
  const found = (paths: string[]): string[] => findTargets(paths).map(lockfilePath);

  describe("findTargets", () => {
    it("finds a lockfile at the root", () => {
      const actual = found(["package.json", "bun.lock", "README.md"]);
      expect(actual).toEqual(["bun.lock"]);
    });

    it("finds lockfiles at any depth", () => {
      const paths = [
        "apps/web/package.json",
        "apps/web/bun.lock",
        "tools/scripts/deep/er/package.json",
        "tools/scripts/deep/er/package-lock.json"
      ];

      const actual = found(paths);
      expect(actual).toEqual(["apps/web/bun.lock", "tools/scripts/deep/er/package-lock.json"]);
    });

    it("needs every tracked file beside the lockfile", () => {
      const firstActual = found(["apps/web/bun.lock"]);
      expect(firstActual).toEqual([]);
      const secondActual = found(["apps/web/package.json"]);
      expect(secondActual).toEqual([]);
    });

    it("finds both managers in one directory, in registry order", () => {
      const paths = ["package.json", "package-lock.json", "bun.lock"];

      const actual = found(paths);
      expect(actual).toEqual(["bun.lock", "package-lock.json"]);
    });

    it("lists the root first, then directories in path order", () => {
      const paths = [
        "b/package.json",
        "b/bun.lock",
        "package.json",
        "bun.lock",
        "a/package.json",
        "a/bun.lock"
      ];

      const actual = found(paths);
      expect(actual).toEqual(["bun.lock", "a/bun.lock", "b/bun.lock"]);
    });

    it("does not recognise lockfiles of managers we do not support", () => {
      const actual = found(["package.json", "pnpm-lock.yaml", "yarn.lock", "bun.lockb"]);
      expect(actual).toEqual([]);
    });

    it("matches whole file names only", () => {
      const firstActual = found(["package.json", "my-bun.lock", "bun.lock.bak"]);
      expect(firstActual).toEqual([]);
    });

    const ignored = [
      "node_modules/dep/bun.lock",
      "apps/web/node_modules/dep/bun.lock",
      "vendor/lib/bun.lock",
      "test/fixtures/app/bun.lock",
      "__fixtures__/app/bun.lock",
      "testdata/app/bun.lock",
      ".github/tools/bun.lock",
      ".hidden/bun.lock"
    ];
    for (const lockfile of ignored) {
      it(`does not search ${lockfile}`, () => {
        const separator = lockfile.lastIndexOf("/");
        const directory = lockfile.slice(0, separator);

        const secondActual = found([`${directory}/package.json`, lockfile]);
        expect(secondActual).toEqual([]);
      });
    }

    it("ignores a name only when it is a whole directory name", () => {
      const paths = ["my-vendor/package.json", "my-vendor/bun.lock", "fixtures.d/package.json"];

      const actual = found(paths);
      expect(actual).toEqual(["my-vendor/bun.lock"]);
    });

    it("searches a file called like an ignored directory", () => {
      const actual = found(["package.json", "bun.lock", "vendor"]);
      expect(actual).toEqual(["bun.lock"]);
    });
  });

  describe("isIgnoredLocation", () => {
    it("looks at directories, not at the file name", () => {
      const firstActual = isIgnoredLocation(".audit-fix.yml");
      expect(firstActual).toBe(false);
      const secondActual = isIgnoredLocation("a/.b/c");
      expect(secondActual).toBe(true);
    });
  });

  describe("isCandidateLockfile", () => {
    it("is true for a supported lockfile at any depth", () => {
      const firstActual = isCandidateLockfile("bun.lock");
      expect(firstActual).toBe(true);
      const secondActual = isCandidateLockfile("a/b/package-lock.json");
      expect(secondActual).toBe(true);
    });

    it("is false for anything else, and for a lockfile in an ignored place", () => {
      const firstActual = isCandidateLockfile("package.json");
      expect(firstActual).toBe(false);
      const secondActual = isCandidateLockfile("a/pnpm-lock.yaml");
      expect(secondActual).toBe(false);
      const thirdActual = isCandidateLockfile("node_modules/a/bun.lock");
      expect(thirdActual).toBe(false);
    });
  });
});
