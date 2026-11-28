/**
 * Hands units of work to later invocations of the Worker, each with its own time and subrequest budget.
 * A job must be safe to run more than once, because a queue delivers at least once.
 */
export interface WorkQueue<Job> {
  send(job: Job): Promise<void>;
  sendBatch(jobs: readonly Job[]): Promise<void>;
}

/** The part of a Cloudflare Queue producer binding that we use. */
export interface QueueBinding {
  send(message: unknown): Promise<void>;
  sendBatch(messages: Iterable<{ body: unknown }>): Promise<void>;
}

/** A Cloudflare Queue accepts at most this many messages in one batch. */
const maxBatchSize = 100;

/** The real queue: a Cloudflare Queue producer binding. */
export const cloudflareWorkQueue = <Job>(binding: QueueBinding): WorkQueue<Job> => ({
  send: job => binding.send(job),
  sendBatch: async jobs => {
    for (let start = 0; start < jobs.length; start += maxBatchSize) {
      const chunk = jobs.slice(start, start + maxBatchSize);
      const messages = chunk.map(body => ({ body }));
      await binding.sendBatch(messages);
    }
  }
});

/** Whether something the runtime handed us looks like a queue producer binding. */
export const isQueueBinding = (value: unknown): value is QueueBinding => {
  const candidate = value as { send?: unknown; sendBatch?: unknown } | null;
  return typeof candidate?.send === "function" && typeof candidate.sendBatch === "function";
};

/** Stands in for a queue that was not configured, and fails loudly, with a message that says what to do, when used. */
export const unavailableWorkQueue = <Job>(reason: string): WorkQueue<Job> => ({
  send: () => Promise.reject(new Error(reason)),
  sendBatch: () => Promise.reject(new Error(reason))
});
