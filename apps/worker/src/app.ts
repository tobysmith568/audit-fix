import { Hono } from "hono";
import type { OidcVerifier } from "./broker/oidc";
import { handleTokenRequest } from "./broker/token-handler";
import type { Config } from "./config/config";
import type { AppGitHub, InstallationGitHub } from "./github/github";
import { faviconSvg } from "./home/favicon";
import { homePageHeaders, homePageHtml } from "./home/home-page";
import { handleChecks } from "./merge/merge-handler";
import { handlePush } from "./open-pr/open-pr-handler";
import type { Clock } from "./platform/clock";
import type { Logger } from "./platform/logger";
import { runAll } from "./platform/run-all";
import type { Scheduler } from "./platform/scheduler";
import type { WorkQueue } from "./platform/work-queue";
import type { SyncJob } from "./sync/jobs";
import { handleInstallation, handleSyncPush } from "./sync/sync-webhooks";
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
  /** Where work for later invocations goes: the sweep's fan-out and the syncs that webhooks ask for. */
  syncQueue: WorkQueue<SyncJob>;
}

export const createApp = (deps: AppDeps): Hono => {
  const app = new Hono();

  app.get("/", context => context.html(homePageHtml, 200, homePageHeaders));

  app.get("/favicon.svg", context =>
    context.body(faviconSvg, 200, {
      "content-type": "image/svg+xml",
      "cache-control": "public, max-age=86400"
    })
  );

  app.get("/healthz", context => context.json({ ok: true }));

  app.post("/token", context => handleTokenRequest(context.req.raw, deps));

  app.post("/webhook", context =>
    handleWebhookRequest(context.req.raw, {
      config: deps.config,
      logger: deps.logger,
      scheduler: deps.scheduler,
      // A push can mean two unrelated things (a pull request to open, a pipeline to look at), so both run.
      onPush: push =>
        runAll([
          () => handlePush(push, deps),
          () => handleSyncPush(push, { ...deps, queue: deps.syncQueue })
        ]),
      onChecks: activity => handleChecks(activity, deps),
      onInstallation: activity => handleInstallation(activity, { ...deps, queue: deps.syncQueue })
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
