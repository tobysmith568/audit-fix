import type { WorkQueue } from "./work-queue";

/**
 * Collects jobs so a test can see what was sent, and run them when it chooses. Nothing runs by itself: a test
 * that wants the consumer to run says so, which keeps "enqueued" and "done" separately assertable.
 */
export class MemoryWorkQueue<Job> implements WorkQueue<Job> {
  /** Everything ever sent, in order. */
  readonly sent: Job[] = [];
  /** Sent and not yet taken. */
  private waiting: Job[] = [];
  /** How many calls to sendBatch were made, which bounds how many requests a real queue would cost. */
  batches = 0;

  async send(job: Job): Promise<void> {
    this.sent.push(job);
    this.waiting.push(job);
  }

  async sendBatch(jobs: readonly Job[]): Promise<void> {
    this.batches += 1;
    for (const job of jobs) {
      this.sent.push(job);
      this.waiting.push(job);
    }
  }

  /** Removes and returns everything waiting. */
  take(): Job[] {
    const taken = this.waiting;
    this.waiting = [];
    return taken;
  }

  get pending(): number {
    return this.waiting.length;
  }
}
