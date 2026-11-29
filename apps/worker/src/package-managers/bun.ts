import type { PackageManager } from "./package-manager";
import { tolerateExit } from "./tolerate-exit";

export const bun: PackageManager = {
  id: "bun",
  lockfile: "bun.lock",
  trackedFiles: ["package.json", "bun.lock"],

  setupSteps: () => [{ name: "Setup Bun", uses: "oven-sh/setup-bun" }],

  installSteps: () => [
    { name: "Install dependencies", run: "bun install --frozen-lockfile --ignore-scripts" }
  ],

  // `bun audit fix` exits 1 when advisories remain after fixing (including when it could fix none).
  fixSteps: () => [{ name: "Run bun audit fix", run: tolerateExit("bun audit fix") }]
};
