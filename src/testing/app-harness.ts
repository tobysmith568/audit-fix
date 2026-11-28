import type { Hono } from "hono";
import { createApp } from "../app";
import { createOidcTestIssuer, type OidcTestIssuer } from "../broker/mint-oidc";
import { createJoseOidcVerifier } from "../broker/oidc";
import { loadConfig, type Config } from "../config/config";
import { fakeAppKey } from "../github/fake-app-key";
import { FakeGitHub } from "../github/fake-github";
import { FakeClock } from "../platform/fake-clock";
import { ImmediateScheduler } from "../platform/immediate-scheduler";
import { MemoryLogger } from "../platform/memory-logger";
import { MemoryWorkQueue } from "../platform/memory-work-queue";
import type { SyncJob } from "../sync/jobs";
import { runSweep } from "../sync/sweep";
import { runSyncJob } from "../sync/sync-jobs";
import { signedWebhook } from "../webhooks/signed-webhook";

/**
 * Wires every fake into a real app. This is the front door for integration tests:
 * build a harness, send it signed requests, assert on the fakes' state.
 */

export interface AppHarness {
  readonly app: Hono;
  readonly config: Config;
  /** The raw bindings the config was parsed from, including the webhook secret. */
  readonly env: Record<string, string>;
  readonly github: FakeGitHub;
  readonly logger: MemoryLogger;
  readonly clock: FakeClock;
  readonly scheduler: ImmediateScheduler;
  readonly oidc: OidcTestIssuer;
  /** Work the app has queued for later. Nothing runs until `runQueue` is called. */
  readonly queue: MemoryWorkQueue<SyncJob>;
  /** Sends a GET (or the given init) to a path on the app's public URL. */
  request(path: string, init?: RequestInit): Promise<Response>;
  /** Sends a prepared request, for example from signedWebhook. */
  send(request: Request): Promise<Response>;
  /** Sends a correctly signed webhook delivery to /webhook. A new delivery ID is used unless one is given. */
  deliver(event: string, payload: unknown, deliveryId?: string): Promise<Response>;
  /** Runs the scheduled sweep, as the cron trigger would. */
  sweep(): Promise<void>;
  /** Runs queued jobs, and any that they queue in turn, until none remain. Returns how many ran. */
  runQueue(): Promise<number>;
  /** Waits for all work deferred through the scheduler, rethrowing any failure. */
  drain(): Promise<void>;
}

export const createAppHarness = async (
  envOverrides: Record<string, string> = {}
): Promise<AppHarness> => {
  const clock = new FakeClock();
  const logger = new MemoryLogger();
  const scheduler = new ImmediateScheduler();
  const github = new FakeGitHub({ now: () => clock.now() });

  const env = await testEnv(envOverrides);
  const config = loadConfig(env);
  const oidc = await createOidcTestIssuer({ clock, audience: config.publicUrl });
  let deliveries = 0;
  const queue = new MemoryWorkQueue<SyncJob>();
  const verifier = createJoseOidcVerifier({
    keys: oidc.keySet,
    audience: config.publicUrl,
    clock
  });
  const app = createApp({
    config,
    logger,
    clock,
    scheduler,
    oidc: verifier,
    appGitHub: github,
    installationGitHub: () => github,
    syncQueue: queue
  });
  const jobDeps = {
    config,
    logger,
    appGitHub: github,
    installationGitHub: () => github,
    queue
  };

  return {
    app,
    config,
    env,
    github,
    logger,
    clock,
    scheduler,
    oidc,
    queue,
    sweep: () => runSweep(jobDeps),
    runQueue: async () => {
      let ran = 0;
      while (queue.pending > 0) {
        for (const job of queue.take()) {
          await runSyncJob(job, jobDeps);
          ran += 1;
        }
      }
      return ran;
    },
    request: async (path, init) => app.request(`${config.publicUrl}${path}`, init),
    send: async request => app.request(request),
    deliver: async (event, payload, deliveryId) => {
      deliveries += 1;
      const delivery = await signedWebhook({
        event,
        payload,
        secret: env["WEBHOOK_SECRET"] ?? "",
        deliveryId: deliveryId ?? `delivery-${deliveries}`,
        url: `${config.publicUrl}/webhook`
      });
      return app.request(delivery);
    },
    drain: () => scheduler.drain()
  };
};

/** A complete, valid set of bindings, with a freshly generated app private key. */
export const testEnv = async (
  overrides: Record<string, string> = {}
): Promise<Record<string, string>> => {
  const { pkcs8Pem } = await fakeAppKey();
  return {
    APP_ID: "12345",
    APP_PRIVATE_KEY: pkcs8Pem,
    WEBHOOK_SECRET: "test-webhook-secret-0123456789",
    ALLOWED_OWNERS: "me",
    PUBLIC_URL: "https://audit-fix.test",
    ...overrides
  };
};
