import { Glob } from "bun";
import { describe, expect, it } from "bun:test";
import * as ts from "typescript";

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

  describe("comments", () => {
    it("never start a /** block that is separated from the code below it by a blank line", async () => {
      const problems: string[] = [];

      for (const path of await sourceFiles()) {
        const text = await Bun.file(path).text();
        const source = ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true);
        for (const position of detachedDocComments(source, text)) {
          const { line } = source.getLineAndCharacterOfPosition(position);
          problems.push(
            `${path}:${line + 1}: a /** comment, then a blank line. TypeScript attaches it to the next declaration as its documentation. Use /* for a comment about the whole file, and keep /** for the line directly above what it documents.`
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

const sourceFiles = async (): Promise<string[]> => {
  const paths: string[] = [];
  for (const pattern of ["src/**/*.ts", "scripts/**/*.ts"]) {
    const glob = new Glob(pattern);
    for await (const path of glob.scan(".")) {
      paths.push(path);
    }
  }
  return paths.sort();
};

/** Where each /** block starts that the parser treats as documentation for code that is not directly below it. */
const detachedDocComments = (source: ts.SourceFile, text: string): number[] => {
  const positions: number[] = [];
  const visit = (node: ts.Node) => {
    const docs = (node as unknown as { jsDoc?: ts.JSDoc[] }).jsDoc ?? [];
    for (const doc of docs) {
      const codeStart = node.getStart(source);
      const between = text.slice(doc.end, codeStart);
      if (/\n[ \t]*\n/.test(between)) {
        const opener = text.indexOf("/**", doc.pos);
        positions.push(opener);
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return positions;
};
