import {
  SignJWT,
  createLocalJWKSet,
  exportJWK,
  generateKeyPair,
  type JSONWebKeySet,
  type JWTPayload
} from "jose";
import { nowSeconds, type Clock } from "../platform/clock";
import { githubOidcIssuer } from "./oidc";

/**
 * Test helper: stands in for GitHub's OIDC issuer. Tokens are really signed (RS256) with a key generated
 * here, and `keySet` can be handed to the real jose verifier, so verification code runs for real in tests.
 */

export { githubOidcIssuer };

export interface OidcTestIssuerOptions {
  clock: Clock;
  /** The audience tokens are minted for by default. Defaults to https://audit-fix.test. */
  audience?: string;
}

export interface MintOptions {
  /** Defaults to 300. */
  expiresInSeconds?: number;
  /** Leaves out the `exp` claim entirely, for testing that verifiers insist on one. */
  omitExpiry?: boolean;
}

/** Claim overrides. A claim set to undefined is removed. */
export type ClaimOverrides = Record<string, unknown>;

export interface OidcTestIssuer {
  readonly issuer: string;
  readonly audience: string;
  /** The public keys, as GitHub would serve them at its JWKS URL. */
  readonly jwks: JSONWebKeySet;
  /** A local key resolver for jose's verification functions. */
  readonly keySet: ReturnType<typeof createLocalJWKSet>;
  /** Mints a token for a scheduled run of the pipeline on the default branch of me/app. */
  mint(overrides?: ClaimOverrides, options?: MintOptions): Promise<string>;
  /** Same claims, signed with a key the verifier does not trust. */
  mintWithUntrustedKey(overrides?: ClaimOverrides, options?: MintOptions): Promise<string>;
}

const keyId = "test-oidc-key";

/**
 * RSA key generation is the slowest thing in the test suite, and these keys are immutable throwaways,
 * so one pair of each is generated per process and shared by every issuer. Only the clock is per issuer.
 */
let keys: Promise<{ trusted: CryptoKeyPair; untrusted: CryptoKeyPair }> | undefined;

export const createOidcTestIssuer = async (
  options: OidcTestIssuerOptions
): Promise<OidcTestIssuer> => {
  const audience = options.audience ?? "https://audit-fix.test";
  const { trusted, untrusted } = await sharedKeys();

  const publicJwk = await exportJWK(trusted.publicKey);
  const jwks: JSONWebKeySet = { keys: [{ ...publicJwk, kid: keyId, alg: "RS256", use: "sig" }] };
  const keySet = createLocalJWKSet(jwks);

  const sign = async (
    privateKey: CryptoKey,
    overrides: ClaimOverrides,
    mintOptions: MintOptions
  ): Promise<string> => {
    const issuedAt = nowSeconds(options.clock);
    const expiresIn = mintOptions.expiresInSeconds ?? 300;
    const claims = { ...defaultClaims(audience), ...overrides };
    const payload: JWTPayload = {};
    for (const [name, value] of Object.entries(claims)) {
      if (value !== undefined) {
        payload[name] = value;
      }
    }
    const builder = new SignJWT(payload)
      .setProtectedHeader({ alg: "RS256", kid: keyId })
      .setIssuedAt(issuedAt);
    if (mintOptions.omitExpiry !== true) {
      builder.setExpirationTime(issuedAt + expiresIn);
    }
    return builder.sign(privateKey);
  };

  return {
    issuer: githubOidcIssuer,
    audience,
    jwks,
    keySet,
    mint: (overrides = {}, mintOptions = {}) => sign(trusted.privateKey, overrides, mintOptions),
    mintWithUntrustedKey: (overrides = {}, mintOptions = {}) =>
      sign(untrusted.privateKey, overrides, mintOptions)
  };
};

const sharedKeys = (): Promise<{ trusted: CryptoKeyPair; untrusted: CryptoKeyPair }> => {
  keys ??= generateKeys();
  return keys;
};

const generateKeys = async (): Promise<{ trusted: CryptoKeyPair; untrusted: CryptoKeyPair }> => {
  const trusted = await generateKeyPair("RS256", { extractable: true });
  const untrusted = await generateKeyPair("RS256", { extractable: true });
  return { trusted, untrusted };
};

const defaultClaims = (audience: string): ClaimOverrides => ({
  iss: githubOidcIssuer,
  aud: audience,
  sub: "repo:me/app:ref:refs/heads/main",
  repository: "me/app",
  repository_owner: "me",
  event_name: "schedule",
  ref: "refs/heads/main",
  sha: "0123456789abcdef0123456789abcdef01234567",
  workflow_ref: "me/app/.github/workflows/audit-fix.yml@refs/heads/main",
  job_workflow_ref: "me/app/.github/workflows/audit-fix.yml@refs/heads/main"
});
