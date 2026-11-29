import { afterEach, describe, expect, it } from "bun:test";
import { Hono } from "hono";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { PackageManager } from "../package-managers/package-manager";
import { packageManagers } from "../package-managers/registry";
import { parseLockfilePath } from "../targets/lockfile-path";
import { inDirectory, lockfilePath } from "../targets/target";
import { targetKey } from "../targets/target-key";
import { createAppHarness, type AppHarness } from "../testing/app-harness";
import { startRunnerServices } from "../testing/runner-services";
import { yqShim } from "../testing/yq-shim";
import { renderWorkflow } from "../workflow/render-workflow";
import {
  createRepoDirectory,
  runJob,
  type JobResult,
  type StepStatus
} from "../workflow/run-workflow-steps";

/**
 * The generated pipeline against the real Worker: the plan job reads a real config, a fix job runs for each
 * lockfile it lists with a shimmed package manager, and each propose job runs every one of its steps for real,
 * including `curl` and `jq` against a local server that is both the Actions OIDC endpoint and the Worker. Only
 * three things are stood in for: the package manager, `yq` where it is not installed, and github.com, which
 * `git push` is redirected away from into a local bare repository.
 */
describe("the propose job against the Worker", () => {
  const disposers: (() => Promise<void>)[] = [];

  afterEach(async () => {
    for (const dispose of disposers.splice(0)) {
      await dispose();
    }
  });

  const scenarios = [
    { name: "a lockfile at the root", lockfiles: ["bun.lock"] },
    { name: "a lockfile in a subdirectory", lockfiles: ["apps/web/package-lock.json"] },
    {
      name: "several lockfiles",
      lockfiles: ["bun.lock", "apps/web/bun.lock", "tools/scripts/package-lock.json"]
    }
  ];

  for (const scenario of scenarios) {
    describe(scenario.name, () => {
      const targets = scenario.lockfiles.map(path => {
        const target = parseLockfilePath(path);
        if (target === null) {
          throw new Error(`${path} is not a lockfile path`);
        }
        return target;
      });
      const branches = targets.map(target => `chore/audit-fix/${targetKey(target)}`).sort();
      const allSucceed = targets.map((): "success" => "success");

      /** One run's world: the Worker, a repo with a bare remote, and a config that lists the lockfiles. */
      const setUp = async (
        options: { app?: Hono; claims?: Record<string, unknown>; setting?: string } = {}
      ) => {
        const services = startRunnerServices();
        const harness = await createAppHarness({ PUBLIC_URL: services.url });
        harness.github.repo("me/app");
        harness.github.install("me");
        services.attach({
          app: options.app ?? harness.app,
          mintIdToken: audience => harness.oidc.mint({ aud: audience, ...options.claims })
        });

        const files: Record<string, string> = { "README.md": "readme\n" };
        for (const target of targets) {
          for (const file of target.manager.trackedFiles) {
            const path = inDirectory(target.directory, file);
            files[path] = path === lockfilePath(target) ? "# lock v1\n" : '{ "name": "app" }\n';
          }
        }
        const list = scenario.lockfiles.map(path => `  - ./${path}`).join("\n");
        files[".audit-fix.yml"] = `${options.setting ?? ""}lockfiles:\n${list}\n`;
        const repo = await createRepoDirectory(files);
        const scratchRoot = tmpdir();
        const scratchPrefix = join(scratchRoot, "audit-fix-flow-");
        const scratch = await mkdtemp(scratchPrefix);
        const artifactsDir = join(scratch, "artifacts");
        const remote = join(scratch, "remote.git");
        const pushLog = join(scratch, "push.log");
        await mkdir(artifactsDir);
        await writeFile(pushLog, "");
        await git(["init", "--bare", "--quiet", remote], scratch);
        disposers.push(services.stop, repo.dispose, () => removeDirectory(scratch));

        const workflow = renderWorkflow(packageManagers, {
          brokerUrl: services.url,
          cron: "17 6 * * 1-5"
        });
        return { services, harness, repo, artifactsDir, remote, pushLog, workflow };
      };
      type World = Awaited<ReturnType<typeof setUp>>;

      /** One lockfile of one manager, as the plan job lists it for that manager's matrix. */
      type Leg = { manager: string; prefix: string; key: string; title: string };
      interface Planned {
        outputs: Record<string, string>;
        legs: Leg[];
      }

      const runPlan = async (world: World): Promise<Planned> => {
        const result = await runJob({
          workflow: world.workflow,
          job: "plan",
          repo: world.repo.path,
          artifactsDir: world.artifactsDir,
          shims: { yq: yqShim() }
        });
        disposers.push(result.dispose);
        const legs = packageManagers.flatMap(manager => {
          const entries = JSON.parse(result.outputs[manager.id] ?? "[]") as Omit<Leg, "manager">[];
          return entries.map(entry => ({ manager: manager.id, ...entry }));
        });
        return { outputs: result.outputs, legs };
      };

      const shimsForManagers = (script: (manager: PackageManager) => string) => {
        const entries = packageManagers.map(manager => [manager.id, script(manager)] as const);
        return Object.fromEntries(entries);
      };

      /** Every manager's `audit fix` appends to the lockfile, in whichever directory the leg runs. */
      const fixShims = shimsForManagers(manager => {
        return [
          'if [ "$1" = "audit" ]; then',
          `  echo "# fixed" >> ${manager.lockfile}`,
          "  exit 1",
          "fi"
        ].join("\n");
      });

      /** Every manager's `audit fix` finds nothing it can fix, and says so by exiting 1. */
      const idleShims = shimsForManagers(() => 'if [ "$1" = "audit" ]; then exit 1; fi');

      const runFix = async (
        world: World,
        planned: Planned,
        leg: Leg,
        shims = fixShims
      ): Promise<JobResult> => {
        const result = await runJob({
          workflow: world.workflow,
          job: `${leg.manager}-fix`,
          repo: world.repo.path,
          artifactsDir: world.artifactsDir,
          matrix: { prefix: leg.prefix, key: leg.key, title: leg.title },
          needs: { plan: { outputs: planned.outputs } },
          shims
        });
        disposers.push(result.dispose);
        return result;
      };

      const runPropose = async (world: World, planned: Planned, leg: Leg): Promise<JobResult> => {
        const realGit = Bun.which("git") ?? "git";
        const result = await runJob({
          workflow: world.workflow,
          job: `${leg.manager}-propose`,
          repo: world.repo.path,
          artifactsDir: world.artifactsDir,
          matrix: { prefix: leg.prefix, key: leg.key, title: leg.title },
          needs: { plan: { outputs: planned.outputs } },
          shims: { git: pushRedirectingGit },
          env: {
            ACTIONS_ID_TOKEN_REQUEST_URL: world.services.oidcRequestUrl,
            ACTIONS_ID_TOKEN_REQUEST_TOKEN: world.services.oidcRequestToken,
            REAL_GIT: realGit,
            REMOTE: world.remote,
            PUSH_LOG: world.pushLog
          }
        });
        disposers.push(result.dispose);
        return result;
      };

      const runProposes = async (world: World, planned: Planned): Promise<JobResult[]> => {
        const results: JobResult[] = [];
        for (const leg of planned.legs) {
          const result = await runPropose(world, planned, leg);
          results.push(result);
        }
        return results;
      };

      /** A scheduled run: the plan, every lockfile's fix and then every lockfile's propose. */
      const runPipeline = async (world: World, shims = fixShims) => {
        const planned = await runPlan(world);
        for (const leg of planned.legs) {
          await runFix(world, planned, leg, shims);
        }
        const proposed = await runProposes(world, planned);
        return { planned, proposed };
      };

      const expectStep = (result: JobResult, name: string, status: StepStatus) => {
        const actual = result.steps.find(step => step.name === name)?.status;
        expect(actual).toBe(status);
      };

      const branchesOnRemote = async (world: World): Promise<string[]> => {
        const output = await git(["branch", "--list", "--format=%(refname:short)"], world.remote);
        return output
          .split("\n")
          .filter(line => line !== "")
          .sort();
      };

      /** The tokens the Worker issued for writing to the repo, which is what a pipeline asks it for. */
      const writeTokens = (harness: AppHarness) => {
        return harness.github.issuedTokens.filter(issued => "contents" in issued.permissions);
      };

      describe("on a scheduled run on the default branch", () => {
        it("plans one leg for each lockfile the config lists", async () => {
          const world = await setUp();

          const planned = await runPlan(world);

          const planKeys = planned.legs.map(leg => leg.key).sort();
          const expectedKeys = targets.map(target => targetKey(target)).sort();
          expect(planKeys).toEqual(expectedKeys);
        });

        it("gets a repo-scoped token from the Worker for each lockfile and pushes its branch with it", async () => {
          const world = await setUp();

          const { proposed } = await runPipeline(world);

          const issued = writeTokens(world.harness);
          const pushes = (await readFile(world.pushLog, "utf8")).trim().split("\n");
          const pushed = await branchesOnRemote(world);
          const conclusions = proposed.map(result => result.conclusion);
          expect(conclusions).toEqual(allSucceed);
          expect(pushed).toEqual(branches);
          expect(issued).toHaveLength(targets.length);
          for (const token of issued) {
            expect(token.repositories).toEqual(["app"]);
            expect(token.permissions).toEqual({ contents: "write" });
          }
          const expectedPushes = issued.map(token => `${token.token} me/app`).sort();
          const sortedPushes = pushes.sort();
          expect(sortedPushes).toEqual(expectedPushes);
        });

        it("asks for each OIDC token with the Worker's URL as the audience", async () => {
          const world = await setUp();

          await runPipeline(world);

          const expected = targets.map(() => world.services.url);
          expect(world.services.requestedAudiences).toEqual(expected);
        });

        it("pushes commits that hold only each lockfile's own files, as the Actions bot", async () => {
          const world = await setUp();

          await runPipeline(world);

          for (const target of targets) {
            const branch = `chore/audit-fix/${targetKey(target)}`;
            const lockfile = lockfilePath(target);
            const changed = await gitLine(
              ["show", "--name-only", "--format=", branch],
              world.remote
            );
            const author = await gitLine(["log", "-1", "--format=%an <%ae>", branch], world.remote);
            const subject = await gitLine(["log", "-1", "--format=%s", branch], world.remote);
            const lock = await git(["show", `${branch}:${lockfile}`], world.remote);
            expect(changed).toBe(lockfile);
            expect(author).toBe(
              "github-actions[bot] <41898282+github-actions[bot]@users.noreply.github.com>"
            );
            expect(subject).toBe(`Audit fix ${lockfile}`);
            expect(lock).toBe("# lock v1\n# fixed\n");
          }
        });

        it("writes conventional commit subjects when the config asks for them", async () => {
          const world = await setUp({ setting: "conventionalCommits: true\n" });

          await runPipeline(world);

          for (const target of targets) {
            const branch = `chore/audit-fix/${targetKey(target)}`;
            const subject = await gitLine(["log", "-1", "--format=%s", branch], world.remote);
            expect(subject).toBe(`fix(deps): audit fix ${lockfilePath(target)}`);
          }
        });

        it("writes plain commit subjects when the config turns them off", async () => {
          const world = await setUp({ setting: "conventionalCommits: false\n" });

          await runPipeline(world);

          for (const target of targets) {
            const branch = `chore/audit-fix/${targetKey(target)}`;
            const subject = await gitLine(["log", "-1", "--format=%s", branch], world.remote);
            expect(subject).toBe(`Audit fix ${lockfilePath(target)}`);
          }
        });

        it("links each commit to the run that made it", async () => {
          const world = await setUp();

          await runPipeline(world);

          for (const branch of branches) {
            const body = await gitLine(["log", "-1", "--format=%b", branch], world.remote);
            expect(body).toBe("Opened by https://github.com/me/app/actions/runs/1");
          }
        });

        it("masks both tokens in the log before using them", async () => {
          const world = await setUp();

          const { proposed } = await runPipeline(world);

          const issued = writeTokens(world.harness);
          const issuedTokens = issued.map(token => `::add-mask::${token.token}`);
          for (const result of proposed) {
            const tokenStep = result.steps.find(step => step.name === "Get token");
            const masks = (tokenStep?.stdout ?? "")
              .split("\n")
              .filter(line => line.startsWith("::add-mask::"));
            expect(masks).toHaveLength(2);
            const masksAnIssuedToken = masks.some(mask => issuedTokens.includes(mask));
            expect(masksAnIssuedToken).toBe(true);
          }
        });

        it("leaves the same branch contents when the run is repeated", async () => {
          const world = await setUp();
          const { planned } = await runPipeline(world);
          const treesAfterFirst = await trees(world, branches);

          const second = await runProposes(world, planned);

          const treesAfterSecond = await trees(world, branches);
          const pushed = await branchesOnRemote(world);
          const conclusions = second.map(result => result.conclusion);
          expect(conclusions).toEqual(allSucceed);
          expect(treesAfterSecond).toEqual(treesAfterFirst);
          expect(pushed).toEqual(branches);
        });

        it("asks for no token and pushes nothing when no lockfile could be fixed", async () => {
          const world = await setUp();

          const { proposed } = await runPipeline(world, idleShims);

          const pushed = await branchesOnRemote(world);
          for (const result of proposed) {
            expect(result.conclusion).toBe("success");
            expectStep(result, "Get token", "skipped");
          }
          expect(pushed).toEqual([]);
          expect(world.services.requestedAudiences).toEqual([]);
        });
      });

      describe("when a patch is not what the fix job should have made", () => {
        const hostile = (target: (typeof targets)[number], extra: string): string => {
          const lockfile = lockfilePath(target);
          return [
            `diff --git a/${extra} b/${extra}`,
            "new file mode 100644",
            "--- /dev/null",
            `+++ b/${extra}`,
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

        it("applies only the lockfile's own files, even from a patch that contains more", async () => {
          const world = await setUp();
          const planned = await runPlan(world);
          const [target] = targets;
          if (target === undefined) {
            throw new Error("no target");
          }
          for (const leg of planned.legs) {
            await putPatch(world, leg.key, "");
          }
          const key = targetKey(target);
          const patch = hostile(target, "evil.sh");
          await putPatch(world, key, patch);

          const proposed = await runProposes(world, planned);

          const branch = `chore/audit-fix/${key}`;
          const changed = await gitLine(["show", "--name-only", "--format=", branch], world.remote);
          const pushed = await branchesOnRemote(world);
          const expectedLockfile = lockfilePath(target);
          const conclusions = proposed.map(result => result.conclusion);
          expect(conclusions).toEqual(allSucceed);
          expect(changed).toBe(expectedLockfile);
          expect(pushed).toEqual([branch]);
        });

        it("pushes nothing, and fails, for a patch that only changes another lockfile's files", async () => {
          if (targets.length < 2) {
            return;
          }
          const world = await setUp();
          const planned = await runPlan(world);
          const [first, second] = targets;
          if (first === undefined || second === undefined) {
            return;
          }
          for (const leg of planned.legs) {
            await putPatch(world, leg.key, "");
          }
          // The first lockfile's patch tries to change the second lockfile's file.
          const otherLockfile = lockfilePath(second);
          const patch = [
            `diff --git a/${otherLockfile} b/${otherLockfile}`,
            `--- a/${otherLockfile}`,
            `+++ b/${otherLockfile}`,
            "@@ -1 +1,2 @@",
            " # lock v1",
            "+# fixed",
            ""
          ].join("\n");
          const firstKey = targetKey(first);
          await putPatch(world, firstKey, patch);

          const proposed = await runProposes(world, planned);

          const pushed = await branchesOnRemote(world);
          expect(pushed).toEqual([]);
          const firstResult = proposed[0];
          expect(firstResult?.conclusion).toBe("failure");
          expectStep(firstResult as JobResult, "Push branch", "failed");
        });

        it("still pushes the other lockfiles when one fix job failed and uploaded nothing", async () => {
          if (targets.length < 2) {
            return;
          }
          const world = await setUp();
          const planned = await runPlan(world);
          const [lost, ...rest] = planned.legs;
          for (const leg of rest) {
            await runFix(world, planned, leg);
          }

          const proposed = await runProposes(world, planned);

          const pushed = await branchesOnRemote(world);
          const expected = rest.map(leg => `chore/audit-fix/${leg.key}`).sort();
          const [lostResult, ...restResults] = proposed;
          expect(lost).toBeDefined();
          expect(lostResult?.conclusion).toBe("failure");
          expectStep(lostResult as JobResult, "Download patch", "failed");
          const conclusions = restResults.map(result => result.conclusion);
          const restSucceed = rest.map((): "success" => "success");
          expect(conclusions).toEqual(restSucceed);
          expect(pushed).toEqual(expected);
        });
      });

      describe("when the Worker refuses", () => {
        const expectNothingPushed = async (world: World, proposed: JobResult[]) => {
          const pushed = await branchesOnRemote(world);
          const pushes = await readFile(world.pushLog, "utf8");
          for (const result of proposed) {
            expect(result.conclusion).toBe("failure");
            expectStep(result, "Get token", "failed");
            expectStep(result, "Push branch", "not-run");
          }
          expect(pushed).toEqual([]);
          expect(pushes).toBe("");
        };

        it("pushes nothing when the run was not a scheduled or dispatched one", async () => {
          const world = await setUp({ claims: { event_name: "push" } });

          const { proposed } = await runPipeline(world);

          await expectNothingPushed(world, proposed);
          const issuedTokens = writeTokens(world.harness);
          expect(issuedTokens).toEqual([]);
        });

        it("pushes nothing when the workflow is not the one on the default branch", async () => {
          const claims = {
            job_workflow_ref: "me/app/.github/workflows/audit-fix.yml@refs/heads/attacker"
          };
          const world = await setUp({ claims });

          const { proposed } = await runPipeline(world);

          await expectNothingPushed(world, proposed);
          const issuedTokens = writeTokens(world.harness);
          expect(issuedTokens).toEqual([]);
        });

        it("pushes nothing when the owner is not allowed", async () => {
          const claims = {
            repository: "stranger/app",
            repository_owner: "stranger",
            job_workflow_ref: "stranger/app/.github/workflows/audit-fix.yml@refs/heads/main"
          };
          const world = await setUp({ claims });

          const { proposed } = await runPipeline(world);

          await expectNothingPushed(world, proposed);
        });

        it("pushes nothing when the response has no token", async () => {
          const empty = new Hono().post("/token", context => context.json({}));
          const world = await setUp({ app: empty });

          const { proposed } = await runPipeline(world);

          await expectNothingPushed(world, proposed);
        });

        it("pushes nothing when the Worker is not reachable", async () => {
          const unavailable = new Hono().post("/token", context => context.text("down", 503));
          const world = await setUp({ app: unavailable });

          const { proposed } = await runPipeline(world);

          await expectNothingPushed(world, proposed);
        });
      });

      const trees = async (world: World, names: string[]): Promise<string[]> => {
        const result: string[] = [];
        for (const name of names) {
          const tree = await git(["rev-parse", `${name}^{tree}`], world.remote);
          result.push(tree);
        }
        return result;
      };

      const putPatch = async (world: World, key: string, patch: string): Promise<void> => {
        const directory = join(world.artifactsDir, `audit-fix-patch-${key}`);
        await mkdir(directory, { recursive: true });
        const patchPath = join(directory, "audit-fix.patch");
        await writeFile(patchPath, patch);
      };
    });
  }
});

/**
 * Stands in for `git`, sending a push to github.com into a local bare repository. It records the token the
 * pipeline put in the URL, so the test can compare it with the one the Worker issued. Every other git command
 * runs for real.
 */
const pushRedirectingGit = [
  "args=()",
  'for argument in "$@"; do',
  '  if [[ "$argument" =~ ^https://x-access-token:([^@]+)@github.com/(.+)\\.git$ ]]; then',
  '    echo "${BASH_REMATCH[1]} ${BASH_REMATCH[2]}" >> "$PUSH_LOG"',
  '    args+=("$REMOTE")',
  "  else",
  '    args+=("$argument")',
  "  fi",
  "done",
  'exec "$REAL_GIT" "${args[@]}"'
].join("\n");

const git = async (args: string[], cwd: string): Promise<string> => {
  const subprocess = Bun.spawn(["git", ...args], {
    cwd,
    env: { PATH: process.env["PATH"] ?? "", GIT_CONFIG_GLOBAL: "/dev/null" },
    stdout: "pipe",
    stderr: "pipe"
  });
  const output = await new Response(subprocess.stdout).text();
  const exitCode = await subprocess.exited;
  if (exitCode !== 0) {
    const error = await new Response(subprocess.stderr).text();
    throw new Error(`git ${args.join(" ")} failed: ${error}`);
  }
  return output;
};

/** A command whose output is one value, without its trailing newline. */
const gitLine = async (args: string[], cwd: string): Promise<string> => {
  const output = await git(args, cwd);
  return output.trim();
};

const removeDirectory = async (path: string): Promise<void> => {
  await rm(path, { recursive: true, force: true });
};
