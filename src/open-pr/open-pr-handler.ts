import type { Config } from "../config/config";
import { isAllowedOwner } from "../config/is-allowed-owner";
import { GitHubError, type AppGitHub, type InstallationGitHub } from "../github/github";
import { installationClientFor } from "../github/installation-access";
import type { Logger } from "../platform/logger";
import type { PushActivity } from "../webhooks/events";
import { decideOpenPr, screenBranch, screenSender } from "./decide-open-pr";

/**
 * Turns the pipeline's pushed audit-fix branch into a pull request. The pipeline's own token can only write to
 * the repo's contents, so this is where the pull request is created, with a token that can do that and no more.
 */

export interface OpenPrDeps {
  config: Pick<Config, "allowedOwners">;
  logger: Logger;
  appGitHub: AppGitHub;
  installationGitHub: (token: string) => InstallationGitHub;
}

/** What this handler's token may do: read the commit and the repo, and create the pull request. */
const permissions = { contents: "read", pull_requests: "write" } as const;

export const handlePush = async (push: PushActivity, deps: OpenPrDeps): Promise<void> => {
  const logger = deps.logger.child({ repository: push.repo, branch: push.branch });

  const branchScreen = screenBranch(push);
  if (branchScreen.kind === "skip") {
    logger.debug("push ignored", { reason: branchScreen.reason });
    return;
  }
  if (push.installationId === null) {
    logger.warn("push ignored", { reason: "the delivery has no installation" });
    return;
  }
  if (!isAllowedOwner(push.repo, deps.config.allowedOwners)) {
    logger.warn("push ignored", { reason: "the repository's owner is not allowed" });
    return;
  }

  const app = await deps.appGitHub.getApp();
  const senderScreen = screenSender(push, app.botLogin);
  if (senderScreen.kind === "skip") {
    logger.warn("push ignored", { reason: senderScreen.reason });
    return;
  }
  const branch = branchScreen.branch;

  const github = await installationClientFor(deps, push.installationId, push.repo, permissions);
  const settings = await github.getRepoSettings(push.repo);
  const openPullRequests = await github.findPullRequests(push.repo, {
    state: "open",
    head: branch
  });
  const commit = await github.getCommit(push.repo, push.sha);

  const decision = decideOpenPr({
    branch,
    defaultBranch: settings.defaultBranch,
    openPullRequests,
    commitMessage: commit.message
  });
  if (decision.kind === "skip") {
    logger.info("no pull request opened", { reason: decision.reason });
    return;
  }

  try {
    const created = await github.createPullRequest(push.repo, {
      title: decision.title,
      body: decision.body,
      head: decision.head,
      base: decision.base
    });
    logger.info("pull request opened", { number: created.number });
  } catch (error) {
    // GitHub refuses a duplicate, or a branch with nothing on it. Either way there is nothing more to do,
    // and the second of two simultaneous deliveries of the same push lands here.
    if (error instanceof GitHubError && error.status === 422) {
      logger.info("no pull request opened", { reason: `GitHub refused: ${error.message}` });
      return;
    }
    throw error;
  }
};
