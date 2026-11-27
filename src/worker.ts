import { createApp } from "./app";
import { ConfigError, loadConfig, type Config } from "./config/config";
import { systemClock } from "./platform/clock";
import { createConsoleLogger } from "./platform/logger";
import { waitUntilScheduler, type WaitUntilContext } from "./platform/scheduler";

/**
 * The Cloudflare Worker entry point. It only wires real adapters into createApp,
 * so everything of substance is testable without it.
 */

type Env = Record<string, unknown>;

/** Env bindings are the same object for the life of an isolate, so each is parsed once. */
const configs = new WeakMap<Env, Config>();

export default {
  async fetch(request: Request, env: Env, context: WaitUntilContext): Promise<Response> {
    const logger = createConsoleLogger({ clock: systemClock });

    let config: Config;
    try {
      config = configFor(env);
    } catch (error) {
      if (error instanceof ConfigError) {
        // The details go to the logs, not to whoever happens to be calling.
        logger.error("invalid configuration", { problems: error.problems });
        return new Response("This Worker is misconfigured. See its logs.", { status: 500 });
      }
      throw error;
    }

    const scheduler = waitUntilScheduler(context);
    const app = createApp({ config, logger, clock: systemClock, scheduler });
    return app.fetch(request);
  }
};

const configFor = (env: Env): Config => {
  const cached = configs.get(env);
  if (cached) {
    return cached;
  }
  const config = loadConfig(env);
  configs.set(env, config);
  return config;
};
