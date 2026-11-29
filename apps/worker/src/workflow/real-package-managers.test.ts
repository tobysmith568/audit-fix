import { afterEach, describe, expect, it } from "bun:test";
import { mkdtemp, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { bun } from "../package-managers/bun";
import { npm } from "../package-managers/npm";
import type { PackageManager } from "../package-managers/package-manager";
import { lockfilePath } from "../targets/target";
import { targetKey } from "../targets/target-key";
import { renderWorkflow } from "./render-workflow";
import { createRepoDirectory, runJob, type JobResult } from "./run-workflow-steps";

/**
 * Runs the generated jobs against the real package managers and the live advisory database, on a project
 * that depends on a version of lodash with known vulnerabilities, with its lockfile at the root and in a
 * subdirectory. It needs a network and the real tools, so it only runs when asked for:
 *   INTEGRATION=1 bun test src/workflow/real-package-managers.test.ts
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

  /** A project pinned to a vulnerable lodash, in the given directory, with a lockfile made by the real tool. */
  const vulnerableProject = async (manager: PackageManager, directory: string) => {
    const files = projects[manager.id];
    if (!files) {
      throw new Error(`No integration fixture for ${manager.id}`);
    }
    const prefix = directory === "" ? "" : `${directory}/`;
    const manifest: Record<string, string> = {};
    for (const [name, content] of Object.entries(files.manifest)) {
      manifest[`${prefix}${name}`] = content;
    }
    const repo = await createRepoDirectory(manifest);
    disposers.push(repo.dispose);
    const projectDirectory = directory === "" ? repo.path : join(repo.path, directory);
    await runIn(projectDirectory, files.makeLockfile);
    return repo;
  };

  const fixAndPropose = async (manager: PackageManager, directory: string) => {
    const repo = await vulnerableProject(manager, directory);
    const workflow = renderWorkflow([manager], settings);
    const temporaryRoot = tmpdir();
    const artifactPrefix = join(temporaryRoot, "audit-fix-artifacts-");
    const artifactsDir = await mkdtemp(artifactPrefix);
    const target = { manager, directory };
    const leg = { prefix: directory === "" ? "" : `${directory}/`, key: targetKey(target) };
    const plan = { outputs: { [manager.id]: JSON.stringify([leg]) } };

    const fix = await runJob({
      workflow,
      job: `${manager.id}-fix`,
      repo: repo.path,
      artifactsDir,
      matrix: leg,
      needs: { plan }
    });
    const propose = await runJob({
      workflow,
      job: `${manager.id}-propose`,
      repo: repo.path,
      artifactsDir,
      matrix: leg,
      needs: { plan },
      stopBefore: "Get token"
    });
    disposers.push(fix.dispose, propose.dispose);
    return { fix, propose, target };
  };

  for (const manager of [bun, npm]) {
    for (const directory of ["", "apps/web"]) {
      const where = directory === "" ? "at the root" : `in ${directory}`;

      it(
        `${manager.id} ${where}: fixes a vulnerable lodash, and the patch applies to a fresh checkout`,
        async () => {
          const { fix, propose, target } = await fixAndPropose(manager, directory);

          const lockfile = lockfilePath(target);
          const patch = await readWorkspaceFile(fix, "audit-fix.patch");
          const fixed = await readWorkspaceFile(fix, lockfile);
          const applied = await readWorkspaceFile(propose, lockfile);
          expect(fix.conclusion).toBe("success");
          expect(patch).toContain(lockfile);
          expect(propose.conclusion).toBe("success");
          expect(applied).toBe(fixed);
        },
        minutes
      );
    }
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

const runIn = async (directory: string, command: string): Promise<undefined> => {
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
  return undefined;
};

const readWorkspaceFile = async (result: JobResult, file: string): Promise<string> => {
  const path = join(result.workspace, file);
  return readFile(path, "utf8");
};
