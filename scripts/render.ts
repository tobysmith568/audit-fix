import { parseArgs } from "node:util";
import type { PackageManager } from "../src/package-managers/package-manager";
import { detectPackageManagers, findPackageManager } from "../src/package-managers/registry";
import { staggeredCron } from "../src/workflow/cron";
import { renderWorkflow } from "../src/workflow/render-workflow";

/**
 * Prints the pipeline the Worker would generate for a repo.
 *
 *   bun run render -- --managers bun,npm --repo me/app --url https://audit-fix.example.workers.dev
 */

const { values } = parseArgs({
  options: {
    managers: { type: "string", default: "bun" },
    repo: { type: "string", default: "me/app" },
    url: { type: "string", default: "https://audit-fix.example.workers.dev" }
  }
});

const ids = (values.managers ?? "bun").split(",").map(id => id.trim());
const managers: PackageManager[] = [];
for (const id of ids) {
  const manager = findPackageManager(id);
  if (!manager) {
    const known =
      detectPackageManagers([]).length === 0 ? "see src/package-managers/registry.ts" : "";
    throw new Error(`Unknown package manager "${id}" (${known})`);
  }
  managers.push(manager);
}

const cron = staggeredCron(values.repo ?? "me/app");
const output = renderWorkflow(managers, { brokerUrl: values.url ?? "", cron });
process.stdout.write(output);
