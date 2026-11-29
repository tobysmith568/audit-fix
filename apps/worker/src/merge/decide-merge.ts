import type { CheckRun, CombinedStatus, MergeMethod, PullRequest } from "../github/github";
import type { PackageManager } from "../package-managers/package-manager";
import { packageManagers } from "../package-managers/registry";
import { directoryOfTrackedFile } from "../targets/target";
import { isAuditFixBranch } from "../workflow/branch-names";
import { chooseMergeMethod } from "./choose-merge-method";

/*
 * Whether an audit-fix pull request should be merged now. Everything it needs has already been read, so this is
 * a plain function from facts to a decision, and a skip always says why. It is deliberately strict: anything
 * unexpected (a file we did not ask for, a check still running, a head that has moved) means "not yet" or "not
 * ours to merge", and a later event gets another chance.
 */

export interface MergeFacts {
  /** The commit the triggering event was about. */
  eventSha: string;
  /** The login our app's actions are attributed to, for example "my-app[bot]". */
  botLogin: string;
  defaultBranch: string;
  allowedMergeMethods: readonly MergeMethod[];
  pullRequest: PullRequest;
  /** Every path the pull request touches. */
  changedFiles: readonly string[];
  /** The check runs on the pull request's head commit. */
  checkRuns: readonly CheckRun[];
  combinedStatus: CombinedStatus;
}

export type MergeDecision =
  { kind: "merge"; sha: string; method: MergeMethod } | { kind: "skip"; reason: string };

/** Conclusions that do not stand in the way of a merge. */
const passingConclusions: readonly string[] = ["success", "neutral", "skipped"];

const workflowsDirectory = ".github/workflows/";

export const decideMerge = (facts: MergeFacts): MergeDecision => {
  const { pullRequest } = facts;

  if (pullRequest.state !== "open") {
    return skip(
      pullRequest.merged ? "the pull request is already merged" : "the pull request is closed"
    );
  }
  if (pullRequest.draft) {
    return skip("the pull request is a draft");
  }

  if (!isAuditFixBranch(pullRequest.headRef)) {
    return skip("the pull request is not from an audit-fix branch");
  }
  if (pullRequest.authorLogin !== facts.botLogin) {
    return skip(`the pull request was opened by ${pullRequest.authorLogin}, not ${facts.botLogin}`);
  }
  if (pullRequest.baseRef !== facts.defaultBranch) {
    return skip(`the pull request targets ${pullRequest.baseRef}, not the default branch`);
  }
  if (facts.eventSha !== pullRequest.headSha) {
    return skip("the event is for a commit that is no longer the head of the pull request");
  }

  if (facts.changedFiles.length === 0) {
    return skip("the pull request changes no files");
  }
  const pipelineFile = facts.changedFiles.find(file => file.startsWith(workflowsDirectory));
  if (pipelineFile !== undefined) {
    return skip(
      `the pull request changes ${pipelineFile}, and workflow changes are never auto-merged`
    );
  }
  // The files say which manager this is, and every one of them must be that manager's, in a single directory.
  const manager = packageManagers.find(candidate => ownsAll(candidate, facts.changedFiles));
  if (manager === undefined) {
    const reason = whyNoManagerOwns(facts.changedFiles);
    return skip(reason);
  }
  const directoryList = facts.changedFiles.map(file => directoryOfTrackedFile(manager, file));
  const directories = new Set(directoryList);
  if (directories.size > 1) {
    return skip("the pull request changes files in more than one directory");
  }

  if (facts.checkRuns.length === 0) {
    return skip("there are no check runs on the head commit");
  }
  const unfinished = facts.checkRuns.find(run => run.status !== "completed");
  if (unfinished !== undefined) {
    return skip(`the check ${unfinished.name} has not finished`);
  }
  const failed = facts.checkRuns.find(
    run => run.conclusion === null || !passingConclusions.includes(run.conclusion)
  );
  if (failed !== undefined) {
    return skip(`the check ${failed.name} concluded ${failed.conclusion ?? "with no result"}`);
  }
  // With no statuses at all GitHub still reports "pending", which is not a reason to wait.
  if (facts.combinedStatus.totalCount > 0 && facts.combinedStatus.state !== "success") {
    return skip(`the commit statuses are ${facts.combinedStatus.state}`);
  }

  const method = chooseMergeMethod(facts.allowedMergeMethods);
  if (method === null) {
    return skip("the repository allows no merge method we use");
  }
  return { kind: "merge", sha: pullRequest.headSha, method };
};

const skip = (reason: string): MergeDecision => ({ kind: "skip", reason });

const ownsAll = (manager: PackageManager, files: readonly string[]): boolean => {
  return files.every(file => directoryOfTrackedFile(manager, file) !== null);
};

const isAnyManagersFile = (file: string): boolean => {
  return packageManagers.some(manager => directoryOfTrackedFile(manager, file) !== null);
};

/** Either some file is no manager's at all, or the files are each some manager's but not all of one. */
const whyNoManagerOwns = (files: readonly string[]): string => {
  const stray = files.find(file => !isAnyManagersFile(file));
  if (stray === undefined) {
    return "the pull request changes the files of more than one package manager";
  }
  return `the pull request changes ${stray}, which is not one of the manager's own files`;
};
