import { readFile } from "node:fs/promises";
import { parseArgs } from "node:util";
import { createApp, type ManifestTemplate } from "./create-app/create-app";

/**
 * Creates the GitHub App this Worker runs as, with the right permissions and events already set.
 *
 *   bun run create-app --url https://audit-fix.your-subdomain.workers.dev --name your-audit-fix
 *
 * Add `--org your-organisation` to create it under an organisation instead of your own account.
 */

const { values } = parseArgs({
  options: {
    url: { type: "string" },
    name: { type: "string" },
    org: { type: "string" },
    out: { type: "string", default: "." }
  }
});

if (!values.url || !values.name) {
  console.error(
    "Both --url (the Worker's address) and --name (a unique name for the app) are needed."
  );
  process.exit(1);
}

const manifestPath = new URL("../app-manifest.json", import.meta.url);
const manifestText = await readFile(manifestPath, "utf8");
const template = JSON.parse(manifestText) as ManifestTemplate;

const created = await createApp({
  template,
  workerUrl: values.url,
  name: values.name,
  ...(values.org === undefined ? {} : { organisation: values.org }),
  outputDirectory: values.out ?? ".",
  onReady: address => {
    console.log(`Open ${address} in a browser, then confirm the app's name on GitHub.`);
  }
});

console.log(`
The app "${created.slug}" exists. What is left:

  1. Put this in wrangler.jsonc, as APP_ID:  ${created.appId}
  2. Store the secrets in Cloudflare:
       bunx wrangler secret put APP_PRIVATE_KEY < ${created.privateKeyPath}
       bunx wrangler secret put WEBHOOK_SECRET < ${created.webhookSecretPath}
  3. Install the app on your repos:  ${created.appUrl}/installations/new

Keep the two files out of version control (they are ignored by this repo's .gitignore) and delete them once the secrets are stored.`);
