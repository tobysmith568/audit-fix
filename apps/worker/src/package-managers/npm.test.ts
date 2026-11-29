import { describe, expect, it } from "bun:test";
import { npm } from "./npm";
import { tolerateExit } from "./tolerate-exit";

describe("npm", () => {
  it("is identified by package-lock.json", () => {
    expect(npm.id).toBe("npm");
    expect(npm.lockfile).toBe("package-lock.json");
  });

  it("only ever changes package.json and package-lock.json", () => {
    expect(npm.trackedFiles).toEqual(["package.json", "package-lock.json"]);
  });

  it("sets up the current LTS of Node.js", () => {
    const steps = npm.setupSteps();

    expect(steps).toEqual([
      { name: "Setup Node.js", uses: "actions/setup-node", with: { "node-version": "lts/*" } }
    ]);
  });

  it("installs exactly what is locked, without running lifecycle scripts", () => {
    const steps = npm.installSteps();

    expect(steps).toEqual([{ name: "Install dependencies", run: "npm ci --ignore-scripts" }]);
  });

  it("runs npm audit fix without lifecycle scripts, tolerating a non-zero exit", () => {
    const steps = npm.fixSteps();

    expect(steps).toEqual([
      { name: "Run npm audit fix", run: tolerateExit("npm audit fix --ignore-scripts") }
    ]);
  });
});
