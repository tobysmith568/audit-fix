import { Glob } from "bun";
import { describe, expect, it } from "bun:test";
import { packageManagers } from "./registry";

/**
 * Package managers are an extension point: supporting a new one must mean adding one file here and one
 * line to the registry. These tests fail if a manager's name leaks into code that should be generic.
 */
describe("package manager architecture", () => {
  it("names no package manager or lockfile in production code outside package-managers/", async () => {
    const names = packageManagers.flatMap(manager => [manager.id, manager.lockfile]);
    const problems: string[] = [];

    for (const path of await productionFilesOutsidePackageManagers()) {
      const source = await Bun.file(path).text();
      for (const name of names) {
        const literal = new RegExp(`["'\`]${escapeRegExp(name)}["'\`]`);
        if (literal.test(source)) {
          problems.push(`${path} contains the string literal "${name}"`);
        }
      }
    }

    expect(problems).toEqual([]);
  });
});

const productionFilesOutsidePackageManagers = async (): Promise<string[]> => {
  const glob = new Glob("src/**/*.ts");
  const paths: string[] = [];
  for await (const path of glob.scan(".")) {
    if (!isTestSupport(path) && !path.startsWith("src/package-managers/")) {
      paths.push(path);
    }
  }
  return paths.sort();
};

/** Tests and fakes legitimately use realistic file names such as bun.lock as fixtures. */
const isTestSupport = (path: string): boolean => {
  return (
    path.endsWith(".test.ts") ||
    path.includes("/fake-") ||
    path.endsWith("/contract.ts") ||
    path.startsWith("src/testing/") ||
    path.endsWith("/run-workflow-steps.ts")
  );
};

const escapeRegExp = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
