import { describe, expect, it } from "bun:test";
import { ConfigError, loadConfig } from "./config";

describe("loadConfig", () => {
  describe("with a valid environment", () => {
    it("returns a typed config", () => {
      const env = validEnv();

      const config = loadConfig(env);

      expect(config).toEqual({
        appId: "12345",
        appPrivateKey: pem,
        webhookSecret: "0123456789abcdef",
        allowedOwners: ["me"],
        publicUrl: "https://audit-fix.example.workers.dev",
        githubApiUrl: "https://api.github.com",
        oidcJwksUrl: "https://token.actions.githubusercontent.com/.well-known/jwks"
      });
    });

    it("accepts an RSA (PKCS#1) private key header", () => {
      const env = validEnv({ APP_PRIVATE_KEY: "-----BEGIN RSA PRIVATE KEY-----\nabc" });

      const config = loadConfig(env);

      expect(config.appPrivateKey).toContain("BEGIN RSA PRIVATE KEY");
    });

    it("ignores unrelated bindings", () => {
      const env = validEnv({ SOMETHING_ELSE: 1 });

      expect(() => loadConfig(env)).not.toThrow();
    });
  });

  describe("ALLOWED_OWNERS", () => {
    it("splits on commas, trims and lower-cases", () => {
      const env = validEnv({ ALLOWED_OWNERS: " Me, My-Org ,," });

      const config = loadConfig(env);

      expect(config.allowedOwners).toEqual(["me", "my-org"]);
    });

    it("rejects a list with no owners", () => {
      const env = validEnv({ ALLOWED_OWNERS: " , " });

      const problems = problemsFor(env);

      expect(problems).toEqual(["ALLOWED_OWNERS: must list at least one account or organisation"]);
    });
  });

  describe("PUBLIC_URL", () => {
    it("removes trailing slashes", () => {
      const env = validEnv({ PUBLIC_URL: "https://a.example.com//" });

      const config = loadConfig(env);

      expect(config.publicUrl).toBe("https://a.example.com");
    });

    it("allows http for localhost", () => {
      const env = validEnv({ PUBLIC_URL: "http://localhost:8787" });

      const config = loadConfig(env);

      expect(config.publicUrl).toBe("http://localhost:8787");
    });

    it("rejects http for any other host", () => {
      const env = validEnv({ PUBLIC_URL: "http://audit-fix.example.com" });

      const problems = problemsFor(env);

      expect(problems).toEqual([
        "PUBLIC_URL: must be an https URL (http is only allowed for localhost)"
      ]);
    });

    it("rejects non-http schemes", () => {
      const env = validEnv({ PUBLIC_URL: "ftp://example.com" });

      const problems = problemsFor(env);

      expect(problems).toHaveLength(1);
    });
  });

  describe("optional overrides", () => {
    it("uses GITHUB_API_URL and OIDC_JWKS_URL when given", () => {
      const env = validEnv({
        GITHUB_API_URL: "http://localhost:9999/",
        OIDC_JWKS_URL: "http://localhost:9998/jwks"
      });

      const config = loadConfig(env);

      expect(config.githubApiUrl).toBe("http://localhost:9999");
      expect(config.oidcJwksUrl).toBe("http://localhost:9998/jwks");
    });

    it("treats empty bindings as unset", () => {
      const env = validEnv({ GITHUB_API_URL: "" });

      const config = loadConfig(env);

      expect(config.githubApiUrl).toBe("https://api.github.com");
    });
  });

  describe("when the environment is invalid", () => {
    it("reports every missing variable at once", () => {
      const problems = problemsFor({});

      expect(problems).toEqual([
        "APP_ID: is required",
        "APP_PRIVATE_KEY: is required",
        "WEBHOOK_SECRET: is required",
        "ALLOWED_OWNERS: is required",
        "PUBLIC_URL: is required"
      ]);
    });

    it("treats an empty required variable as missing", () => {
      const env = validEnv({ APP_ID: "" });

      const problems = problemsFor(env);

      expect(problems).toEqual(["APP_ID: is required"]);
    });

    it("explains a bad APP_ID", () => {
      const env = validEnv({ APP_ID: "abc" });

      const problems = problemsFor(env);

      expect(problems).toEqual(["APP_ID: must be the numeric GitHub App ID"]);
    });

    it("explains a key that is not a PEM", () => {
      const env = validEnv({ APP_PRIVATE_KEY: "not a key" });

      const problems = problemsFor(env);

      expect(problems).toEqual(["APP_PRIVATE_KEY: must be a PEM private key (PKCS#1 or PKCS#8)"]);
    });

    it("never echoes secret values in the error", () => {
      const env = validEnv({
        WEBHOOK_SECRET: "too-short",
        APP_PRIVATE_KEY: "super-secret-not-a-pem"
      });

      const error = errorFor(env);

      expect(error.message).toContain("WEBHOOK_SECRET");
      expect(error.message).not.toContain("too-short");
      expect(error.message).not.toContain("super-secret-not-a-pem");
    });
  });
});

const pem = "-----BEGIN PRIVATE KEY-----\nabc\n-----END PRIVATE KEY-----";

const validEnv = (overrides: Record<string, unknown> = {}): Record<string, unknown> => ({
  APP_ID: "12345",
  APP_PRIVATE_KEY: pem,
  WEBHOOK_SECRET: "0123456789abcdef",
  ALLOWED_OWNERS: "me",
  PUBLIC_URL: "https://audit-fix.example.workers.dev",
  ...overrides
});

const errorFor = (env: Record<string, unknown>): ConfigError => {
  try {
    loadConfig(env);
  } catch (error) {
    if (error instanceof ConfigError) {
      return error;
    }
    throw error;
  }
  throw new Error("expected loadConfig to throw");
};

const problemsFor = (env: Record<string, unknown>): readonly string[] => {
  const error = errorFor(env);
  return error.problems;
};
