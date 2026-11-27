import { Glob } from "bun";
import { describe, expect, it } from "bun:test";

/**
 * Repo-wide rules that are easier to check by reading the files than to express as lint rules.
 */
describe("repo conventions", () => {
  describe("test files", () => {
    it("have exactly one top-level describe, and nothing else registered at the top level", async () => {
      const problems: string[] = [];

      for (const path of await testFiles()) {
        const source = await Bun.file(path).text();
        const describes = source.match(/^describe(\.\w+)?\(/gm) ?? [];
        const others =
          source.match(/^(it|test|beforeEach|afterEach|beforeAll|afterAll)(\.\w+)?\(/gm) ?? [];
        if (describes.length !== 1) {
          problems.push(`${path}: has ${describes.length} top-level describe blocks, expected 1`);
        }
        if (others.length > 0) {
          problems.push(
            `${path}: registers ${others.length} tests or hooks outside the top-level describe`
          );
        }
      }

      expect(problems).toEqual([]);
    });
  });
});

const testFiles = async (): Promise<string[]> => {
  const glob = new Glob("src/**/*.test.ts");
  const paths: string[] = [];
  for await (const path of glob.scan(".")) {
    paths.push(path);
  }
  return paths.sort();
};
