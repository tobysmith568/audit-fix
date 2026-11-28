import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

/*
 * Test support: boots the real Worker in workerd through `wrangler dev`, using the Worker app's own wrangler.jsonc
 * (so its queue binding, cron trigger and entry point are what is under test). Only the bindings are replaced,
 * so the Worker talks to fakes on localhost instead of GitHub.
 *
 * This is the one place a test leaves Bun's runtime and runs the code the way Cloudflare will.
 */

export interface WorkerDev {
  /** Origin of the running Worker. It is also the Worker's PUBLIC_URL. */
  readonly url: string;
  /** Everything wrangler and the Worker have printed so far, for explaining a failure. */
  output(): string;
  stop(): Promise<void>;
}

export interface WorkerDevOptions {
  /** The Worker's bindings. PUBLIC_URL is supplied here, because it must be the address the Worker is served at. */
  vars: Record<string, string>;
  /** How long to wait for the Worker to answer. Defaults to 90 seconds: the first start compiles the bundle. */
  startupMilliseconds?: number;
}

const appRoot = resolve(import.meta.dir, "..", "..");
const wranglerBin = join(appRoot, "node_modules", ".bin", "wrangler");

export const startWorkerDev = async (options: WorkerDevOptions): Promise<WorkerDev> => {
  const port = await freePort();
  const url = `http://localhost:${port}`;
  const vars = { ...options.vars, PUBLIC_URL: url };

  const temporaryRoot = tmpdir();
  const prefix = join(temporaryRoot, "audit-fix-wrangler-");
  const directory = await mkdtemp(prefix);
  const envFile = join(directory, "worker.env");
  const stateDirectory = join(directory, "state");
  const logDirectory = join(directory, "logs");
  const envText = dotenv(vars);
  await writeFile(envFile, envText);

  const child = Bun.spawn(
    [
      wranglerBin,
      "dev",
      "--port",
      String(port),
      "--env-file",
      envFile,
      "--persist-to",
      stateDirectory,
      "--test-scheduled",
      "--show-interactive-dev-session=false"
    ],
    {
      cwd: appRoot,
      stdout: "pipe",
      stderr: "pipe",
      env: {
        ...process.env,
        WRANGLER_SEND_METRICS: "false",
        WRANGLER_LOG_PATH: logDirectory,
        NO_COLOR: "1"
      }
    }
  );

  const printed: string[] = [];
  const collectStdout = collect(child.stdout, printed);
  const collectStderr = collect(child.stderr, printed);

  const stop = async () => {
    child.kill("SIGTERM");
    const exited = child.exited;
    const forced = killAfter(child, 10_000);
    await Promise.race([exited, forced.promise]);
    forced.cancel();
    await Promise.all([collectStdout, collectStderr]);
    await rm(directory, { recursive: true, force: true });
  };
  const output = () => printed.join("");

  try {
    await untilServing(url, child, options.startupMilliseconds ?? 90_000, output);
  } catch (error) {
    await stop();
    throw error;
  }

  return { url, output, stop };
};

/**
 * Polls until `check` returns a value that is not undefined, or the time runs out. Smoke tests wait on a real
 * process and a real queue, so unlike every other test they cannot be driven by a fake clock.
 */
export const eventually = async <T>(
  description: string,
  check: () => T | undefined | Promise<T | undefined>,
  options: { milliseconds?: number; explain?: () => string } = {}
): Promise<T> => {
  const deadline = Date.now() + (options.milliseconds ?? 20_000);
  for (;;) {
    const found = await check();
    if (found !== undefined) {
      return found;
    }
    if (Date.now() >= deadline) {
      const detail = options.explain ? `\n\n${options.explain()}` : "";
      throw new Error(`Timed out waiting for ${description}.${detail}`);
    }
    await Bun.sleep(100);
  }
};

const untilServing = async (
  url: string,
  child: Bun.Subprocess,
  milliseconds: number,
  output: () => string
): Promise<void> => {
  const deadline = Date.now() + milliseconds;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) {
      throw new Error(`wrangler dev exited with code ${child.exitCode}:\n${output()}`);
    }
    const ready = await answersHealthcheck(url);
    if (ready) {
      return;
    }
    await Bun.sleep(250);
  }
  throw new Error(`The Worker did not answer within ${milliseconds} ms:\n${output()}`);
};

const answersHealthcheck = async (url: string): Promise<boolean> => {
  try {
    const response = await fetch(`${url}/healthz`);
    return response.status === 200;
  } catch {
    return false;
  }
};

/** An unused port. Another process could take it before wrangler does, which is rare enough to live with. */
const freePort = async (): Promise<number> => {
  const probe = Bun.serve({ port: 0, fetch: () => new Response() });
  const port = probe.port;
  await probe.stop(true);
  if (port === undefined) {
    throw new Error("Could not find a free port");
  }
  return port;
};

const collect = async (stream: ReadableStream<Uint8Array>, into: string[]): Promise<void> => {
  const decoder = new TextDecoder();
  for await (const chunk of stream) {
    const text = decoder.decode(chunk, { stream: true });
    into.push(text);
  }
};

const killAfter = (child: Bun.Subprocess, milliseconds: number) => {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const promise = new Promise<void>(resolveTimer => {
    timer = setTimeout(() => {
      child.kill("SIGKILL");
      resolveTimer();
    }, milliseconds);
  });
  return { promise, cancel: () => clearTimeout(timer) };
};

/** The .env format wrangler reads. Double quotes let a PEM's line breaks be written as \n. */
const dotenv = (vars: Record<string, string>): string => {
  const lines = Object.entries(vars).map(([name, value]) => {
    if (value.includes('"') || value.includes("\\")) {
      throw new Error(`${name} contains a character this env file writer does not escape`);
    }
    const escaped = value.replaceAll("\r", "").replaceAll("\n", "\\n");
    return `${name}="${escaped}"`;
  });
  return `${lines.join("\n")}\n`;
};
