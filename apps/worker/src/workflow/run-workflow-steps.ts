import {
  access,
  chmod,
  cp,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rm,
  writeFile
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { parse } from "yaml";

/*
 * Test helper: executes one job of a generated workflow on this machine, so the glue between its steps
 * (change detection, the patch, the artifact hand-off, applying the patch) is tested for real.
 *
 * Each `run:` step runs under `bash -eo pipefail`, as it would on a runner. Tools such as bun or npm are replaced
 * by shims placed ahead of the real ones on PATH. Third-party actions are not executed: checkout and the artifact
 * actions are simulated, and the rest are skipped. The workflow is deliberately linear, so only the few expression
 * forms it uses are understood; anything else throws, which tells whoever changed the generator to teach it here.
 */

export interface RunJobOptions {
  /** The generated workflow, as text. */
  workflow: string;
  job: string;
  /** A directory with the repo's files. Each checkout step copies it into a fresh workspace and makes it a git repo. */
  repo: string;
  /** Where uploaded artifacts are kept. Share one between the jobs of a test, as a workflow run does. */
  artifactsDir: string;
  /** Fake commands placed ahead of the real ones on PATH: the command name, and the body of a bash script. */
  shims?: Record<string, string>;
  /** Extra environment variables for every step. */
  env?: Record<string, string>;
  /** Outputs and result of the jobs this one depends on. A result not given is "success". */
  needs?: Record<string, NeededJob>;
  /** This leg's values, for a job that runs once for each entry of a matrix. */
  matrix?: Record<string, string>;
  /** Values for the `github` context (and the matching GITHUB_* variables). */
  github?: Record<string, string>;
  /** Stop before the first step with this name, leaving it and the steps after it not run. */
  stopBefore?: string;
}

export interface NeededJob {
  outputs: Record<string, string>;
  result?: string;
}

export type StepStatus = "success" | "failed" | "ignored-failure" | "skipped" | "not-run";

export interface StepResult {
  name: string;
  status: StepStatus;
  /** Why a step was skipped. */
  detail?: string;
  stdout: string;
  stderr: string;
}

export interface JobResult {
  conclusion: "success" | "failure" | "skipped";
  steps: StepResult[];
  outputs: Record<string, string>;
  /** The job's checked-out workspace. Empty if the job was skipped. */
  workspace: string;
  /** Removes everything the run created. */
  dispose(): Promise<void>;
}

interface WorkflowStep {
  name?: string;
  id?: string;
  if?: string;
  uses?: string;
  with?: Record<string, unknown>;
  run?: string;
  env?: Record<string, unknown>;
  "working-directory"?: string;
  "continue-on-error"?: boolean;
}

interface WorkflowJob {
  if?: string;
  outputs?: Record<string, string>;
  steps: WorkflowStep[];
}

interface Context {
  github: Record<string, string>;
  needs: Record<string, NeededJob>;
  matrix: Record<string, string>;
  steps: Record<string, { outputs: Record<string, string> }>;
}

export const runJob = async (options: RunJobOptions): Promise<JobResult> => {
  const document = parse(options.workflow) as { jobs: Record<string, WorkflowJob> };
  const job = document.jobs[options.job];
  if (!job) {
    throw new Error(`The workflow has no job "${options.job}"`);
  }

  const context: Context = {
    github: {
      repository: "me/app",
      server_url: "https://github.com",
      run_id: "1",
      ...options.github
    },
    needs: options.needs ?? {},
    matrix: options.matrix ?? {},
    steps: {}
  };

  const temporaryRoot = tmpdir();
  const rootPrefix = join(temporaryRoot, "audit-fix-job-");
  const root = await mkdtemp(rootPrefix);
  const dispose = async (): Promise<void> => {
    await rm(root, { recursive: true, force: true });
  };

  if (job.if !== undefined && !evaluateCondition(job.if, context)) {
    return { conclusion: "skipped", steps: [], outputs: {}, workspace: "", dispose };
  }

  const workspace = join(root, "workspace");
  await mkdir(workspace);
  const shimDirectory = join(root, "shims");
  await writeShims(shimDirectory, options.shims ?? {});
  const outputFile = join(root, "github-output");

  const environment = (): Record<string, string> => ({
    PATH: `${shimDirectory}:${process.env["PATH"] ?? ""}`,
    HOME: process.env["HOME"] ?? root,
    GIT_CONFIG_GLOBAL: "/dev/null",
    GIT_CONFIG_NOSYSTEM: "1",
    GITHUB_OUTPUT: outputFile,
    GITHUB_REPOSITORY: context.github["repository"] ?? "",
    GITHUB_SERVER_URL: context.github["server_url"] ?? "",
    GITHUB_RUN_ID: context.github["run_id"] ?? "",
    ...options.env
  });

  const results: StepResult[] = [];
  let failed = false;
  let scriptCount = 0;

  for (const step of job.steps) {
    const name = step.name ?? step.uses ?? "run";

    if (failed || options.stopBefore === name || results.some(r => r.status === "not-run")) {
      results.push({ name, status: "not-run", stdout: "", stderr: "" });
      continue;
    }
    if (step.if !== undefined && !evaluateCondition(step.if, context)) {
      results.push({ name, status: "skipped", detail: "condition false", stdout: "", stderr: "" });
      continue;
    }

    if (step.uses !== undefined) {
      const result = await simulateAction(step, name, options, workspace, context);
      results.push(result);
      failed = result.status === "failed";
      continue;
    }

    scriptCount += 1;
    const script = interpolate(step.run ?? "", context);
    const scriptPath = join(root, `step-${scriptCount}.sh`);
    await writeFile(scriptPath, `${script}\n`);
    await writeFile(outputFile, "");

    const stepEnvironment = { ...environment() };
    for (const [key, value] of Object.entries(step.env ?? {})) {
      const template = String(value);
      stepEnvironment[key] = interpolate(template, context);
    }
    const directory = interpolate(step["working-directory"] ?? ".", context);
    const stepWorkspace = join(workspace, directory);
    const execution = await execute(
      ["bash", "--noprofile", "--norc", "-eo", "pipefail", scriptPath],
      stepWorkspace,
      stepEnvironment
    );

    if (step.id !== undefined) {
      const written = await readFile(outputFile, "utf8");
      context.steps[step.id] = { outputs: parseOutputs(written) };
    }

    let status: StepStatus = "success";
    if (execution.exitCode !== 0) {
      status = step["continue-on-error"] === true ? "ignored-failure" : "failed";
    }
    failed = status === "failed";
    results.push({ name, status, stdout: execution.stdout, stderr: execution.stderr });
  }

  const outputs: Record<string, string> = {};
  for (const [key, template] of Object.entries(job.outputs ?? {})) {
    outputs[key] = interpolate(template, context);
  }

  return {
    conclusion: failed ? "failure" : "success",
    steps: results,
    outputs,
    workspace,
    dispose
  };
};

/** A temporary directory populated with files, for use as the `repo` of a run. */
export const createRepoDirectory = async (
  files: Record<string, string>
): Promise<{ path: string; dispose(): Promise<void> }> => {
  const temporaryRoot = tmpdir();
  const pathPrefix = join(temporaryRoot, "audit-fix-repo-");
  const path = await mkdtemp(pathPrefix);
  for (const [file, content] of Object.entries(files)) {
    const target = join(path, file);
    const parent = dirname(target);
    await mkdir(parent, { recursive: true });
    await writeFile(target, content);
  }
  return {
    path,
    dispose: async () => {
      await rm(path, { recursive: true, force: true });
    }
  };
};

const writeShims = async (directory: string, shims: Record<string, string>): Promise<void> => {
  await mkdir(directory);
  for (const [command, body] of Object.entries(shims)) {
    const path = join(directory, command);
    await writeFile(path, `#!/usr/bin/env bash\n${body}\n`);
    await chmod(path, 0o755);
  }
};

const simulateAction = async (
  step: WorkflowStep,
  name: string,
  options: RunJobOptions,
  workspace: string,
  context: Context
): Promise<StepResult> => {
  const action = (step.uses ?? "").replace(/@.*$/, "");
  const inputs: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(step.with ?? {})) {
    inputs[key] = typeof value === "string" ? interpolate(value, context) : value;
  }

  if (action === "actions/checkout") {
    await cp(options.repo, workspace, { recursive: true });
    const git = ["git", "-c", "commit.gpgsign=false", "-c", "user.name=t", "-c", "user.email=t@t"];
    const environment = { PATH: process.env["PATH"] ?? "", GIT_CONFIG_GLOBAL: "/dev/null" };
    await execute(["git", "init", "-q", "-b", "main"], workspace, environment);
    await execute(["git", "add", "-A"], workspace, environment);
    await execute([...git, "commit", "-q", "-m", "init"], workspace, environment);
    return { name, status: "success", stdout: "", stderr: "" };
  }

  if (action === "actions/upload-artifact") {
    const artifactName = String(inputs["name"]);
    const artifactPath = String(inputs["path"]);
    const source = join(workspace, artifactPath);
    const destination = join(options.artifactsDir, artifactName);
    const exists = await pathExists(source);
    if (!exists) {
      const ignore = inputs["if-no-files-found"] === "ignore";
      return {
        name,
        status: ignore ? "success" : "failed",
        stdout: "",
        stderr: `No files found at ${artifactPath}`
      };
    }
    await mkdir(destination, { recursive: true });
    const fileName = basename(source);
    const target = join(destination, fileName);
    await cp(source, target);
    return { name, status: "success", stdout: "", stderr: "" };
  }

  if (action === "actions/download-artifact") {
    const artifactName = String(inputs["name"]);
    const source = join(options.artifactsDir, artifactName);
    const exists = await pathExists(source);
    if (!exists) {
      return { name, status: "failed", stdout: "", stderr: `Artifact not found: ${artifactName}` };
    }
    const files = await readdir(source);
    for (const file of files) {
      const from = join(source, file);
      const to = join(workspace, file);
      await cp(from, to);
    }
    return { name, status: "success", stdout: "", stderr: "" };
  }

  return { name, status: "skipped", detail: "action not simulated", stdout: "", stderr: "" };
};

const execute = async (
  command: string[],
  cwd: string,
  env: Record<string, string>
): Promise<{ exitCode: number; stdout: string; stderr: string }> => {
  const subprocess = Bun.spawn(command, { cwd, env, stdout: "pipe", stderr: "pipe" });
  const stdout = await new Response(subprocess.stdout).text();
  const stderr = await new Response(subprocess.stderr).text();
  const exitCode = await subprocess.exited;
  return { exitCode, stdout, stderr };
};

const pathExists = async (path: string): Promise<boolean> => {
  try {
    await access(path);
    return true;
  } catch {
    return false;
  }
};

/** Parses what a step wrote to $GITHUB_OUTPUT: `name=value` lines. */
const parseOutputs = (text: string): Record<string, string> => {
  const outputs: Record<string, string> = {};
  for (const line of text.split("\n")) {
    const separator = line.indexOf("=");
    if (separator > 0) {
      outputs[line.slice(0, separator)] = line.slice(separator + 1);
    }
  }
  return outputs;
};

/** Replaces `${{ expression }}` the way GitHub does before a step runs. */
const interpolate = (text: string, context: Context): string => {
  return text.replace(/\$\{\{\s*([^}]+?)\s*\}\}/g, (_match, expression: string) =>
    evaluateValue(expression, context)
  );
};

/** A reference, or `reference || 'literal'`, which is the reference unless it is empty. */
const evaluateValue = (expression: string, context: Context): string => {
  const alternatives = expression.split("||").map(part => part.trim());
  for (const alternative of alternatives) {
    const literal = /^'([^']*)'$/.exec(alternative);
    const value = literal ? (literal[1] ?? "") : lookup(alternative, context);
    if (value !== "") {
      return value;
    }
  }
  return "";
};

/**
 * Understands what the generator uses: comparisons of a reference with a literal (`==` and `!=`), `always()` and
 * `!cancelled()` (nothing is ever cancelled here), joined by `&&`, optionally wrapped in `${{ }}`.
 */
const evaluateCondition = (expression: string, context: Context): boolean => {
  const wrapped = /^\s*\$\{\{([\s\S]*)\}\}\s*$/.exec(expression);
  const text = wrapped?.[1] ?? expression;
  const terms = text.split("&&").map(term => term.trim());
  return terms.every(term => evaluateTerm(term, context));
};

const evaluateTerm = (term: string, context: Context): boolean => {
  if (term === "always()" || term === "!cancelled()") {
    return true;
  }
  const match = /^([\w.-]+)\s*(==|!=)\s*'([^']*)'$/.exec(term);
  if (!match) {
    throw new Error(`The test harness cannot evaluate the condition: ${term}`);
  }
  const [, reference = "", operator, literal = ""] = match;
  const actual = lookup(reference, context);
  return operator === "==" ? actual === literal : actual !== literal;
};

/**
 * Resolves `steps.<id>.outputs.<name>`, `needs.<job>.outputs.<name>`, `needs.<job>.result`, `matrix.<name>` and
 * `github.<name>`. A missing output is empty.
 */
const lookup = (reference: string, context: Context): string => {
  const parts = reference.split(".");
  const [root, owner, kind, name] = parts;
  if (root === "github" && parts.length === 2) {
    return context.github[owner ?? ""] ?? "";
  }
  if (root === "matrix" && parts.length === 2) {
    return context.matrix[owner ?? ""] ?? "";
  }
  if (root === "needs" && kind === "result" && parts.length === 3) {
    return context.needs[owner ?? ""]?.result ?? "success";
  }
  if ((root === "steps" || root === "needs") && kind === "outputs" && parts.length === 4) {
    const source = root === "steps" ? context.steps : context.needs;
    return source[owner ?? ""]?.outputs[name ?? ""] ?? "";
  }
  throw new Error(`The test harness cannot resolve the reference: ${reference}`);
};
