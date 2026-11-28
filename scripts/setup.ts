import { resolve } from "node:path";
import { parseArgs } from "node:util";
import { createGitHubApp, openInBrowser } from "./github-app";

/*
 * Sets up audit-fix in your own Cloudflare and GitHub accounts, from a clone of this repository:
 *
 *   bun setup [--org <login>]
 *
 * Every step is a command you could run yourself. The exception is creating the GitHub App, which needs a browser
 * and so is in github-app.ts. Running it again is safe: if the Worker is already set up, it only redeploys.
 */

const { values } = parseArgs({ options: { org: { type: "string" } } });
const root = resolve(import.meta.dir, "..");
process.chdir(root);

const worker = resolve(root, "apps/worker");
const wrangler = resolve(worker, "node_modules/.bin/wrangler");
const deployRecord = resolve(worker, ".wrangler/deploys.ndjson");

/** Runs a command in this terminal, so it can ask questions, and stops if it fails. */
const run = (command: string[], env: Record<string, string> = {}, cwd = root) => {
  const stdio: ["inherit", "inherit", "inherit"] = ["inherit", "inherit", "inherit"];
  const { success } = Bun.spawnSync(command, { stdio, cwd, env: { ...process.env, ...env } });
  if (!success) {
    throw new Error(`${command.join(" ")} failed`);
  }
};

/** Runs a command quietly, and gives back what it printed. */
const read = (command: string[]) => {
  const { success, stdout } = Bun.spawnSync(command, {
    cwd: worker,
    stdout: "pipe",
    stderr: "pipe"
  });
  return { success, output: stdout.toString() };
};

console.log("Installing dependencies");
run(["bun", "install", "--frozen-lockfile"]);

console.log("Checking you are logged in to Cloudflare");
if (!read([wrangler, "whoami"]).output.includes("You are logged in")) {
  run([wrangler, "login"], {}, worker);
}

console.log("Creating the queue the Worker uses");
if (!read([wrangler, "queues", "info", "audit-fix-sync"]).success) {
  run([wrangler, "queues", "create", "audit-fix-sync"], {}, worker);
}

console.log("Deploying the Worker");
run([wrangler, "deploy"], { WRANGLER_OUTPUT_FILE_PATH: deployRecord }, worker);
const record = await Bun.file(deployRecord).text();
const deploys = record
  .trim()
  .split("\n")
  .map(line => JSON.parse(line));
const { targets } = deploys.findLast(entry => entry.type === "deploy");
const workerUrl: string = targets.find((target: string) => target.startsWith("https://"));

if (read([wrangler, "secret", "list"]).output.includes('"APP_ID"')) {
  console.log(`audit-fix is already set up at ${workerUrl}, and now runs the latest code.`);
  process.exit(0);
}

console.log(
  "Creating the GitHub App. A browser opens: check the name, then press the green button."
);
const app = await createGitHubApp({ workerUrl, organisation: values.org });

console.log("Giving the Worker its settings");
const settings = {
  APP_ID: app.id,
  APP_PRIVATE_KEY: app.privateKey,
  WEBHOOK_SECRET: app.webhookSecret,
  ALLOWED_OWNERS: app.owner,
  PUBLIC_URL: workerUrl
};
const settingsJson = JSON.stringify(settings);
const stdin = Buffer.from(settingsJson);
const { success } = Bun.spawnSync([wrangler, "secret", "bulk"], {
  cwd: worker,
  stdin,
  stdout: "inherit",
  stderr: "inherit"
});
if (!success) {
  throw new Error(
    `Cloudflare did not accept the settings. Delete the app at ${app.url}, then run this again.`
  );
}

console.log(`Install the app on the repos it should look after: ${app.url}/installations/new`);
openInBrowser(`${app.url}/installations/new`);
