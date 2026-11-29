import type { PackageManager } from "./package-manager";
import { tolerateExit } from "./tolerate-exit";

export const npm: PackageManager = {
  id: "npm",
  lockfile: "package-lock.json",
  trackedFiles: ["package.json", "package-lock.json"],

  setupSteps: () => [
    { name: "Setup Node.js", uses: "actions/setup-node", with: { "node-version": "lts/*" } }
  ],

  installSteps: () => [{ name: "Install dependencies", run: "npm ci --ignore-scripts" }],

  fixSteps: () => [
    { name: "Run npm audit fix", run: tolerateExit("npm audit fix --ignore-scripts") }
  ]
};
