import type { Hono } from "hono";
import { exportPKCS8, generateKeyPair } from "jose";
import { createApp } from "../app";
import { createOidcTestIssuer, type OidcTestIssuer } from "../broker/mint-oidc";
import { loadConfig, type Config } from "../config/config";
import { FakeGitHub } from "../github/fake-github";
import { FakeClock } from "../platform/fake-clock";
import { ImmediateScheduler } from "../platform/immediate-scheduler";
import { MemoryLogger } from "../platform/memory-logger";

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
  /** Sends a GET (or the given init) to a path on the app's public URL. */
  request(path: string, init?: RequestInit): Promise<Response>;
  /** Sends a prepared request, for example from signedWebhook. */
  send(request: Request): Promise<Response>;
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
  const app = createApp({ config, logger, clock, scheduler });

  return {
    app,
    config,
    env,
    github,
    logger,
    clock,
    scheduler,
    oidc,
    request: async (path, init) => app.request(`${config.publicUrl}${path}`, init),
    send: async request => app.request(request),
    drain: () => scheduler.drain()
  };
};

/** A complete, valid set of bindings, with a freshly generated app private key. */
export const testEnv = async (
  overrides: Record<string, string> = {}
): Promise<Record<string, string>> => {
  const appPrivateKey = await sharedAppPrivateKey();
  return {
    APP_ID: "12345",
    APP_PRIVATE_KEY: appPrivateKey,
    WEBHOOK_SECRET: "test-webhook-secret-0123456789",
    ALLOWED_OWNERS: "me",
    PUBLIC_URL: "https://audit-fix.test",
    ...overrides
  };
};

/** Generated once per process: RSA key generation is slow, and the key is a stateless throwaway. */
let appPrivateKey: Promise<string> | undefined;

const sharedAppPrivateKey = (): Promise<string> => {
  appPrivateKey ??= generateAppPrivateKey();
  return appPrivateKey;
};

const generateAppPrivateKey = async (): Promise<string> => {
  const { privateKey } = await generateKeyPair("RS256", { extractable: true });
  return exportPKCS8(privateKey);
};
