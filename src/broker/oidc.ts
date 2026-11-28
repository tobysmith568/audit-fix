import { jwtVerify, type JWTVerifyGetKey } from "jose";
import { z } from "zod";
import { nowSeconds, type Clock } from "../platform/clock";

/**
 * Verifying the OIDC token a workflow run presents to the broker. Signature, issuer, audience and expiry are
 * checked by the real jose verifier against the issuer's published keys; the claims are then validated with zod
 * so the rest of the broker works with trusted types.
 */

export const githubOidcIssuer = "https://token.actions.githubusercontent.com";

/** The claims the broker reads, all of which GitHub sets on every Actions token. */
const claimsSchema = z.object({
  repository: z.string(),
  repository_owner: z.string(),
  event_name: z.string(),
  job_workflow_ref: z.string(),
  ref: z.string().optional(),
  run_id: z.string().optional()
});

export type OidcClaims = z.output<typeof claimsSchema>;

/** The token is not acceptable. `reason` is safe to log, and never contains the token. */
export class OidcError extends Error {
  constructor(readonly reason: string) {
    super(`Invalid OIDC token: ${reason}`);
    this.name = "OidcError";
  }
}

export interface OidcVerifier {
  /** Resolves with the claims of a valid token, and rejects with an OidcError for any other. */
  verify(token: string): Promise<OidcClaims>;
}

export interface JoseOidcVerifierOptions {
  /** Resolves the issuer's signing keys: a remote JWKS in production, a local one in tests. */
  keys: JWTVerifyGetKey;
  /** The token must have been minted for this audience: the Worker's own public URL. */
  audience: string;
  clock: Clock;
}

export const createJoseOidcVerifier = (options: JoseOidcVerifierOptions): OidcVerifier => ({
  verify: async token => {
    const seconds = nowSeconds(options.clock);
    const currentDate = new Date(seconds * 1000);
    let payload: unknown;
    try {
      const verified = await jwtVerify(token, options.keys, {
        issuer: githubOidcIssuer,
        audience: options.audience,
        algorithms: ["RS256"],
        currentDate,
        requiredClaims: ["exp", "iat"]
      });
      payload = verified.payload;
    } catch (error) {
      const reason = describeJoseError(error);
      throw new OidcError(reason);
    }

    const claims = claimsSchema.safeParse(payload);
    if (!claims.success) {
      const names = claims.error.issues.map(issue => issue.path.join("."));
      throw new OidcError(`missing or malformed claims: ${names.join(", ")}`);
    }
    return claims.data;
  }
});

/** A short, stable description for the logs. The error's message is not used as it can quote token contents. */
const describeJoseError = (error: unknown): string => {
  const code = (error as { code?: unknown } | null)?.code;
  return typeof code === "string" ? code : "unverifiable";
};
