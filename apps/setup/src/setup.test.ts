import { describe, expect, it } from "bun:test";
import { readFile } from "node:fs/promises";
import { join, resolve } from "node:path";

describe("the setup script", () => {
  const repoRoot = resolve(import.meta.dirname, "..", "..", "..");

  it("uses the queue that wrangler.jsonc declares", async () => {
    const configPath = join(repoRoot, "apps", "worker", "wrangler.jsonc");
    const scriptPath = join(repoRoot, "apps", "setup", "src", "setup.ts");
    const config = await readFile(configPath, "utf8");
    const script = await readFile(scriptPath, "utf8");

    const queue = /"producers": \[\{ "queue": "([^"]+)"/.exec(config)?.[1] ?? "";
    expect(queue).not.toBe("");
    expect(script).toContain(`"${queue}"`);
  });
});
