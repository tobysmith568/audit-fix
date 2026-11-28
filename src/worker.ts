import { createRemoteJWKSet, type JWTVerifyGetKey } from "jose";
import { createApp } from "./app";
import { createJoseOidcVerifier } from "./broker/oidc";
import { ConfigError, loadConfig, type Config } from "./config/config";
import { createAppGitHub } from "./github/app-client";
import { createInstallationGitHub } from "./github/client";
import { systemClock } from "./platform/clock";
import { createConsoleLogger, type Logger } from "./platform/logger";
import { waitUntilScheduler, type WaitUntilContext } from "./platform/scheduler";
import {
  cloudflareWorkQueue,
  isQueueBinding,
  unavailableWorkQueue,
  type WorkQueue
} from "./platform/work-queue";
import type { SyncJob } from "./sync/jobs";
import { runSweep } from "./sync/sweep";
import { consumeSyncMessages, type QueueMessage } from "./sync/sync-jobs";

/**
 * The Cloudflare Worker entry point. It only wires real adapters into the code that does the work,
 * so everything of substance is testable without it.
 *
 *   fetch      the HTTP routes: webhooks and the token broker.
 *   scheduled  the cron trigger: the daily sweep of every installation.
 *   queue      the jobs the sweep and the webhooks queue: one repo, or one installation, each.
 */

type Env = Record<string, unknown>;

/** What a queue consumer is handed: the messages, and a way to ask for all of them again. */
export interface MessageBatch {
  messages: readonly QueueMessage[];
  retryAll(options?: { delaySeconds?: number }): void;
}

/** What is built once per isolate from the env bindings, so each request does not repeat the work. */
interface Runtime {
  config: Config;
  /** Holds the fetched signing keys, so GitHub's JWKS is not requested on every token exchange. */
  oidcKeys: JWTVerifyGetKey;
  queue: WorkQueue<SyncJob>;
}

const runtimes = new WeakMap<Env, Runtime>();

const missingQueue =
  "The SYNC_QUEUE binding is missing, so the Worker cannot queue work. Run `bun setup`, which creates the queue and deploys again: see docs/quickstart.md.";

export default {
  async fetch(request: Request, env: Env, context: WaitUntilContext): Promise<Response> {
    const logger = createConsoleLogger({ clock: systemClock });

    const runtime = runtimeOrLog(env, logger);
    if (runtime === null) {
      return new Response("This Worker is misconfigured. See its logs.", { status: 500 });
    }

    const { config } = runtime;
    const oidc = createJoseOidcVerifier({
      keys: runtime.oidcKeys,
      audience: config.publicUrl,
      clock: systemClock
    });
    const app = createApp({
      config,
      logger,
      clock: systemClock,
      scheduler: waitUntilScheduler(context),
      oidc,
      appGitHub: appGitHubFor(config),
      installationGitHub: installationClientFactory(config),
      syncQueue: runtime.queue
    });
    return app.fetch(request);
  },

  async scheduled(_controller: unknown, env: Env, context: WaitUntilContext): Promise<void> {
    const logger = createConsoleLogger({ clock: systemClock });
    const runtime = runtimeOrLog(env, logger);
    if (runtime === null) {
      return;
    }
    const sweep = runSweep({
      config: runtime.config,
      logger,
      appGitHub: appGitHubFor(runtime.config),
      queue: runtime.queue
    });
    const logged = sweep.catch((error: unknown) => {
      const message = error instanceof Error ? error.message : String(error);
      logger.error("sweep failed", { error: message });
      throw error;
    });
    context.waitUntil(logged);
  },

  async queue(batch: MessageBatch, env: Env): Promise<void> {
    const logger = createConsoleLogger({ clock: systemClock });
    const runtime = runtimeOrLog(env, logger);
    if (runtime === null) {
      // Nothing can be done until the configuration is fixed, so keep the jobs until then.
      batch.retryAll({ delaySeconds: 300 });
      return;
    }
    await consumeSyncMessages(batch.messages, {
      config: runtime.config,
      logger,
      appGitHub: appGitHubFor(runtime.config),
      installationGitHub: installationClientFactory(runtime.config),
      queue: runtime.queue
    });
  }
};

const appGitHubFor = (config: Config) => {
  return createAppGitHub({
    baseUrl: config.githubApiUrl,
    appId: config.appId,
    privateKey: config.appPrivateKey,
    clock: systemClock
  });
};

const installationClientFactory = (config: Config) => (token: string) => {
  return createInstallationGitHub({ baseUrl: config.githubApiUrl, token });
};

/** The runtime for these bindings, or null (after logging why) when they are not a valid configuration. */
const runtimeOrLog = (env: Env, logger: Logger): Runtime | null => {
  try {
    return runtimeFor(env);
  } catch (error) {
    if (error instanceof ConfigError) {
      // The details go to the logs, not to whoever happens to be calling.
      logger.error("invalid configuration", { problems: error.problems });
      return null;
    }
    throw error;
  }
};

const runtimeFor = (env: Env): Runtime => {
  const cached = runtimes.get(env);
  if (cached) {
    return cached;
  }
  const config = loadConfig(env);
  const jwksUrl = new URL(config.oidcJwksUrl);
  const binding = env["SYNC_QUEUE"];
  const queue = isQueueBinding(binding)
    ? cloudflareWorkQueue<SyncJob>(binding)
    : unavailableWorkQueue<SyncJob>(missingQueue);
  const runtime: Runtime = { config, oidcKeys: createRemoteJWKSet(jwksUrl), queue };
  runtimes.set(env, runtime);
  return runtime;
};
