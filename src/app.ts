import { Hono } from "hono";
import type { OidcVerifier } from "./broker/oidc";
import { handleTokenRequest } from "./broker/token-handler";
import type { Config } from "./config/config";
import type { AppGitHub, InstallationGitHub } from "./github/github";
import { handleChecks } from "./merge/merge-handler";
import { handlePush } from "./open-pr/open-pr-handler";
import type { Clock } from "./platform/clock";
import type { Logger } from "./platform/logger";
import type { Scheduler } from "./platform/scheduler";
import { handleWebhookRequest } from "./webhooks/route";

/** Everything the app needs from the outside world. Tests pass fakes; worker.ts passes the real thing. */
export interface AppDeps {
  config: Config;
  logger: Logger;
  clock: Clock;
  scheduler: Scheduler;
  oidc: OidcVerifier;
  appGitHub: AppGitHub;
  /** Builds a client that acts with the given installation token. */
  installationGitHub: (token: string) => InstallationGitHub;
}

export const createApp = (deps: AppDeps): Hono => {
  const app = new Hono();

  app.get("/", context => context.text("Welcome to audit-fix!"));

  app.get("/healthz", context => context.json({ ok: true }));

  app.post("/token", context => handleTokenRequest(context.req.raw, deps));

  app.post("/webhook", context =>
    handleWebhookRequest(context.req.raw, {
      config: deps.config,
      logger: deps.logger,
      scheduler: deps.scheduler,
      onPush: push => handlePush(push, deps),
      onChecks: activity => handleChecks(activity, deps)
    })
  );

  app.notFound(context => context.text("not found", 404));

  app.onError((error, context) => {
    // The response says nothing about the cause; the log has it.
    deps.logger.error("unhandled error", { error: error.message, stack: error.stack });
    return context.text("internal error", 500);
  });

  return app;
};
