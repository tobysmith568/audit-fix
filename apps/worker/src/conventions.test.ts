import { Glob } from "bun";
import { describe, expect, it } from "bun:test";
import { join, resolve } from "node:path";
import * as ts from "typescript";

/**
 * Repo-wide rules that are easier to check by reading the files than to express as lint rules.
 */
describe("repo conventions", () => {
  describe("test files", () => {
    it("have exactly one top-level describe, and nothing else registered at the top level", async () => {
      const problems: string[] = [];

      for (const path of await testFiles()) {
        const absolutePath = join(repoRoot, path);
        const file = Bun.file(absolutePath);
        const source = await file.text();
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
        const absolutePath = join(repoRoot, path);
        const file = Bun.file(absolutePath);
        const text = await file.text();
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

/** The repository's root, so that the rules cover every app and not only this one. */
const repoRoot = resolve(import.meta.dir, "..", "..", "..");

const scan = async (pattern: string): Promise<string[]> => {
  const glob = new Glob(pattern);
  const paths: string[] = [];
  for await (const path of glob.scan(repoRoot)) {
    if (!path.includes("node_modules/")) {
      paths.push(path);
    }
  }
  return paths;
};

const testFiles = async (): Promise<string[]> => {
  const paths = await scan("apps/*/src/**/*.test.ts");
  return paths.sort();
};

const sourceFiles = async (): Promise<string[]> => {
  const paths: string[] = [];
  for (const pattern of ["apps/*/src/**/*.{ts,tsx}", "scripts/**/*.ts"]) {
    const found = await scan(pattern);
    paths.push(...found);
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
