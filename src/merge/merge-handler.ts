import type { Config } from "../config/config";
import { isAllowedOwner } from "../config/is-allowed-owner";
import {
  GitHubError,
  type AppGitHub,
  type InstallationGitHub,
  type PullRequest
} from "../github/github";
import { installationClientFor } from "../github/installation-access";
import type { Logger } from "../platform/logger";
import type { CheckActivity } from "../webhooks/events";
import { packageManagerOfBranch } from "../workflow/branch-names";
import { decideMerge } from "./decide-merge";

/**
 * Merges audit-fix pull requests once everything on their head commit is green. Any of the three events that can
 * mean "something finished" arrives here, and each can arrive more than once, so the handler re-reads the world
 * every time and decides afresh: a repeat finds the pull request already merged and does nothing.
 */

export interface MergeDeps {
  config: Pick<Config, "allowedOwners">;
  logger: Logger;
  appGitHub: AppGitHub;
  installationGitHub: (token: string) => InstallationGitHub;
}

/** Merging needs to write contents; deciding needs to read pull requests, checks and statuses. */
const permissions = {
  contents: "write",
  pull_requests: "write",
  checks: "read",
  statuses: "read"
} as const;

/** Statuses GitHub uses to say "not now, and do not retry this one": a rule or a race, not a fault. */
const refusals: readonly number[] = [405, 409, 422];

export const handleChecks = async (activity: CheckActivity, deps: MergeDeps): Promise<void> => {
  const logger = deps.logger.child({
    repository: activity.repo,
    sha: activity.sha,
    source: activity.source
  });

  const branches = activity.branches.filter(branch => packageManagerOfBranch(branch) !== undefined);
  if (branches.length === 0) {
    logger.debug("checks ignored", { reason: "the commit heads no audit-fix branch" });
    return;
  }
  if (activity.installationId === null) {
    logger.warn("checks ignored", { reason: "the delivery has no installation" });
    return;
  }

  if (!isAllowedOwner(activity.repo, deps.config.allowedOwners)) {
    logger.warn("checks ignored", { reason: "the repository's owner is not allowed" });
    return;
  }

  const app = await deps.appGitHub.getApp();
  const github = await installationClientFor(
    deps,
    activity.installationId,
    activity.repo,
    permissions
  );
  const settings = await github.getRepoSettings(activity.repo);

  for (const branch of branches) {
    const open = await github.findPullRequests(activity.repo, { state: "open", head: branch });
    if (open.length === 0) {
      logger.info("not merged", { branch, reason: "no pull request is open for the branch" });
      continue;
    }
    for (const pullRequest of open) {
      await considerMerging(pullRequest, {
        activity,
        github,
        logger: logger.child({ branch, pullRequest: pullRequest.number }),
        botLogin: app.botLogin,
        defaultBranch: settings.defaultBranch,
        allowedMergeMethods: settings.allowedMergeMethods
      });
    }
  }
};

interface Context {
  activity: CheckActivity;
  github: InstallationGitHub;
  logger: Logger;
  botLogin: string;
  defaultBranch: string;
  allowedMergeMethods: Parameters<typeof decideMerge>[0]["allowedMergeMethods"];
}

const considerMerging = async (pullRequest: PullRequest, context: Context): Promise<void> => {
  const { activity, github, logger } = context;
  const changedFiles = await github.listPullRequestFiles(activity.repo, pullRequest.number);
  const checkRuns = await github.listCheckRuns(activity.repo, pullRequest.headSha);
  const combinedStatus = await github.getCombinedStatus(activity.repo, pullRequest.headSha);

  const decision = decideMerge({
    eventSha: activity.sha,
    botLogin: context.botLogin,
    defaultBranch: context.defaultBranch,
    allowedMergeMethods: context.allowedMergeMethods,
    pullRequest,
    changedFiles,
    checkRuns,
    combinedStatus
  });
  if (decision.kind === "skip") {
    logger.info("not merged", { reason: decision.reason });
    return;
  }

  try {
    await github.mergePullRequest(activity.repo, pullRequest.number, {
      sha: decision.sha,
      method: decision.method
    });
  } catch (error) {
    // Required reviews, branch protection, a conflict, or a head that moved since we looked. Leave it for a
    // person (or the next event) rather than retrying in a loop.
    if (error instanceof GitHubError && refusals.includes(error.status)) {
      logger.info("not merged", { reason: `GitHub refused: ${error.status} ${error.message}` });
      return;
    }
    throw error;
  }
  logger.info("merged", { method: decision.method });

  try {
    await github.deleteBranch(activity.repo, pullRequest.headRef);
  } catch (error) {
    // The merge is done; a branch left behind is only untidy, and the next run force-pushes over it anyway.
    const message = error instanceof Error ? error.message : String(error);
    logger.warn("branch not deleted", { error: message });
  }
};
