import type { PullRequest, RepoRef } from "../github/github";
import type { PackageManager } from "../package-managers/package-manager";
import { syncBranch } from "../workflow/branch-names";
import { normaliseWorkflow } from "../workflow/normalise-workflow";
import { renderWorkflow, type RenderSettings } from "../workflow/render-workflow";
import { shortHash } from "../workflow/short-hash";
import { isSuperseded, syncPullRequestText, type SyncChange } from "./sync-pr-text";

/**
 * Deciding whether a repo's pipeline needs a pull request, in two steps with a read of the repo's sync history
 * between them, because most repos need nothing and should not pay for the history:
 *
 *   planSync    what should the pipeline be, and is it? Needs only the repo's files.
 *   decideSync  given what has happened before, should a pull request be opened for that change?
 *
 * Pipeline changes are only ever proposed, never merged. The branch of a proposal is named after the version it
 * proposes, so that a version a person has declined (by closing its pull request) can be recognised through the
 * API alone and never proposed again.
 */

export interface RepoFacts {
  repo: RepoRef;
  archived: boolean;
  fork: boolean;
  /** The managers whose lockfiles are at the repo root. */
  managers: readonly PackageManager[];
  /** The pipeline file on the default branch, or null when it is absent. */
  currentContent: string | null;
  /** What the generated pipeline needs to know about the repo. */
  render: RenderSettings;
}

export type SyncPlan =
  | { kind: "skip"; reason: string }
  | {
      kind: "change";
      change: SyncChange;
      /** The branch this version of the change lives on. */
      branch: string;
      /** The file's new content, or null when the change removes it. */
      content: string | null;
      managers: readonly PackageManager[];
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
      content: string | null;
      title: string;
      body: string;
      commitMessage: string;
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

  if (facts.managers.length === 0) {
    if (facts.currentContent === null) {
      return { kind: "skip", reason: "there is no supported lockfile and no pipeline" };
    }
    return {
      kind: "change",
      change: "remove",
      branch: removalBranch(),
      content: null,
      managers: facts.managers
    };
  }

  const desired = renderWorkflow(facts.managers, facts.render);
  const desiredForm = normaliseWorkflow(desired);
  const hash = shortHash(desiredForm);
  const branch = syncBranch(hash);

  if (facts.currentContent === null) {
    return { kind: "change", change: "create", branch, content: desired, managers: facts.managers };
  }
  if (sameMeaning(facts.currentContent, desiredForm)) {
    return { kind: "skip", reason: "the pipeline is up to date" };
  }
  return { kind: "change", change: "update", branch, content: desired, managers: facts.managers };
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

  const text = syncPullRequestText(plan.change, plan.managers);
  const supersede = history.openSyncPullRequests
    .filter(pr => pr.headRef !== plan.branch)
    .map(pr => ({ number: pr.number, title: pr.title }));
  return {
    kind: "open",
    change: plan.change,
    branch: plan.branch,
    content: plan.content,
    title: text.title,
    body: text.body,
    commitMessage: text.commitMessage,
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
