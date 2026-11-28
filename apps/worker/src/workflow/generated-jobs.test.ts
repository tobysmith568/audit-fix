import { afterEach, describe, expect, it } from "bun:test";
import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { PackageManager } from "../package-managers/package-manager";
import { packageManagers } from "../package-managers/registry";
import { renderWorkflow } from "./render-workflow";
import { createRepoDirectory, runJob, type JobResult } from "./run-workflow-steps";

/**
 * Runs the real generated jobs, step by step, for every registered package manager. Only the package manager
 * itself is faked (a shim that edits files and exits the way the real tool does); everything else, including
 * change detection, patch creation, the artifact hand-off and applying the patch, is the generated script.
 */
describe("generated jobs, run against shimmed package managers", () => {
  const settings = { brokerUrl: "https://audit-fix.example.workers.dev", cron: "17 6 * * 1-5" };
  const disposers: (() => Promise<void>)[] = [];

  afterEach(async () => {
    for (const dispose of disposers.splice(0)) {
      await dispose();
    }
  });

  for (const manager of packageManagers) {
    describe(manager.id, () => {
      const workflow = renderWorkflow([manager], settings);
      const fixJob = `${manager.id}-fix`;
      const proposeJob = `${manager.id}-propose`;
      const fixStepName = manager.fixSteps()[0]?.name ?? "";
      const patchArtifact = `${manager.id}-audit-fix-patch`;

      /** One scenario's world: a repo, somewhere to put artifacts, and a log the shim writes to. */
      const setUp = async (files: Record<string, string> = {}) => {
        const repo = await createRepoDirectory({
          "package.json": '{ "name": "app" }\n',
          [manager.lockfile]: "# lock v1\n",
          "README.md": "readme\n",
          ...files
        });
        const temporaryRoot = tmpdir();
        const artifactPrefix = join(temporaryRoot, "audit-fix-artifacts-");
        const artifactsDir = await mkdtemp(artifactPrefix);
        const logDirectory = await createRepoDirectory({ "shim.log": "" });
        disposers.push(repo.dispose, logDirectory.dispose);
        return { repo, artifactsDir, logPath: join(logDirectory.path, "shim.log") };
      };

      const runFix = async (
        world: Awaited<ReturnType<typeof setUp>>,
        shim: ShimOptions
      ): Promise<JobResult> => {
        const result = await runJob({
          workflow,
          job: fixJob,
          repo: world.repo.path,
          artifactsDir: world.artifactsDir,
          shims: { [manager.id]: shimFor(shim) },
          env: { SHIM_LOG: world.logPath }
        });
        disposers.push(result.dispose);
        return result;
      };

      const edit = (file: string, text = "# fixed") => `echo "${text}" >> ${file}`;

      describe("the fix job", () => {
        it("proposes a change when the fix edits the lockfile and some advisories remain (exit 1)", async () => {
          const world = await setUp();

          const result = await runFix(world, {
            auditFix: { edits: edit(manager.lockfile), exit: 1 }
          });

          const fixStatus = statusOf(result, fixStepName);
          const patch = await readWorkspaceFile(result, "audit-fix.patch");
          const artifact = join(world.artifactsDir, patchArtifact, "audit-fix.patch");
          const uploaded = await readFile(artifact, "utf8");
          expect(result.conclusion).toBe("success");
          expect(fixStatus).toBe("ignored-failure");
          expect(result.outputs).toEqual({ changed: "true" });
          expect(patch).toContain(`+# fixed`);
          expect(patch).toContain(manager.lockfile);
          expect(uploaded).toBe(patch);
        });

        it("proposes a change when the fix edits the lockfile and everything is fixed (exit 0)", async () => {
          const world = await setUp();

          const result = await runFix(world, {
            auditFix: { edits: edit(manager.lockfile), exit: 0 }
          });

          const fixStatus = statusOf(result, fixStepName);
          expect(result.conclusion).toBe("success");
          expect(fixStatus).toBe("success");
          expect(result.outputs).toEqual({ changed: "true" });
        });

        it("proposes nothing when no advisory could be fixed (exit 1, no changes)", async () => {
          const world = await setUp();

          const result = await runFix(world, { auditFix: { exit: 1 } });

          const patchStatus = statusOf(result, "Create patch");
          const uploadStatus = statusOf(result, "Upload patch");
          expect(result.conclusion).toBe("success");
          expect(result.outputs).toEqual({ changed: "" });
          expect(patchStatus).toBe("skipped");
          expect(uploadStatus).toBe("skipped");
        });

        it("proposes nothing when there was nothing to fix (exit 0, no changes)", async () => {
          const world = await setUp();

          const result = await runFix(world, { auditFix: { exit: 0 } });

          expect(result.conclusion).toBe("success");
          expect(result.outputs).toEqual({ changed: "" });
        });

        it("fails the job when the install fails, without running the fix", async () => {
          const world = await setUp();

          const result = await runFix(world, { installExit: 1, auditFix: { exit: 0 } });

          const fixStatus = statusOf(result, fixStepName);
          const log = await readFile(world.logPath, "utf8");
          expect(result.conclusion).toBe("failure");
          expect(fixStatus).toBe("not-run");
          expect(log).not.toContain("audit");
        });

        it("installs the locked dependencies, without lifecycle scripts, before running the fix", async () => {
          const world = await setUp();

          await runFix(world, { auditFix: { exit: 0 } });

          const log = await readFile(world.logPath, "utf8");
          const [install, audit] = log.trim().split("\n");
          const installCommand = manager.installSteps()[0]?.run ?? "";
          const installArguments = installCommand.replace(`${manager.id} `, "");
          expect(install).toBe(installArguments);
          expect(install).toContain("--ignore-scripts");
          expect(audit).toStartWith("audit fix");
        });

        it("ignores changes to files other than the manager's own, so a stray edit proposes nothing", async () => {
          const world = await setUp();

          const result = await runFix(world, {
            auditFix: { edits: `${edit("README.md")}\necho new > new-file.txt`, exit: 0 }
          });

          expect(result.outputs).toEqual({ changed: "" });
        });

        it("leaves stray edits out of the patch when the lockfile also changed", async () => {
          const world = await setUp();

          const result = await runFix(world, {
            auditFix: { edits: `${edit(manager.lockfile)}\n${edit("README.md")}`, exit: 0 }
          });

          const patch = await readWorkspaceFile(result, "audit-fix.patch");
          expect(patch).toContain(manager.lockfile);
          expect(patch).not.toContain("README.md");
        });

        it("includes a changed package.json, as when an exact pin has to be bumped", async () => {
          const world = await setUp();

          const result = await runFix(world, {
            auditFix: { edits: `${edit("package.json", "// bumped")}`, exit: 0 }
          });

          const patch = await readWorkspaceFile(result, "audit-fix.patch");
          expect(result.outputs).toEqual({ changed: "true" });
          expect(patch).toContain("package.json");
        });
      });

      describe("the propose job", () => {
        const runPropose = async (
          world: Awaited<ReturnType<typeof setUp>>,
          changed: string
        ): Promise<JobResult> => {
          const result = await runJob({
            workflow,
            job: proposeJob,
            repo: world.repo.path,
            artifactsDir: world.artifactsDir,
            needs: { [fixJob]: { outputs: { changed } } },
            // The token exchange and the push need the Worker and GitHub, so they are tested with those.
            stopBefore: "Get token"
          });
          disposers.push(result.dispose);
          return result;
        };

        it("applies the fix job's patch to a fresh checkout", async () => {
          const world = await setUp();
          const fix = await runFix(world, { auditFix: { edits: edit(manager.lockfile), exit: 1 } });

          const result = await runPropose(world, fix.outputs["changed"] ?? "");

          const applyStatus = statusOf(result, "Apply patch");
          const lockfile = await readWorkspaceFile(result, manager.lockfile);
          expect(result.conclusion).toBe("success");
          expect(applyStatus).toBe("success");
          expect(lockfile).toBe("# lock v1\n# fixed\n");
        });

        it("does not run when the fix job found nothing", async () => {
          const world = await setUp();
          const fix = await runFix(world, { auditFix: { exit: 1 } });

          const result = await runPropose(world, fix.outputs["changed"] ?? "");

          expect(result.conclusion).toBe("skipped");
        });

        it("applies only the manager's own files, even from a patch that contains more", async () => {
          const world = await setUp();
          const patch = hostilePatch(manager);
          await putArtifact(world.artifactsDir, patchArtifact, patch);

          const result = await runPropose(world, "true");

          const lockfile = await readWorkspaceFile(result, manager.lockfile);
          const planted = await existsInWorkspace(result, "evil.sh");
          expect(result.conclusion).toBe("success");
          expect(lockfile).toBe("# lock v1\n# fixed\n");
          expect(planted).toBe(false);
        });

        it("fails, before asking for a token, when the patch does not apply", async () => {
          const world = await setUp({ [manager.lockfile]: "# a different lockfile\n" });
          const patch = hostilePatch(manager);
          await putArtifact(world.artifactsDir, patchArtifact, patch);

          const result = await runPropose(world, "true");

          const applyStatus = statusOf(result, "Apply patch");
          expect(result.conclusion).toBe("failure");
          expect(applyStatus).toBe("failed");
        });
      });
    });
  }
});

interface ShimOptions {
  /** Exit code of the install command. Defaults to 0. */
  installExit?: number;
  /** What `audit fix` does: shell that edits files, then the exit code. */
  auditFix: { edits?: string; exit: number };
}

/** A stand-in for a package manager: logs how it was called, edits files for `audit`, and exits as told. */
const shimFor = (options: ShimOptions): string => {
  return [
    'echo "$*" >> "$SHIM_LOG"',
    'if [ "$1" = "audit" ]; then',
    options.auditFix.edits ?? "true",
    `  exit ${options.auditFix.exit}`,
    "fi",
    `exit ${options.installExit ?? 0}`
  ].join("\n");
};

const statusOf = (result: JobResult, name: string): string | undefined => {
  return result.steps.find(step => step.name === name)?.status;
};

const putArtifact = async (root: string, name: string, patch: string): Promise<void> => {
  const directory = join(root, name);
  await mkdir(directory, { recursive: true });
  const patchPath = join(directory, "audit-fix.patch");
  await writeFile(patchPath, patch);
};

const readWorkspaceFile = async (result: JobResult, file: string): Promise<string> => {
  const path = join(result.workspace, file);
  return readFile(path, "utf8");
};

const existsInWorkspace = async (result: JobResult, file: string): Promise<boolean> => {
  const path = join(result.workspace, file);
  return Bun.file(path).exists();
};

/** A patch that updates the lockfile (as expected) and also plants a new file (which must be ignored). */
const hostilePatch = (manager: PackageManager): string => {
  return [
    "diff --git a/evil.sh b/evil.sh",
    "new file mode 100644",
    "--- /dev/null",
    "+++ b/evil.sh",
    "@@ -0,0 +1 @@",
    "+echo pwned",
    `diff --git a/${manager.lockfile} b/${manager.lockfile}`,
    `--- a/${manager.lockfile}`,
    `+++ b/${manager.lockfile}`,
    "@@ -1 +1,2 @@",
    " # lock v1",
    "+# fixed",
    ""
  ].join("\n");
};
