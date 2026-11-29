import type { PullRequest, RepoRef } from "../github/github";
import { packageManagers } from "../package-managers/registry";
import { detectConventionalCommits, type CommitSample } from "../repo-config/detect-commit-style";
import { editRepoConfig, newRepoConfig } from "../repo-config/edit-repo-config";
import { parseRepoConfig, repoConfigPath } from "../repo-config/repo-config";
import { desiredTargets, recognised } from "../targets/desired-targets";
import { lockfilePath } from "../targets/target";
import { syncBranch } from "../workflow/branch-names";
import { normaliseWorkflow } from "../workflow/normalise-workflow";
import { pipelinePath } from "../workflow/pipeline-path";
import { renderWorkflow, type RenderSettings } from "../workflow/render-workflow";
import { shortHash } from "../workflow/short-hash";
import {
  isSuperseded,
  syncPullRequestText,
  type SyncChange,
  type SyncSummary
} from "./sync-pr-text";

/*
 * Deciding whether a repo needs a pull request to its pipeline or its config, in two steps with a read of the
 * repo's sync history between them, because most repos need nothing and should not pay for the history:
 *
 *   planSync    what should the pipeline and the config be, and are they? Needs only the repo's files.
 *   decideSync  given what has happened before, should a pull request be opened for that change?
 *
 * Changes are only ever proposed, never merged. The branch of a proposal is named after the version it proposes (the
 * pipeline, and the lockfiles to fix), so that a version a person has declined (by closing its pull request) can be
 * recognised through the API alone and never proposed again.
 */

export interface RepoFacts {
  repo: RepoRef;
  archived: boolean;
  fork: boolean;
  /** Every file on the default branch. */
  paths: readonly string[];
  /** True when GitHub could not list every file, so `paths` may be missing some. */
  truncated: boolean;
  /** The pipeline file on the default branch, or null when it is absent. */
  pipelineContent: string | null;
  /** The config file on the default branch, or null when it is absent. */
  configContent: string | null;
  /** What the generated pipeline needs to know about the repo. */
  render: RenderSettings;
  /**
   * The latest commits on the default branch, newest first, or null when they have not been read. They say which
   * style of commit message a repo uses, which matters only when the config file is about to be written for the
   * first time, so they are read only when `planSync` asks for them.
   */
  recentCommits: readonly CommitSample[] | null;
}

/** A file a proposal writes. A null content deletes the file. */
export interface PlannedFile {
  path: string;
  content: string | null;
  /** The message of the commit that writes it. */
  message: string;
}

export type SyncPlan =
  | { kind: "skip"; reason: string }
  /** A change is needed and writes the config for the first time, so the repo's recent commits are needed to plan it. */
  | { kind: "needs-commits" }
  | {
      kind: "change";
      change: SyncChange;
      /** The branch this version of the change lives on. */
      branch: string;
      /** The files that differ from the repo's, in the order they are written. */
      files: PlannedFile[];
      summary: SyncSummary;
    };

type SyncPullRequest = Pick<PullRequest, "number" | "title" | "headRef" | "state" | "merged">;

export interface SyncHistory {
  /**
   * For a change that creates the file, every sync pull request the repo has ever had, in any state, newest first.
   * For one that updates or removes it, the pull requests from the change's own branch, in any state.
   */
  pullRequests: readonly SyncPullRequest[];
  /** Every sync pull request that is open now, whatever it proposes. */
  openSyncPullRequests: readonly SyncPullRequest[];
}

export type SyncDecision =
  | { kind: "skip"; reason: string }
  | {
      kind: "open";
      change: SyncChange;
      branch: string;
      files: PlannedFile[];
      title: string;
      body: string;
      /** Open sync pull requests for other versions, which this one replaces. */
      supersede: { number: number; title: string }[];
    };

/** What removing the pipeline looks like to the branch naming, so every removal shares one branch. */
const removalVersion = "removed";

/** The branch every proposal to remove the pipeline uses. */
export const removalBranch = (): string => {
  const hash = shortHash(removalVersion);
  return syncBranch(hash);
};

export const planSync = (facts: RepoFacts): SyncPlan => {
  if (facts.archived) {
    return { kind: "skip", reason: "the repository is archived" };
  }
  if (facts.fork) {
    return { kind: "skip", reason: "the repository is a fork" };
  }
  if (facts.truncated) {
    return {
      kind: "skip",
      reason: "the repository has too many files for GitHub to list in full"
    };
  }

  const parsed = parseRepoConfig(facts.configContent);
  if (parsed.kind === "invalid") {
    return { kind: "skip", reason: parsed.reason };
  }
  const desired = desiredTargets({
    paths: facts.paths,
    listed: parsed.config.lockfiles,
    ignored: parsed.config.ignore
  });
  if (desired.kind === "skip") {
    return { kind: "skip", reason: desired.reason };
  }
  const lockfiles = desired.targets.map(lockfilePath);

  if (lockfiles.length === 0) {
    if (facts.pipelineContent === null) {
      return { kind: "skip", reason: "there is no supported lockfile and no pipeline" };
    }
    // No lockfiles means no config is written, so there is nothing to detect: the file's own setting, or its absence.
    const summary: SyncSummary = {
      change: "remove",
      pipeline: true,
      added: [],
      removed: [],
      lockfiles,
      conventionalCommits: parsed.config.conventionalCommits
    };
    const text = syncPullRequestText(summary);
    return {
      kind: "change",
      change: "remove",
      branch: removalBranch(),
      files: [{ path: pipelinePath, content: null, message: text.commitMessage }],
      summary
    };
  }

  const desiredPipeline = renderWorkflow(packageManagers, facts.render);
  const desiredForm = normaliseWorkflow(desiredPipeline);
  const pipelineChanged =
    facts.pipelineContent === null || !sameMeaning(facts.pipelineContent, desiredForm);

  const configured = recognised(parsed.config.lockfiles).map(lockfilePath);
  const added = lockfiles.filter(path => !configured.includes(path));
  const removed = configured.filter(path => !lockfiles.includes(path));
  const configChanged = added.length > 0 || removed.length > 0;

  if (!pipelineChanged && !configChanged) {
    return { kind: "skip", reason: "the pipeline and the config are up to date" };
  }

  // The config file's setting is the person's to choose and is never changed once the file exists. Only a repo
  // with no config yet has it chosen for it, from the commits it already has.
  const writingConfigFirst = facts.configContent === null;
  if (writingConfigFirst && facts.recentCommits === null) {
    return { kind: "needs-commits" };
  }
  const conventionalCommits = writingConfigFirst
    ? detectConventionalCommits(facts.recentCommits ?? [])
    : parsed.config.conventionalCommits;

  const change: SyncChange = facts.pipelineContent === null ? "create" : "update";
  const summary: SyncSummary = {
    change,
    pipeline: pipelineChanged,
    added,
    removed,
    lockfiles,
    conventionalCommits
  };
  const text = syncPullRequestText(summary);
  const files: PlannedFile[] = [];
  if (pipelineChanged) {
    files.push({ path: pipelinePath, content: desiredPipeline, message: text.commitMessage });
  }
  if (configChanged) {
    const content =
      facts.configContent === null
        ? newRepoConfig(lockfiles, conventionalCommits)
        : editRepoConfig(facts.configContent, { add: added, remove: removed });
    files.push({ path: repoConfigPath, content, message: text.configCommitMessage });
  }

  const version = `${desiredForm}\n---\n${[...lockfiles].sort().join("\n")}`;
  const versionHash = shortHash(version);
  const branch = syncBranch(versionHash);
  return { kind: "change", change, branch, files, summary };
};

export const decideSync = (
  plan: Extract<SyncPlan, { kind: "change" }>,
  history: SyncHistory
): SyncDecision => {
  // A proposal that audit-fix itself closed, because a newer one replaced it, says nothing about what a person wants.
  const considered: SyncHistory = {
    ...history,
    pullRequests: history.pullRequests.filter(pr => !isSuperseded(pr.title))
  };
  const blocked =
    plan.change === "create" ? blockedCreate(plan.branch, considered) : blockedVersion(considered);
  if (blocked !== null) {
    return { kind: "skip", reason: blocked };
  }

  const text = syncPullRequestText(plan.summary);
  const supersede = history.openSyncPullRequests
    .filter(pr => pr.headRef !== plan.branch)
    .map(pr => ({ number: pr.number, title: pr.title }));
  return {
    kind: "open",
    change: plan.change,
    branch: plan.branch,
    files: plan.files,
    title: text.title,
    body: text.body,
    supersede
  };
};

/**
 * With no pipeline in the repo, a sync pull request that has ever been closed or merged means a person decided about
 * it: closing declines the pipeline, and merging then deleting the file opts out. Either way it stays off.
 * The one exception is a pipeline that audit-fix itself removed because the lockfiles had gone: that resets the
 * slate, so lockfiles that come back get the pipeline back.
 */
const blockedCreate = (branch: string, history: SyncHistory): string | null => {
  const sameVersionOpen = history.pullRequests.find(
    pr => pr.state === "open" && pr.headRef === branch
  );
  if (sameVersionOpen) {
    return `pull request #${sameVersionOpen.number} already proposes this`;
  }
  const latestClosed = history.pullRequests.find(pr => pr.state === "closed");
  if (latestClosed === undefined) {
    return null;
  }
  if (latestClosed.merged && latestClosed.headRef === removalBranch()) {
    return null;
  }
  const how = latestClosed.merged ? "merged and the pipeline later deleted" : "closed";
  return `pull request #${latestClosed.number} was ${how}, so the pipeline stays off`;
};

/** A version already open is already proposed, and one that was closed unmerged was declined. One merged was accepted. */
const blockedVersion = (history: SyncHistory): string | null => {
  const open = history.pullRequests.find(pr => pr.state === "open");
  if (open) {
    return `pull request #${open.number} already proposes this`;
  }
  const declined = history.pullRequests.find(pr => pr.state === "closed" && !pr.merged);
  if (declined) {
    return `pull request #${declined.number} proposed this and was closed, which declines it`;
  }
  return null;
};

/** A file we cannot read as YAML is certainly not what we would generate. */
const sameMeaning = (currentContent: string, desiredForm: string): boolean => {
  try {
    return normaliseWorkflow(currentContent) === desiredForm;
  } catch {
    return false;
  }
};
