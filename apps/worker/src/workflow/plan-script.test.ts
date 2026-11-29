import { afterEach, describe, expect, it } from "bun:test";
import { packageManagers } from "../package-managers/registry";
import { parseLockfilePath } from "../targets/lockfile-path";
import { targetKey } from "../targets/target-key";
import { yqShim } from "../testing/yq-shim";
import { renderWorkflow } from "./render-workflow";
import { createRepoDirectory, runJob, type JobResult } from "./run-workflow-steps";

/**
 * Runs the generated plan step for real, over configs of every shape, and compares what it makes with the Worker's
 * own code. The two must agree about what each lockfile is called, because the Worker recognises the branches the
 * pipeline pushes by it.
 */
describe("the generated plan step", () => {
  const workflow = renderWorkflow(packageManagers, {
    brokerUrl: "https://audit-fix.example.workers.dev",
    cron: "17 6 * * 1-5"
  });
  const disposers: (() => Promise<void>)[] = [];

  afterEach(async () => {
    for (const dispose of disposers.splice(0)) {
      await dispose();
    }
  });

  type Entry = { prefix: string; key: string; title: string };

  const plan = async (config: string | null): Promise<JobResult> => {
    const files: Record<string, string> = { "README.md": "x" };
    if (config !== null) {
      files[".audit-fix.yml"] = config;
    }
    const repo = await createRepoDirectory(files);
    const result = await runJob({
      workflow,
      job: "plan",
      repo: repo.path,
      artifactsDir: repo.path,
      shims: { yq: yqShim() }
    });
    disposers.push(repo.dispose, result.dispose);
    return result;
  };

  /** One manager's list from the step's outputs. */
  const listOf = (result: JobResult, id: string): Entry[] => {
    return JSON.parse(result.outputs[id] || "[]") as Entry[];
  };

  const listing = (...entries: string[]): string => {
    return `lockfiles:\n${entries.map(entry => `  - ${JSON.stringify(entry)}`).join("\n")}\n`;
  };

  it("gives each manager the lockfiles that are its own, as a prefix and a key", async () => {
    const config = listing("./bun.lock", "./apps/web/bun.lock", "tools/package-lock.json");

    const result = await plan(config);

    const bunList = listOf(result, "bun");
    const npmList = listOf(result, "npm");
    expect(bunList).toEqual([
      { prefix: "", key: "bun-lock", title: "Audit fix bun.lock" },
      { prefix: "apps/web/", key: "apps-web-bun-lock", title: "Audit fix apps/web/bun.lock" }
    ]);
    expect(npmList).toEqual([
      {
        prefix: "tools/",
        key: "tools-package-lock-json",
        title: "Audit fix tools/package-lock.json"
      }
    ]);
  });

  it("leaves out what is not a lockfile of a manager it knows, without failing", async () => {
    const config = listing(
      "pnpm-lock.yaml",
      "apps/package.json",
      "bun.lockb",
      "my-bun.lock",
      "bun.lock"
    );

    const result = await plan(config);

    expect(result.conclusion).toBe("success");
    const bunList = listOf(result, "bun");
    const npmList = listOf(result, "npm");
    expect(bunList).toEqual([{ prefix: "", key: "bun-lock", title: "Audit fix bun.lock" }]);
    expect(npmList).toEqual([]);
  });

  it("lists a lockfile once however many times, and however, it is written", async () => {
    const config = listing("./bun.lock", "bun.lock", "./apps/web/bun.lock", "apps/web/bun.lock");

    const result = await plan(config);

    const bunList = listOf(result, "bun");
    expect(bunList).toEqual([
      { prefix: "", key: "bun-lock", title: "Audit fix bun.lock" },
      { prefix: "apps/web/", key: "apps-web-bun-lock", title: "Audit fix apps/web/bun.lock" }
    ]);
  });

  it("lists nothing for a config that lists nothing", async () => {
    const result = await plan("lockfiles: []\n");

    expect(result.outputs["bun"]).toBe("[]");
    expect(result.outputs["npm"]).toBe("[]");
  });

  describe("the title of each fix, which is also its commit message", () => {
    const titlesOf = (result: JobResult): string[] => {
      const bunList = listOf(result, "bun");
      const npmList = listOf(result, "npm");
      return [...bunList, ...npmList].map(entry => entry.title);
    };
    const lockfiles = "lockfiles:\n  - ./bun.lock\n  - ./apps/web/package-lock.json\n";
    const conventional = [
      "fix(deps): audit fix bun.lock",
      "fix(deps): audit fix apps/web/package-lock.json"
    ];
    const plain = ["Audit fix bun.lock", "Audit fix apps/web/package-lock.json"];

    it("is conventional when the config says conventionalCommits: true", async () => {
      const result = await plan(`conventionalCommits: true\n${lockfiles}`);

      const titles = titlesOf(result);
      expect(titles).toEqual(conventional);
    });

    it("is plain when the config says conventionalCommits: false", async () => {
      const result = await plan(`conventionalCommits: false\n${lockfiles}`);

      const titles = titlesOf(result);
      expect(titles).toEqual(plain);
    });

    it("is plain when the config does not say, or says nothing, or says something else", async () => {
      const missing = await plan(lockfiles);
      const empty = await plan(`conventionalCommits:\n${lockfiles}`);
      const odd = await plan(`conventionalCommits: maybe\n${lockfiles}`);
      const number = await plan(`conventionalCommits: 1\n${lockfiles}`);

      const missingTitles = titlesOf(missing);
      const emptyTitles = titlesOf(empty);
      const oddTitles = titlesOf(odd);
      const numberTitles = titlesOf(number);
      expect(missingTitles).toEqual(plain);
      expect(emptyTitles).toEqual(plain);
      expect(oddTitles).toEqual(plain);
      expect(numberTitles).toEqual(plain);
    });

    it("reads the setting wherever it is in the file, and next to comments", async () => {
      const result = await plan(`${lockfiles}# on purpose\nconventionalCommits: true # yes\n`);

      const titles = titlesOf(result);
      expect(titles).toEqual(conventional);
    });

    it("does not let the setting change which lockfiles are listed", async () => {
      const on = await plan(`conventionalCommits: true\n${lockfiles}`);
      const off = await plan(`conventionalCommits: false\n${lockfiles}`);

      const paths = (result: JobResult) => {
        const list = [...listOf(result, "bun"), ...listOf(result, "npm")];
        return list.map(entry => `${entry.prefix}|${entry.key}`);
      };
      const onPaths = paths(on);
      const offPaths = paths(off);
      expect(onPaths).toEqual(offPaths);
    });
  });

  describe("fails, rather than carrying on with something it does not understand", () => {
    it("when the config has no lockfiles at all", async () => {
      const ignoreOnly = await plan("ignore:\n  - ./a/bun.lock\n");
      const commentsOnly = await plan("# nothing yet\n");

      expect(ignoreOnly.conclusion).toBe("failure");
      expect(commentsOnly.conclusion).toBe("failure");
    });

    it("when a lockfile is not written as text", async () => {
      const numbers = await plan("lockfiles:\n  - 1\n");
      const nested = await plan("lockfiles:\n  - a: b\n");

      expect(numbers.conclusion).toBe("failure");
      expect(nested.conclusion).toBe("failure");
    });

    it("when the lockfiles are not a list", async () => {
      const result = await plan("lockfiles: bun.lock\n");

      expect(result.conclusion).toBe("failure");
    });

    it("when the repo has no config", async () => {
      const result = await plan(null);

      expect(result.conclusion).toBe("failure");
    });

    it("when the config is not valid YAML", async () => {
      const result = await plan("lockfiles: [unclosed\n");

      expect(result.conclusion).toBe("failure");
    });
  });

  describe("agrees with the Worker about what a lockfile is called", () => {
    const paths = [
      "bun.lock",
      "./bun.lock",
      "apps/web/bun.lock",
      "apps/Web_2/package-lock.json",
      "a-b/bun.lock",
      "@scope/pkg/bun.lock",
      "a.b+c@d/bun.lock",
      "a/b/c/d/e/bun.lock"
    ];

    it.each(paths)("for %s", async path => {
      const target = parseLockfilePath(path);
      if (target === null) {
        throw new Error(`${path} is not a lockfile path`);
      }
      const config = listing(path);

      const result = await plan(config);

      const prefix = target.directory === "" ? "" : `${target.directory}/`;
      const key = targetKey(target);
      const list = listOf(result, target.manager.id);
      const named = list.map(entry => ({ prefix: entry.prefix, key: entry.key }));
      expect(named).toEqual([{ prefix, key }]);
    });
  });
});
