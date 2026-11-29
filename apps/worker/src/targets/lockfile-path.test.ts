import { describe, expect, it } from "bun:test";
import { normaliseLockfilePath, parseLockfilePath } from "./lockfile-path";

describe("lockfile paths", () => {
  describe("normaliseLockfilePath", () => {
    it("drops one leading ./ and keeps the rest", () => {
      const firstActual = normaliseLockfilePath("./apps/web/bun.lock");
      expect(firstActual).toBe("apps/web/bun.lock");
      const secondActual = normaliseLockfilePath("apps/web/bun.lock");
      expect(secondActual).toBe("apps/web/bun.lock");
    });

    it("accepts letters, digits and ._@+-", () => {
      const firstActual = normaliseLockfilePath("@scope/pkg-1.2_b+c/bun.lock");
      expect(firstActual).toBe("@scope/pkg-1.2_b+c/bun.lock");
    });

    const rejected = [
      "",
      "/bun.lock",
      "-bun.lock",
      "../bun.lock",
      "a/../bun.lock",
      "a..b/bun.lock",
      "a//bun.lock",
      "a/bun.lock/",
      "././bun.lock",
      "a/./bun.lock",
      "a b/bun.lock",
      "a;rm -rf/bun.lock",
      "$(id)/bun.lock",
      "a\nb/bun.lock",
      "a`id`/bun.lock",
      "ünï/bun.lock"
    ];
    for (const path of rejected) {
      it(`rejects ${JSON.stringify(path)}`, () => {
        const secondActual = normaliseLockfilePath(path);
        expect(secondActual).toBeNull();
      });
    }
  });

  describe("parseLockfilePath", () => {
    it("reads the manager from the file name and the directory from the rest", () => {
      const target = parseLockfilePath("./apps/web/package-lock.json");

      expect(target?.manager.id).toBe("npm");
      expect(target?.directory).toBe("apps/web");
    });

    it("gives the root the empty directory", () => {
      const target = parseLockfilePath("bun.lock");

      expect(target?.manager.id).toBe("bun");
      expect(target?.directory).toBe("");
    });

    it("does not recognise a file that is not a supported lockfile", () => {
      const firstActual = parseLockfilePath("pnpm-lock.yaml");
      expect(firstActual).toBeNull();
      const secondActual = parseLockfilePath("apps/web/package.json");
      expect(secondActual).toBeNull();
      const thirdActual = parseLockfilePath("apps/web/bun.lock.bak");
      expect(thirdActual).toBeNull();
    });

    it("refuses a directory that has no letter or digit, because no branch name can be made from it", () => {
      const actual = parseLockfilePath("_/bun.lock");
      expect(actual).toBeNull();
      expect(parseLockfilePath("a/_/bun.lock")?.directory).toBe("a/_");
    });
  });
});
