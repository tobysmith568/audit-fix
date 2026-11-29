import { afterEach, describe, expect, it } from "bun:test";
import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { packageManagers } from "../package-managers/registry";
import { inDirectory } from "../targets/target";
import { targetKey } from "../targets/target-key";
import { renderWorkflow } from "./render-workflow";
import { createRepoDirectory, runJob, type JobResult, type StepStatus } from "./run-workflow-steps";

/**
 * Runs the real generated jobs, step by step, for every registered package manager, with its lockfile at the root
 * and in a subdirectory. Only the package manager itself is faked (a shim that edits files and exits the way the
 * real tool does); everything else, including the patch, the artifact hand-off and the guards on what is
 * proposed, is the generated script.
 */
describe("generated jobs, run against shimmed package managers", () => {
  const settings = { brokerUrl: "https://audit-fix.example.workers.dev", cron: "17 6 * * 1-5" };
  const workflow = renderWorkflow(packageManagers, settings);
  const disposers: (() => Promise<void>)[] = [];

  afterEach(async () => {
    for (const dispose of disposers.splice(0)) {
      await dispose();
    }
  });

  for (const manager of packageManagers) {
    for (const directory of ["", "apps/web"]) {
      const where = directory === "" ? "at the root" : `in ${directory}`;

      describe(`${manager.id} ${where}`, () => {
        const target = { manager, directory };
        const key = targetKey(target);
        const lockfile = inDirectory(directory, manager.lockfile);
        const matrix = { prefix: directory === "" ? "" : `${directory}/`, key };
        const fixJob = `${manager.id}-fix`;
        const proposeJob = `${manager.id}-propose`;
        /** What the plan job outputs for this manager: just this lockfile, or (when empty) none. */
        const planOutputs = (lockfiles: unknown[] = [matrix]) => {
          return { [manager.id]: JSON.stringify(lockfiles) };
        };
        const fixStepName = manager.fixSteps()[0]?.name ?? "";
        const patchArtifact = `audit-fix-patch-${key}`;
        /** The repo's README as the shim, which runs in the lockfile's directory, would reach it. */
        const readme = directory === "" ? "README.md" : "../../README.md";

        /** One scenario's world: a repo, somewhere to put artifacts, and a log the shim writes to. */
        const setUp = async () => {
          const repo = await createRepoDirectory({
            [inDirectory(directory, "package.json")]: '{ "name": "app" }\n',
            [lockfile]: "# lock v1\n",
            "README.md": "readme\n"
          });
          const temporaryRoot = tmpdir();
          const artifactPrefix = join(temporaryRoot, "audit-fix-artifacts-");
          const artifactsDir = await mkdtemp(artifactPrefix);
          const logDirectory = await createRepoDirectory({ "shim.log": "" });
          disposers.push(repo.dispose, logDirectory.dispose);
          return { repo, artifactsDir, logPath: join(logDirectory.path, "shim.log") };
        };
        type World = Awaited<ReturnType<typeof setUp>>;

        const runFix = async (world: World, shim: ShimOptions): Promise<JobResult> => {
          const result = await runJob({
            workflow,
            job: fixJob,
            repo: world.repo.path,
            artifactsDir: world.artifactsDir,
            matrix,
            shims: { [manager.id]: shimFor(shim) },
            env: { SHIM_LOG: world.logPath }
          });
          disposers.push(result.dispose);
          return result;
        };

        const edit = (file: string, text = "# fixed") => `echo "${text}" >> ${file}`;

        describe("the fix job", () => {
          it("uploads a patch when the fix edits the lockfile and some advisories remain (exit 1)", async () => {
            const world = await setUp();

            const result = await runFix(world, {
              auditFix: { edits: edit(manager.lockfile), exit: 1 }
            });

            const fixStatus = statusOf(result, fixStepName);
            const fixStep = result.steps.find(step => step.name === fixStepName);
            const patch = await readWorkspaceFile(result, "audit-fix.patch");
            const uploaded = await readArtifact(world, patchArtifact);
            expect(result.conclusion).toBe("success");
            expect(fixStatus).toBe("success");
            expect(fixStep?.stdout).toContain("::notice::");
            expect(patch).toContain(`+# fixed`);
            expect(patch).toContain(lockfile);
            expect(uploaded).toBe(patch);
          });

          it("uploads a patch when the fix edits the lockfile and everything is fixed (exit 0)", async () => {
            const world = await setUp();

            const result = await runFix(world, {
              auditFix: { edits: edit(manager.lockfile), exit: 0 }
            });

            const fixStatus = statusOf(result, fixStepName);
            const uploaded = await readArtifact(world, patchArtifact);
            expect(result.conclusion).toBe("success");
            expect(fixStatus).toBe("success");
            expect(uploaded).toContain(lockfile);
          });

          it("uploads an empty patch when nothing could be fixed (exit 1, no changes)", async () => {
            const world = await setUp();

            const result = await runFix(world, { auditFix: { exit: 1 } });

            const uploaded = await readArtifact(world, patchArtifact);
            expect(result.conclusion).toBe("success");
            expect(uploaded).toBe("");
          });

          it("uploads an empty patch when there was nothing to fix (exit 0, no changes)", async () => {
            const world = await setUp();

            const result = await runFix(world, { auditFix: { exit: 0 } });

            const uploaded = await readArtifact(world, patchArtifact);
            expect(result.conclusion).toBe("success");
            expect(uploaded).toBe("");
          });

          it("fails the job when the install fails, without running the fix or uploading anything", async () => {
            const world = await setUp();

            const result = await runFix(world, { installExit: 1, auditFix: { exit: 0 } });

            const fixStatus = statusOf(result, fixStepName);
            const uploadStatus = statusOf(result, "Upload patch");
            const log = await readFile(world.logPath, "utf8");
            expect(result.conclusion).toBe("failure");
            expect(fixStatus).toBe("not-run");
            expect(uploadStatus).toBe("not-run");
            expect(log).not.toContain(" audit fix");
          });

          it("installs the locked dependencies, without lifecycle scripts, before running the fix", async () => {
            const world = await setUp();

            await runFix(world, { auditFix: { exit: 0 } });

            const log = await readFile(world.logPath, "utf8");
            const [install, audit] = log.trim().split("\n");
            const installCommand = manager.installSteps()[0]?.run ?? "";
            const installArguments = installCommand.replace(`${manager.id} `, "");
            expect(install).toEndWith(` ${installArguments}`);
            expect(install).toContain("--ignore-scripts");
            expect(audit).toContain(" audit fix");
          });

          it("installs and fixes in the lockfile's directory", async () => {
            const world = await setUp();

            await runFix(world, { auditFix: { exit: 0 } });

            const log = await readFile(world.logPath, "utf8");
            const directories = log
              .trim()
              .split("\n")
              .map(line => line.split(" ")[0] ?? "");
            const expected = directory === "" ? "workspace" : `workspace/${directory}`;
            for (const where of directories) {
              expect(where).toEndWith(expected);
            }
            expect(directories).toHaveLength(2);
          });

          it("ignores changes to files other than the target's own, so a stray edit proposes nothing", async () => {
            const world = await setUp();

            const result = await runFix(world, {
              auditFix: { edits: `${edit(readme)}\necho new > new-file.txt`, exit: 0 }
            });

            const uploaded = await readArtifact(world, patchArtifact);
            expect(result.conclusion).toBe("success");
            expect(uploaded).toBe("");
          });

          it("leaves stray edits out of the patch when the lockfile also changed", async () => {
            const world = await setUp();

            const result = await runFix(world, {
              auditFix: { edits: `${edit(manager.lockfile)}\n${edit(readme)}`, exit: 0 }
            });

            const patch = await readWorkspaceFile(result, "audit-fix.patch");
            expect(patch).toContain(lockfile);
            expect(patch).not.toContain("README.md");
          });

          it("includes a changed package.json, as when an exact pin has to be bumped", async () => {
            const world = await setUp();

            const result = await runFix(world, {
              auditFix: { edits: edit("package.json", "// bumped"), exit: 0 }
            });

            const patch = await readWorkspaceFile(result, "audit-fix.patch");
            const packageJson = inDirectory(directory, "package.json");
            expect(patch).toContain(packageJson);
          });
        });

        describe("the propose job", () => {
          const planned = { outputs: planOutputs(), result: "success" };

          const runPropose = async (
            world: World,
            options: { stopBefore?: string } = {}
          ): Promise<JobResult> => {
            const result = await runJob({
              workflow,
              job: proposeJob,
              repo: world.repo.path,
              artifactsDir: world.artifactsDir,
              matrix,
              needs: { plan: planned },
              // The token exchange and the push need the Worker and GitHub, so they are tested with those.
              stopBefore: options.stopBefore ?? "Get token"
            });
            disposers.push(result.dispose);
            return result;
          };

          it("applies the fix job's patch to a fresh checkout", async () => {
            const world = await setUp();
            await runFix(world, { auditFix: { edits: edit(manager.lockfile), exit: 1 } });

            const result = await runPropose(world);

            const applied = await readWorkspaceFile(result, lockfile);
            expect(result.conclusion).toBe("success");
            expectStep(result, "Apply patch", "success");
            expect(applied).toBe("# lock v1\n# fixed\n");
          });

          it("does nothing, and does not go on to ask for a token, when the fix job found nothing", async () => {
            const world = await setUp();
            await runFix(world, { auditFix: { exit: 1 } });

            const result = await runJob({
              workflow,
              job: proposeJob,
              repo: world.repo.path,
              artifactsDir: world.artifactsDir,
              matrix,
              needs: { plan: planned }
            });
            disposers.push(result.dispose);

            expect(result.conclusion).toBe("success");
            expectStep(result, "Apply patch", "skipped");
            expectStep(result, "Get token", "skipped");
            expectStep(result, "Push branch", "skipped");
          });

          it("applies only the lockfile's own files, even from a patch that contains more", async () => {
            const world = await setUp();
            await runFix(world, { auditFix: { exit: 1 } });
            const patch = hostilePatch(lockfile);
            await putPatch(world, key, patch);

            const result = await runPropose(world);

            const applied = await readWorkspaceFile(result, lockfile);
            const planted = await existsInWorkspace(result, "evil.sh");
            expect(result.conclusion).toBe("success");
            expect(applied).toBe("# lock v1\n# fixed\n");
            expect(planted).toBe(false);
          });

          it("fails, before asking for a token, when the patch does not apply", async () => {
            const world = await setUp();
            await runFix(world, { auditFix: { exit: 1 } });
            const patch = hostilePatch(lockfile);
            await putPatch(world, key, patch);
            const lockfileOnDisk = join(world.repo.path, lockfile);
            await writeFile(lockfileOnDisk, "# a different lockfile\n");

            const result = await runPropose(world);

            expect(result.conclusion).toBe("failure");
            expectStep(result, "Apply patch", "failed");
          });

          it("fails when the fix job uploaded no patch, which is what it does when it fails", async () => {
            const world = await setUp();

            const result = await runPropose(world);

            expect(result.conclusion).toBe("failure");
            expectStep(result, "Download patch", "failed");
          });

          it("does not run when there are no lockfiles to fix", async () => {
            const world = await setUp();

            const result = await runJob({
              workflow,
              job: proposeJob,
              repo: world.repo.path,
              artifactsDir: world.artifactsDir,
              matrix,
              needs: { plan: { outputs: planOutputs([]) } }
            });
            disposers.push(result.dispose);

            expect(result.conclusion).toBe("skipped");
          });

          it("does not run when the plan failed", async () => {
            const world = await setUp();

            const result = await runJob({
              workflow,
              job: proposeJob,
              repo: world.repo.path,
              artifactsDir: world.artifactsDir,
              matrix,
              needs: { plan: { outputs: planOutputs(), result: "failure" } }
            });
            disposers.push(result.dispose);

            expect(result.conclusion).toBe("skipped");
          });
        });

        describe("the fix job's own guard", () => {
          it("does not run when there are no lockfiles to fix", async () => {
            const world = await setUp();

            const result = await runJob({
              workflow,
              job: fixJob,
              repo: world.repo.path,
              artifactsDir: world.artifactsDir,
              matrix,
              needs: { plan: { outputs: planOutputs([]) } }
            });
            disposers.push(result.dispose);

            expect(result.conclusion).toBe("skipped");
          });
        });
      });
    }
  }
});

interface ShimOptions {
  /** Exit code of the install command. Defaults to 0. */
  installExit?: number;
  /** What `audit fix` does: shell that edits files, then the exit code. */
  auditFix: { edits?: string; exit: number };
}

/** A stand-in for a package manager: logs where and how it was called, edits files for `audit`, and exits as told. */
const shimFor = (options: ShimOptions): string => {
  return [
    'echo "$PWD $*" >> "$SHIM_LOG"',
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

const expectStep = (result: JobResult, name: string, status: StepStatus): void => {
  const actual = statusOf(result, name);
  expect(actual).toBe(status);
};

const readWorkspaceFile = async (result: JobResult, file: string): Promise<string> => {
  const path = join(result.workspace, file);
  return readFile(path, "utf8");
};

const readArtifact = async (world: { artifactsDir: string }, name: string): Promise<string> => {
  const path = join(world.artifactsDir, name, "audit-fix.patch");
  return readFile(path, "utf8");
};

const putPatch = async (world: { artifactsDir: string }, key: string, patch: string) => {
  const directory = join(world.artifactsDir, `audit-fix-patch-${key}`);
  await mkdir(directory, { recursive: true });
  const patchPath = join(directory, "audit-fix.patch");
  await writeFile(patchPath, patch);
};

const existsInWorkspace = async (result: JobResult, file: string): Promise<boolean> => {
  const path = join(result.workspace, file);
  return Bun.file(path).exists();
};

/** A patch that updates the lockfile (as expected) and also plants a new file (which must be ignored). */
const hostilePatch = (lockfile: string): string => {
  return [
    "diff --git a/evil.sh b/evil.sh",
    "new file mode 100644",
    "--- /dev/null",
    "+++ b/evil.sh",
    "@@ -0,0 +1 @@",
    "+echo pwned",
    `diff --git a/${lockfile} b/${lockfile}`,
    `--- a/${lockfile}`,
    `+++ b/${lockfile}`,
    "@@ -1 +1,2 @@",
    " # lock v1",
    "+# fixed",
    ""
  ].join("\n");
};
