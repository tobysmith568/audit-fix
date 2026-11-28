import { parseArgs } from "node:util";
import { createGitHubApp } from "./github-app";

/*
 * Creates the audit-fix GitHub App without the rest of the setup, for when you would rather give your Worker its
 * settings yourself:
 *
 *   bun run github-app --worker-url <address> [--org <login>]
 *
 * GitHub asks you to confirm the app in your browser, and the last page shows the settings to give your Worker.
 */

const { values } = parseArgs({
  options: { "worker-url": { type: "string" }, org: { type: "string" } }
});
const workerUrl = values["worker-url"];

if (!workerUrl) {
  console.error(
    "Say where your Worker is: bun run github-app --worker-url https://audit-fix.you.workers.dev"
  );
  process.exit(1);
}

const app = await createGitHubApp({ workerUrl, organisation: values.org, showSettings: true });

console.log(`Created ${app.slug}. Finish on the page in your browser.`);
