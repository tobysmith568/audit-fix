import { createRemoteJWKSet, type JWTVerifyGetKey } from "jose";
import { createApp } from "./app";
import { createJoseOidcVerifier } from "./broker/oidc";
import { ConfigError, loadConfig, type Config } from "./config/config";
import { createAppGitHub } from "./github/app-client";
import { createInstallationGitHub } from "./github/client";
import { systemClock } from "./platform/clock";
import { createConsoleLogger } from "./platform/logger";
import { waitUntilScheduler, type WaitUntilContext } from "./platform/scheduler";

/**
 * The Cloudflare Worker entry point. It only wires real adapters into createApp,
 * so everything of substance is testable without it.
 */

type Env = Record<string, unknown>;

/** What is built once per isolate from the env bindings, so each request does not repeat the work. */
interface Runtime {
  config: Config;
  /** Holds the fetched signing keys, so GitHub's JWKS is not requested on every token exchange. */
  oidcKeys: JWTVerifyGetKey;
}

const runtimes = new WeakMap<Env, Runtime>();

export default {
  async fetch(request: Request, env: Env, context: WaitUntilContext): Promise<Response> {
    const logger = createConsoleLogger({ clock: systemClock });

    let runtime: Runtime;
    try {
      runtime = runtimeFor(env);
    } catch (error) {
      if (error instanceof ConfigError) {
        // The details go to the logs, not to whoever happens to be calling.
        logger.error("invalid configuration", { problems: error.problems });
        return new Response("This Worker is misconfigured. See its logs.", { status: 500 });
      }
      throw error;
    }

    const { config } = runtime;
    const scheduler = waitUntilScheduler(context);
    const oidc = createJoseOidcVerifier({
      keys: runtime.oidcKeys,
      audience: config.publicUrl,
      clock: systemClock
    });
    const appGitHub = createAppGitHub({
      baseUrl: config.githubApiUrl,
      appId: config.appId,
      privateKey: config.appPrivateKey,
      clock: systemClock
    });
    const app = createApp({
      config,
      logger,
      clock: systemClock,
      scheduler,
      oidc,
      appGitHub,
      installationGitHub: token => createInstallationGitHub({ baseUrl: config.githubApiUrl, token })
    });
    return app.fetch(request);
  }
};

const runtimeFor = (env: Env): Runtime => {
  const cached = runtimes.get(env);
  if (cached) {
    return cached;
  }
  const config = loadConfig(env);
  const jwksUrl = new URL(config.oidcJwksUrl);
  const runtime: Runtime = { config, oidcKeys: createRemoteJWKSet(jwksUrl) };
  runtimes.set(env, runtime);
  return runtime;
};
