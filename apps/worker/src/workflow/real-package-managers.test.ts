import { afterEach, describe, expect, it } from "bun:test";
import { mkdtemp, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { bun } from "../package-managers/bun";
import { npm } from "../package-managers/npm";
import type { PackageManager } from "../package-managers/package-manager";
import { renderWorkflow } from "./render-workflow";
import { createRepoDirectory, runJob, type JobResult } from "./run-workflow-steps";

/**
 * Runs the generated jobs against the real package managers and the live advisory database, on a project
 * that depends on a version of lodash with known vulnerabilities. It needs a network and the real tools, so
 * it only runs when asked for:  INTEGRATION=1 bun test src/workflow/real-package-managers.test.ts
 */
const enabled = process.env["INTEGRATION"] === "1";

describe.skipIf(!enabled)("generated jobs, run against the real package managers", () => {
  const settings = { brokerUrl: "https://audit-fix.example.workers.dev", cron: "17 6 * * 1-5" };
  const disposers: (() => Promise<void>)[] = [];
  const minutes = 120_000;

  afterEach(async () => {
    for (const dispose of disposers.splice(0)) {
      await dispose();
    }
  });

  /** A project pinned to a vulnerable lodash, with a lockfile made by the real tool. */
  const vulnerableProject = async (manager: PackageManager) => {
    const files = projects[manager.id];
    if (!files) {
      throw new Error(`No integration fixture for ${manager.id}`);
    }
    const repo = await createRepoDirectory(files.manifest);
    disposers.push(repo.dispose);
    await runIn(repo.path, files.makeLockfile);
    return repo;
  };

  const fixAndPropose = async (manager: PackageManager) => {
    const repo = await vulnerableProject(manager);
    const workflow = renderWorkflow([manager], settings);
    const temporaryRoot = tmpdir();
    const artifactPrefix = join(temporaryRoot, "audit-fix-artifacts-");
    const artifactsDir = await mkdtemp(artifactPrefix);

    const fix = await runJob({ workflow, job: `${manager.id}-fix`, repo: repo.path, artifactsDir });
    const propose = await runJob({
      workflow,
      job: `${manager.id}-propose`,
      repo: repo.path,
      artifactsDir,
      needs: { [`${manager.id}-fix`]: { outputs: { changed: fix.outputs["changed"] ?? "" } } },
      stopBefore: "Get token"
    });
    disposers.push(fix.dispose, propose.dispose);
    return { fix, propose };
  };

  for (const manager of [bun, npm]) {
    it(
      `${manager.id}: fixes a vulnerable lodash, and the patch applies to a fresh checkout`,
      async () => {
        const { fix, propose } = await fixAndPropose(manager);

        const patch = await readWorkspaceFile(fix, "audit-fix.patch");
        const lockfileInPropose = await readWorkspaceFile(propose, manager.lockfile);
        const lockfileInFix = await readWorkspaceFile(fix, manager.lockfile);
        expect(fix.conclusion).toBe("success");
        expect(fix.outputs).toEqual({ changed: "true" });
        expect(patch).toContain(manager.lockfile);
        expect(propose.conclusion).toBe("success");
        expect(lockfileInPropose).toBe(lockfileInFix);
      },
      minutes
    );
  }
});

interface ProjectFiles {
  manifest: Record<string, string>;
  /** A shell command that creates the lockfile, pinning the vulnerable version. */
  makeLockfile: string;
}

/** Keyed by package manager id, because making a lockfile is the one thing that differs per tool. */
const projects: Record<string, ProjectFiles> = {
  bun: {
    manifest: { "package.json": '{ "name": "app", "dependencies": { "lodash": "4.17.20" } }\n' },
    makeLockfile: "bun install --lockfile-only"
  },
  npm: {
    manifest: { "package.json": '{ "name": "app", "dependencies": { "lodash": "^4.17.20" } }\n' },
    makeLockfile: "npm install lodash@4.17.20 --package-lock-only --ignore-scripts"
  }
};

const runIn = async (directory: string, command: string): Promise<void> => {
  const subprocess = Bun.spawn(["bash", "-c", command], {
    cwd: directory,
    stdout: "pipe",
    stderr: "pipe"
  });
  const stderr = await new Response(subprocess.stderr).text();
  const exitCode = await subprocess.exited;
  if (exitCode !== 0) {
    throw new Error(`"${command}" failed with ${exitCode}: ${stderr}`);
  }
};

const readWorkspaceFile = async (result: JobResult, file: string): Promise<string> => {
  const path = join(result.workspace, file);
  return readFile(path, "utf8");
};
