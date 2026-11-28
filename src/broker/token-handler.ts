import type { Config } from "../config/config";
import { GitHubError, splitRepo, type AppGitHub, type InstallationGitHub } from "../github/github";
import type { Logger } from "../platform/logger";
import { checkClaims, checkWorkflowRef } from "./check-claims";
import { OidcError, type OidcClaims, type OidcVerifier } from "./oidc";

/**
 * POST /token: exchanges the OIDC token of a pipeline run for a short-lived installation token that can only
 * write to the one repo the run belongs to. This is the only place the app's credentials are exercised on behalf
 * of a caller, so each step either narrows what the caller gets or refuses.
 */

export interface TokenHandlerDeps {
  config: Pick<Config, "allowedOwners">;
  logger: Logger;
  oidc: OidcVerifier;
  appGitHub: AppGitHub;
  /** Builds a client that acts with the given installation token. */
  installationGitHub: (token: string) => InstallationGitHub;
}

export const handleTokenRequest = async (
  request: Request,
  deps: TokenHandlerDeps
): Promise<Response> => {
  const bearer = bearerToken(request);
  if (bearer === null) {
    deps.logger.warn("token request refused", { reason: "no bearer token" });
    return refuse(401, "A bearer token is required");
  }

  let claims: OidcClaims;
  try {
    claims = await deps.oidc.verify(bearer);
  } catch (error) {
    if (error instanceof OidcError) {
      deps.logger.warn("token request refused", { reason: error.reason });
      return refuse(401, "The token could not be verified");
    }
    throw error;
  }

  const logger = deps.logger.child({ repository: claims.repository, runId: claims.run_id });
  try {
    return await exchange(claims, deps, logger);
  } catch (error) {
    if (error instanceof GitHubError) {
      logger.error("token request failed at GitHub", {
        status: error.status,
        error: error.message
      });
      return refuse(502, "GitHub could not issue a token");
    }
    throw error;
  }
};

const exchange = async (
  claims: OidcClaims,
  deps: TokenHandlerDeps,
  logger: Logger
): Promise<Response> => {
  const who = checkClaims(claims, { allowedOwners: deps.config.allowedOwners });
  if (who.kind === "reject") {
    logger.warn("token request refused", { reason: who.reason });
    return refuse(403, `Not permitted: ${who.reason}`);
  }
  const repo = who.repo;
  const { name } = splitRepo(repo);

  const installation = await deps.appGitHub.getInstallationForRepo(repo);
  if (installation === null) {
    logger.warn("token request refused", { reason: "the app is not installed on the repository" });
    return refuse(403, "Not permitted: the app is not installed on this repository");
  }

  // The default branch is not in the OIDC token, so it is read with a token that can do nothing but read
  // repository metadata. It is discarded here and never returned.
  const lookup = await deps.appGitHub.createInstallationToken(installation.installationId, {
    repositories: [name],
    permissions: { metadata: "read" }
  });
  const settings = await deps.installationGitHub(lookup.token).getRepoSettings(repo);

  const where = checkWorkflowRef(claims, settings.defaultBranch);
  if (where.kind === "reject") {
    logger.warn("token request refused", { reason: where.reason });
    return refuse(403, `Not permitted: ${where.reason}`);
  }

  const issued = await deps.appGitHub.createInstallationToken(installation.installationId, {
    repositories: [name],
    permissions: { contents: "write" }
  });
  logger.info("token issued", { expiresAt: issued.expiresAt });

  return Response.json(
    { token: issued.token, expires_at: issued.expiresAt },
    { headers: { "cache-control": "no-store" } }
  );
};

const bearerToken = (request: Request): string | null => {
  const header = request.headers.get("authorization") ?? "";
  const match = /^Bearer +(\S+)$/i.exec(header);
  return match?.[1] ?? null;
};

const refuse = (status: number, message: string): Response => {
  return Response.json({ error: message }, { status, headers: { "cache-control": "no-store" } });
};
