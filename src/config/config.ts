import { z } from "zod";

/** Every problem found, reported together so a forker can fix them in one pass. */
export class ConfigError extends Error {
  constructor(readonly problems: readonly string[]) {
    const bullets = problems.map(problem => `- ${problem}`);
    super(`Invalid configuration:\n${bullets.join("\n")}`);
    this.name = "ConfigError";
  }
}

export type Config = z.output<typeof envSchema>;

const defaultGithubApiUrl = "https://api.github.com";
const defaultOidcJwksUrl = "https://token.actions.githubusercontent.com/.well-known/jwks";

const localHosts = new Set(["localhost", "127.0.0.1", "[::1]"]);

const httpUrl = z.url().refine(value => /^https?:\/\//i.test(value), "must be an http(s) URL");

const publicUrl = z
  .url()
  .refine(value => {
    const { protocol, hostname } = new URL(value);
    return protocol === "https:" || (protocol === "http:" && localHosts.has(hostname));
  }, "must be an https URL (http is only allowed for localhost)")
  .transform(value => value.replace(/\/+$/, ""));

const ownerList = z
  .string()
  .transform(value =>
    value
      .split(",")
      .map(owner => owner.trim().toLowerCase())
      .filter(owner => owner.length > 0)
  )
  .refine(owners => owners.length > 0, "must list at least one account or organisation");

const envSchema = z
  .object({
    APP_ID: z.string().regex(/^\d+$/, "must be the numeric GitHub App ID"),
    APP_PRIVATE_KEY: z
      .string()
      .refine(
        value => /-----BEGIN (RSA )?PRIVATE KEY-----/.test(value),
        "must be a PEM private key (PKCS#1 or PKCS#8)"
      ),
    WEBHOOK_SECRET: z.string().min(16, "must be at least 16 characters"),
    ALLOWED_OWNERS: ownerList,
    PUBLIC_URL: publicUrl,
    GITHUB_API_URL: httpUrl.default(defaultGithubApiUrl),
    OIDC_JWKS_URL: httpUrl.default(defaultOidcJwksUrl)
  })
  .transform(env => ({
    appId: env.APP_ID,
    appPrivateKey: env.APP_PRIVATE_KEY,
    webhookSecret: env.WEBHOOK_SECRET,
    /** Lower-cased logins of the accounts and organisations this deployment serves. */
    allowedOwners: env.ALLOWED_OWNERS,
    /** This Worker's own URL, without a trailing slash. Used as the OIDC audience and the broker address. */
    publicUrl: env.PUBLIC_URL,
    githubApiUrl: env.GITHUB_API_URL.replace(/\/+$/, ""),
    oidcJwksUrl: env.OIDC_JWKS_URL
  }));

const knownKeys = Object.keys(envSchema.in.shape);

/**
 * Parses the Worker's env bindings. Messages name the variable and the problem but never echo a value,
 * because several of them are secrets.
 */
export const loadConfig = (env: Record<string, unknown>): Config => {
  const input: Record<string, unknown> = {};
  for (const key of knownKeys) {
    const value = env[key];
    // An empty binding is treated as unset, so defaults apply and "required" is reported.
    input[key] = value === "" ? undefined : value;
  }

  const result = envSchema.safeParse(input);
  if (result.success) {
    return result.data;
  }

  const problems = result.error.issues.map(issue => {
    const name = String(issue.path[0] ?? "(config)");
    return input[name] === undefined ? `${name}: is required` : `${name}: ${issue.message}`;
  });
  throw new ConfigError(problems);
};
