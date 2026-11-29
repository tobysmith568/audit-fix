import { describe, expect, it } from "bun:test";
import { tolerateExit } from "./tolerate-exit";

describe("tolerateExit", () => {
  const runScript = async (script: string) => {
    const process = Bun.spawn(
      ["bash", "--noprofile", "--norc", "-e", "-o", "pipefail", "-c", script],
      {
        stdout: "pipe",
        stderr: "pipe"
      }
    );
    const stdout = await new Response(process.stdout).text();
    const exitCode = await process.exited;
    return { stdout, exitCode };
  };

  it("passes when the command succeeds, without a notice", async () => {
    const script = tolerateExit("true");

    const result = await runScript(script);

    expect(result.exitCode).toBe(0);
    expect(result.stdout).toBe("");
  });

  it("passes when the command exits non-zero, and says so in a notice", async () => {
    const script = tolerateExit("sh -c 'exit 3'");

    const result = await runScript(script);

    expect(result.exitCode).toBe(0);
    expect(result.stdout).toContain("::notice::");
    expect(result.stdout).toContain("exited with 3");
  });

  it("lets the command's own output through", async () => {
    const script = tolerateExit("echo fixed 2 && false");

    const result = await runScript(script);

    expect(result.stdout).toContain("fixed 2\n");
  });
});
