import { describe, expect, it } from "bun:test";
import { ImmediateScheduler } from "./immediate-scheduler";
import { waitUntilScheduler } from "./scheduler";

describe("schedulers", () => {
  describe("ImmediateScheduler", () => {
    it("drain waits for deferred work", async () => {
      const scheduler = new ImmediateScheduler();
      let done = false;
      const task = (async () => {
        await Promise.resolve();
        done = true;
      })();

      scheduler.defer(task);
      await scheduler.drain();

      expect(done).toBe(true);
    });

    it("drain waits for work deferred by deferred work", async () => {
      const scheduler = new ImmediateScheduler();
      const order: string[] = [];
      const inner = (async () => {
        await Promise.resolve();
        order.push("inner");
      })();
      const outer = (async () => {
        order.push("outer");
        scheduler.defer(inner);
      })();

      scheduler.defer(outer);
      await scheduler.drain();

      expect(order).toEqual(["outer", "inner"]);
    });

    it("drain rethrows a background failure", async () => {
      const scheduler = new ImmediateScheduler();
      const failure = Promise.reject(new Error("background failure"));

      scheduler.defer(failure);

      const drained = scheduler.drain();
      await expect(drained).rejects.toThrow("background failure");
    });

    it("drain with nothing pending resolves", async () => {
      const scheduler = new ImmediateScheduler();

      await scheduler.drain();
    });
  });

  describe("waitUntilScheduler", () => {
    it("hands tasks to waitUntil", () => {
      const tasks: Promise<unknown>[] = [];
      const scheduler = waitUntilScheduler({ waitUntil: task => void tasks.push(task) });
      const task = Promise.resolve();

      scheduler.defer(task);

      expect(tasks).toEqual([task]);
    });
  });
});
