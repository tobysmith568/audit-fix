import { afterEach, describe, expect, it } from "bun:test";
import { Hono } from "hono";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { packageManagers } from "../package-managers/registry";
import { createAppHarness, type AppHarness } from "../testing/app-harness";
import { startRunnerServices } from "../testing/runner-services";
import { renderWorkflow } from "../workflow/render-workflow";
import { createRepoDirectory, runJob, type JobResult } from "../workflow/run-workflow-steps";

/**
 * The generated pipeline against the real Worker: the fix job runs with a shimmed package manager, and the
 * propose job runs every one of its steps for real, including `curl` and `jq` against a local server that is
 * both the Actions OIDC endpoint and the Worker. Only two things are stood in for: the package manager, and
 * github.com, which `git push` is redirected away from into a local bare repository.
 */
describe("the propose job against the Worker", () => {
  const disposers: (() => Promise<void>)[] = [];

  afterEach(async () => {
    for (const dispose of disposers.splice(0)) {
      await dispose();
    }
  });

  for (const manager of packageManagers) {
    describe(manager.id, () => {
      const branch = `chore/audit-fix/${manager.id}`;
      const lockfile = manager.lockfile;

      /** One run's world: the Worker, a repo with a bare remote, and the fix job's patch ready as an artifact. */
      const setUp = async (options: { app?: Hono; claims?: Record<string, unknown> } = {}) => {
        const services = startRunnerServices();
        const harness = await createAppHarness({ PUBLIC_URL: services.url });
        harness.github.repo("me/app");
        harness.github.install("me");
        services.attach({
          app: options.app ?? harness.app,
          mintIdToken: audience => harness.oidc.mint({ aud: audience, ...options.claims })
        });

        const repo = await createRepoDirectory({
          "package.json": '{ "name": "app" }\n',
          [lockfile]: "# lock v1\n",
          "README.md": "readme\n"
        });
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

        const workflow = renderWorkflow([manager], {
          brokerUrl: services.url,
          cron: "17 6 * * 1-5"
        });
        return { services, harness, repo, artifactsDir, remote, pushLog, workflow };
      };
      type World = Awaited<ReturnType<typeof setUp>>;

      const runFix = async (world: World): Promise<JobResult> => {
        const fixShim = [
          'if [ "$1" = "audit" ]; then',
          '  echo "# fixed" >> $LOCKFILE',
          "  exit 1",
          "fi"
        ];
        const result = await runJob({
          workflow: world.workflow,
          job: `${manager.id}-fix`,
          repo: world.repo.path,
          artifactsDir: world.artifactsDir,
          shims: { [manager.id]: fixShim.join("\n") },
          env: { LOCKFILE: lockfile }
        });
        disposers.push(result.dispose);
        return result;
      };

      const runPropose = async (world: World, fix: JobResult): Promise<JobResult> => {
        const realGit = Bun.which("git") ?? "git";
        const result = await runJob({
          workflow: world.workflow,
          job: `${manager.id}-propose`,
          repo: world.repo.path,
          artifactsDir: world.artifactsDir,
          needs: { [`${manager.id}-fix`]: { outputs: fix.outputs } },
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

      const statusOf = (result: JobResult, name: string) => {
        return result.steps.find(step => step.name === name)?.status;
      };

      const branchesOnRemote = async (world: World): Promise<string[]> => {
        const output = await git(["branch", "--list", "--format=%(refname:short)"], world.remote);
        return output.split("\n").filter(line => line !== "");
      };

      const lastWriteToken = (harness: AppHarness) => {
        return harness.github.issuedTokens
          .filter(issued => "contents" in issued.permissions)
          .at(-1);
      };

      describe("on a scheduled run on the default branch", () => {
        it("gets a repo-scoped token from the Worker and pushes the audit-fix branch with it", async () => {
          const world = await setUp();
          const fix = await runFix(world);

          const result = await runPropose(world, fix);

          const issued = lastWriteToken(world.harness);
          const pushes = (await readFile(world.pushLog, "utf8")).trim().split("\n");
          const branches = await branchesOnRemote(world);
          expect(result.conclusion).toBe("success");
          expect(branches).toEqual([branch]);
          expect(issued?.repositories).toEqual(["app"]);
          expect(issued?.permissions).toEqual({ contents: "write" });
          expect(pushes).toEqual([`${issued?.token} me/app`]);
        });

        it("asks for the OIDC token with the Worker's URL as the audience", async () => {
          const world = await setUp();
          const fix = await runFix(world);

          await runPropose(world, fix);

          expect(world.services.requestedAudiences).toEqual([world.services.url]);
        });

        it("pushes a commit holding only the manager's files, as the Actions bot", async () => {
          const world = await setUp();
          const fix = await runFix(world);

          await runPropose(world, fix);

          const changed = await gitLine(["show", "--name-only", "--format=", branch], world.remote);
          const author = await gitLine(["log", "-1", "--format=%an <%ae>", branch], world.remote);
          const subject = await gitLine(["log", "-1", "--format=%s", branch], world.remote);
          const lock = await git(["show", `${branch}:${lockfile}`], world.remote);
          expect(changed).toBe(lockfile);
          expect(author).toBe(
            "github-actions[bot] <41898282+github-actions[bot]@users.noreply.github.com>"
          );
          expect(subject).toBe(`fix(deps): ${manager.id} audit fix`);
          expect(lock).toBe("# lock v1\n# fixed\n");
        });

        it("links the commit to the run that made it", async () => {
          const world = await setUp();
          const fix = await runFix(world);

          await runPropose(world, fix);

          const body = await gitLine(["log", "-1", "--format=%b", branch], world.remote);
          expect(body).toBe("Opened by https://github.com/me/app/actions/runs/1");
        });

        it("masks both tokens in the log before using them", async () => {
          const world = await setUp();
          const fix = await runFix(world);

          const result = await runPropose(world, fix);

          const issued = lastWriteToken(world.harness);
          const tokenStep = result.steps.find(step => step.name === "Get token");
          const masks = (tokenStep?.stdout ?? "")
            .split("\n")
            .filter(line => line.startsWith("::add-mask::"));
          expect(masks).toHaveLength(2);
          expect(masks).toContain(`::add-mask::${issued?.token}`);
        });

        it("leaves the same branch contents when the run is repeated", async () => {
          const world = await setUp();
          const fix = await runFix(world);
          await runPropose(world, fix);
          const treeAfterFirst = await git(["rev-parse", `${branch}^{tree}`], world.remote);

          const second = await runPropose(world, fix);

          const treeAfterSecond = await git(["rev-parse", `${branch}^{tree}`], world.remote);
          const branches = await branchesOnRemote(world);
          expect(second.conclusion).toBe("success");
          expect(treeAfterSecond).toBe(treeAfterFirst);
          expect(branches).toEqual([branch]);
        });
      });

      describe("when the Worker refuses", () => {
        const expectNothingPushed = async (world: World, result: JobResult) => {
          const branches = await branchesOnRemote(world);
          const pushes = await readFile(world.pushLog, "utf8");
          expect(result.conclusion).toBe("failure");
          const tokenStatus = statusOf(result, "Get token");
          const pushStatus = statusOf(result, "Push branch");
          expect(tokenStatus).toBe("failed");
          expect(pushStatus).toBe("not-run");
          expect(branches).toEqual([]);
          expect(pushes).toBe("");
        };

        it("pushes nothing when the run was not a scheduled or dispatched one", async () => {
          const world = await setUp({ claims: { event_name: "push" } });
          const fix = await runFix(world);

          const result = await runPropose(world, fix);

          await expectNothingPushed(world, result);
          const written = lastWriteToken(world.harness);
          expect(written).toBeUndefined();
        });

        it("pushes nothing when the workflow is not the one on the default branch", async () => {
          const claims = {
            job_workflow_ref: "me/app/.github/workflows/audit-fix.yml@refs/heads/attacker"
          };
          const world = await setUp({ claims });
          const fix = await runFix(world);

          const result = await runPropose(world, fix);

          await expectNothingPushed(world, result);
          const written = lastWriteToken(world.harness);
          expect(written).toBeUndefined();
        });

        it("pushes nothing when the owner is not allowed", async () => {
          const claims = {
            repository: "stranger/app",
            repository_owner: "stranger",
            job_workflow_ref: "stranger/app/.github/workflows/audit-fix.yml@refs/heads/main"
          };
          const world = await setUp({ claims });
          const fix = await runFix(world);

          const result = await runPropose(world, fix);

          await expectNothingPushed(world, result);
        });

        it("pushes nothing when the response has no token", async () => {
          const empty = new Hono().post("/token", context => context.json({}));
          const world = await setUp({ app: empty });
          const fix = await runFix(world);

          const result = await runPropose(world, fix);

          await expectNothingPushed(world, result);
        });

        it("pushes nothing when the Worker is not reachable", async () => {
          const unavailable = new Hono().post("/token", context => context.text("down", 503));
          const world = await setUp({ app: unavailable });
          const fix = await runFix(world);

          const result = await runPropose(world, fix);

          await expectNothingPushed(world, result);
        });
      });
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
