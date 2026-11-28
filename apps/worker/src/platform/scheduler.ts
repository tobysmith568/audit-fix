/**
 * Runs work after the response has been sent. Webhook handlers acknowledge quickly
 * and finish in the background, because GitHub gives up on slow deliveries.
 */
export interface Scheduler {
  defer(task: Promise<unknown>): void;
}

export interface WaitUntilContext {
  waitUntil(task: Promise<unknown>): void;
}

/** The real scheduler: keeps the Worker alive until the task settles. */
export const waitUntilScheduler = (context: WaitUntilContext): Scheduler => ({
  defer: task => context.waitUntil(task)
});
