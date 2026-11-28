import type { RepoRef } from "../github/github";
import { pipelinePath } from "../workflow/pipeline-path";
import type { OidcClaims } from "./oidc";

/**
 * Pure decisions about a verified OIDC token: is this run one we are willing to hand a token to?
 * The checks are in two parts because the second needs the repo's default branch, which costs a GitHub call,
 * and that call should only be made for a run that has already passed everything that does not need it.
 */

export type ClaimsDecision = { kind: "allow"; repo: RepoRef } | { kind: "reject"; reason: string };

export interface ClaimsContext {
  /** Lower-cased logins of the accounts and organisations this deployment serves. */
  allowedOwners: readonly string[];
}

/** Runs that the pipeline's own triggers can produce. Anything else (a push, a pull request) is not ours. */
const allowedEvents: readonly string[] = ["schedule", "workflow_dispatch"];

const repoPattern = /^([\w.-]+)\/([\w.-]+)$/;

/** Who is asking, for which repo, and why the run happened. */
export const checkClaims = (claims: OidcClaims, context: ClaimsContext): ClaimsDecision => {
  const match = repoPattern.exec(claims.repository);
  if (!match) {
    return reject("the repository claim is not owner/name");
  }
  const owner = (match[1] ?? "").toLowerCase();

  // The owner is read from the repository itself, because that is the repo a token would be minted for.
  if (owner !== claims.repository_owner.toLowerCase()) {
    return reject("the repository does not belong to the repository owner claim");
  }
  if (!context.allowedOwners.includes(owner)) {
    return reject(`the owner ${owner} is not allowed`);
  }
  if (!allowedEvents.includes(claims.event_name)) {
    return reject(`the event ${claims.event_name} is not schedule or workflow_dispatch`);
  }

  return { kind: "allow", repo: claims.repository as RepoRef };
};

/**
 * The run must be executing the pipeline file as it exists on the default branch, never a workflow on a
 * pull request or any other branch, because that is the only version a maintainer has reviewed and merged.
 */
export const checkWorkflowRef = (claims: OidcClaims, defaultBranch: string): ClaimsDecision => {
  const expected = `${claims.repository}/${pipelinePath}@refs/heads/${defaultBranch}`;
  if (claims.job_workflow_ref !== expected) {
    return reject("the job is not the pipeline file on the default branch");
  }
  return { kind: "allow", repo: claims.repository as RepoRef };
};

const reject = (reason: string): ClaimsDecision => ({ kind: "reject", reason });
