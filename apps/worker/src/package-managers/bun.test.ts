import { describe, expect, it } from "bun:test";
import { bun } from "./bun";
import { tolerateExit } from "./tolerate-exit";

describe("bun", () => {
  it("is identified by bun.lock", () => {
    expect(bun.id).toBe("bun");
    expect(bun.lockfile).toBe("bun.lock");
  });

  it("only ever changes package.json and bun.lock", () => {
    expect(bun.trackedFiles).toEqual(["package.json", "bun.lock"]);
  });

  it("sets up Bun with its setup action", () => {
    const steps = bun.setupSteps();

    expect(steps).toEqual([{ name: "Setup Bun", uses: "oven-sh/setup-bun" }]);
  });

  it("installs exactly what is locked, without running lifecycle scripts", () => {
    const steps = bun.installSteps();

    expect(steps).toEqual([
      {
        name: "Install dependencies",
        run: "bun install --frozen-lockfile --ignore-scripts"
      }
    ]);
  });

  it("runs bun audit fix, tolerating the non-zero exit it uses when advisories remain", () => {
    const steps = bun.fixSteps();

    expect(steps).toEqual([{ name: "Run bun audit fix", run: tolerateExit("bun audit fix") }]);
  });
});
