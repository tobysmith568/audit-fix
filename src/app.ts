import { Hono } from "hono";
import type { Config } from "./config/config";
import type { Clock } from "./platform/clock";
import type { Logger } from "./platform/logger";
import type { Scheduler } from "./platform/scheduler";

/** Everything the app needs from the outside world. Tests pass fakes; worker.ts passes the real thing. */
export interface AppDeps {
  config: Config;
  logger: Logger;
  clock: Clock;
  scheduler: Scheduler;
}

export const createApp = (deps: AppDeps): Hono => {
  const app = new Hono();

  app.get("/healthz", context => context.json({ ok: true }));

  app.notFound(context => context.text("not found", 404));

  app.onError((error, context) => {
    // The response says nothing about the cause; the log has it.
    deps.logger.error("unhandled error", { error: error.message, stack: error.stack });
    return context.text("internal error", 500);
  });

  return app;
};
