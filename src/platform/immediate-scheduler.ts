import type { Scheduler } from "./scheduler";

/**
 * Starts deferred work immediately and lets a test wait for all of it.
 * Unlike waitUntil, drain() rethrows, so a background failure fails the test instead of vanishing.
 */
export class ImmediateScheduler implements Scheduler {
  private pending: Promise<unknown>[] = [];

  defer(task: Promise<unknown>): void {
    this.pending.push(task);
  }

  /** Waits until no deferred work remains, including work deferred by other deferred work. */
  async drain(): Promise<void> {
    while (this.pending.length > 0) {
      const batch = this.pending;
      this.pending = [];
      const results = await Promise.allSettled(batch);
      const failure = results.find(result => result.status === "rejected");
      if (failure?.status === "rejected") {
        throw failure.reason;
      }
    }
  }
}
