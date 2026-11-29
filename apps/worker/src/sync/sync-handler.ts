import type { Config } from "../config/config";
import { isAllowedOwner } from "../config/is-allowed-owner";
import {
  GitHubError,
  type AppGitHub,
  type InstallationGitHub,
  type RepoRef
} from "../github/github";
import { installationClientFor } from "../github/installation-access";
import type { Logger } from "../platform/logger";
import { repoConfigPath } from "../repo-config/repo-config";
import { syncBranchPrefix } from "../workflow/branch-names";
import { staggeredCron } from "../workflow/cron";
import { pipelinePath } from "../workflow/pipeline-path";
import {
  decideSync,
  planSync,
  type RepoFacts,
  type SyncDecision,
  type SyncHistory
} from "./decide-sync";
import { isSuperseded, supersededTitlePrefix } from "./sync-pr-text";

/*
 * Brings one repo's pipeline into line with what would be generated for it, by proposing a pull request when it
 * is not. It proposes and never merges: whether the pipeline changes is always a person's decision, made by merging
 * or closing the pull request.
 *
 * Every step can be repeated. A repo that has already been handled is found to be in order, or to have a
 * pull request open for this very version, and nothing more happens; a run that stopped half way is picked up
 * from wherever it got to.
 */

export interface SyncDeps {
  config: Pick<Config, "allowedOwners" | "publicUrl">;
  logger: Logger;
  appGitHub: AppGitHub;
  installationGitHub: (token: string) => InstallationGitHub;
}

/** Writing under .github/workflows needs `workflows`, which no token a pipeline can obtain ever includes. */
const permissions = { contents: "write", pull_requests: "write", workflows: "write" } as const;

/** How many of a repo's latest commits say which style of commit message it uses. */
const recentCommitCount = 10;

/** The app's installation or the repo is not available to us: nothing to retry, so nothing to throw. */
const unavailable: readonly number[] = [403, 404, 422];

export const syncRepo = async (
  repo: RepoRef,
  installationId: number,
  deps: SyncDeps
): Promise<void> => {
  const logger = deps.logger.child({ repository: repo });

  if (!isAllowedOwner(repo, deps.config.allowedOwners)) {
    logger.warn("sync skipped", { reason: "the repository's owner is not allowed" });
    return;
  }

  let github: InstallationGitHub;
  try {
    github = await installationClientFor(deps, installationId, repo, permissions);
  } catch (error) {
    if (error instanceof GitHubError && unavailable.includes(error.status)) {
      logger.warn("sync skipped", {
        reason: `the app cannot act on the repository (${error.status})`
      });
      return;
    }
    throw error;
  }

  const settings = await github.getRepoSettings(repo);
  const listing = await github.listFiles(repo, settings.defaultBranch);
  const pipeline = await github.getFile(repo, pipelinePath);
  const config = await github.getFile(repo, repoConfigPath);

  const facts: RepoFacts = {
    repo,
    archived: settings.archived,
    fork: settings.fork,
    paths: listing.paths,
    truncated: listing.truncated,
    pipelineContent: pipeline?.content ?? null,
    configContent: config?.content ?? null,
    render: { brokerUrl: deps.config.publicUrl, cron: staggeredCron(repo) },
    recentCommits: null
  };
  let plan = planSync(facts);
  if (plan.kind === "needs-commits") {
    // Only a repo about to get its config file for the first time needs its commits read, so most never pay for it.
    const recentCommits = await github.listCommits(repo, settings.defaultBranch, recentCommitCount);
    plan = planSync({ ...facts, recentCommits });
  }
  if (plan.kind === "needs-commits") {
    throw new Error("The plan still needs the repo's commits after they were read");
  }
  if (plan.kind === "skip") {
    logger.info("sync skipped", { reason: plan.reason });
    return;
  }

  const open = await github.findPullRequests(repo, { state: "open", headPrefix: syncBranchPrefix });
  const query =
    plan.change === "create"
      ? ({ state: "all", headPrefix: syncBranchPrefix } as const)
      : ({ state: "all", head: plan.branch } as const);
  const pullRequests = await github.findPullRequests(repo, query);
  const history: SyncHistory = { pullRequests, openSyncPullRequests: open };

  const decision = decideSync(plan, history);
  if (decision.kind === "skip") {
    logger.info("sync skipped", { reason: decision.reason });
    return;
  }

  await propose(decision, {
    github,
    repo,
    defaultBranch: settings.defaultBranch,
    fileShas: { [pipelinePath]: pipeline?.sha, [repoConfigPath]: config?.sha },
    logger
  });
};

interface ProposeContext {
  github: InstallationGitHub;
  repo: RepoRef;
  defaultBranch: string;
  /** The blob SHA of each file the sync writes, as it is on the default branch, when it is there. */
  fileShas: Record<string, string | undefined>;
  logger: Logger;
}

const propose = async (
  decision: Extract<SyncDecision, { kind: "open" }>,
  context: ProposeContext
): Promise<void> => {
  const { github, repo, logger } = context;

  const baseSha = await github.getBranchSha(repo, context.defaultBranch);
  if (baseSha === null) {
    logger.warn("sync skipped", { reason: "the default branch does not exist yet" });
    return;
  }

  // The branch name is the version's name, so a branch already carrying it is left over from an earlier run: one
  // that stopped before opening its pull request, or a version that was merged and has since drifted again.
  // Neither has a pull request waiting (the decision would have said so), so it is rebuilt from the current base.
  // Another run may have opened one in the meantime, though, and its branch must not be pulled out from under it.
  const leftover = await github.getBranchSha(repo, decision.branch);
  if (leftover !== null) {
    const racing = await github.findPullRequests(repo, { state: "open", head: decision.branch });
    if (racing.length > 0) {
      logger.info("sync skipped", {
        reason: `pull request #${racing[0]?.number} already proposes this`
      });
      return;
    }
    await github.deleteBranch(repo, decision.branch);
  }
  try {
    await github.createBranch(repo, decision.branch, baseSha);
  } catch (error) {
    // Someone else (the same webhook delivered twice, or a sweep running at the same moment) got there first.
    if (error instanceof GitHubError && error.status === 422) {
      logger.info("sync skipped", { reason: "another run is already proposing this" });
      return;
    }
    throw error;
  }

  await writeFiles(decision, context);

  let created: { number: number };
  try {
    created = await github.createPullRequest(repo, {
      title: decision.title,
      body: decision.body,
      head: decision.branch,
      base: context.defaultBranch
    });
  } catch (error) {
    if (error instanceof GitHubError && error.status === 422) {
      logger.info("sync skipped", {
        reason: `GitHub refused to open the pull request: ${error.message}`
      });
      return;
    }
    throw error;
  }
  logger.info("sync pull request opened", { number: created.number, change: decision.change });

  for (const replaced of decision.supersede) {
    await supersede(replaced, created.number, context);
  }
};

const writeFiles = async (
  decision: Extract<SyncDecision, { kind: "open" }>,
  context: ProposeContext
): Promise<void> => {
  const { github, repo } = context;
  for (const file of decision.files) {
    const sha = context.fileShas[file.path];
    if (file.content === null) {
      if (sha === undefined) {
        throw new Error(`Cannot remove ${file.path}, which does not exist`);
      }
      await github.deleteFile(repo, {
        path: file.path,
        message: file.message,
        branch: decision.branch,
        sha
      });
      continue;
    }
    await github.putFile(repo, {
      path: file.path,
      content: file.content,
      message: file.message,
      branch: decision.branch,
      ...(sha === undefined ? {} : { sha })
    });
  }
};

/**
 * Retires an out-of-date proposal: marks its title, so it is never mistaken for one a person declined, and closes it
 * with a comment saying what replaced it. Failing at this is housekeeping going wrong, and must not undo the proposal
 * that replaced it.
 */
const supersede = async (
  replaced: { number: number; title: string },
  replacement: number,
  context: ProposeContext
): Promise<void> => {
  const { github, repo, logger } = context;
  try {
    if (!isSuperseded(replaced.title)) {
      await github.updatePullRequestTitle(
        repo,
        replaced.number,
        `${supersededTitlePrefix}${replaced.title}`
      );
    }
    await github.closePullRequest(
      repo,
      replaced.number,
      `Superseded by #${replacement}, which proposes the current version of the pipeline.`
    );
    logger.info("sync pull request superseded", { number: replaced.number, replacement });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    logger.warn("sync pull request not closed", { number: replaced.number, error: message });
  }
};
