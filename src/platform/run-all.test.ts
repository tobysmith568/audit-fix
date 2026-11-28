import { describe, expect, it } from "bun:test";
import { runAll } from "./run-all";

describe("runAll", () => {
  it("runs every task", async () => {
    const ran: string[] = [];

    await runAll([
      async () => {
        ran.push("a");
      },
      async () => {
        ran.push("b");
      }
    ]);

    const sorted = [...ran].sort();
    expect(sorted).toEqual(["a", "b"]);
  });

  it("still runs the others when one fails, then throws that failure", async () => {
    const ran: string[] = [];

    const attempt = runAll([
      async () => {
        throw new Error("first fails");
      },
      async () => {
        ran.push("second");
      }
    ]);

    await expect(attempt).rejects.toThrow("first fails");
    expect(ran).toEqual(["second"]);
  });

  it("throws the first failure when several fail", async () => {
    const attempt = runAll([
      async () => {
        throw new Error("one");
      },
      async () => {
        throw new Error("two");
      }
    ]);

    await expect(attempt).rejects.toThrow("one");
  });

  it("does nothing, and does not fail, for no tasks", async () => {
    await runAll([]);
  });
});
