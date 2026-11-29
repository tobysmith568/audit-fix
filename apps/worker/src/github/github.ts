/*
 * The GitHub ports. Both are deliberately REST-shaped (one method per thing we ask GitHub for),
 * not domain-shaped, so that real logic lives in handlers where tests exercise it,
 * not inside an adapter that a fake would skip.
 */

/** "owner/name". */
export type RepoRef = `${string}/${string}`;

/** Any non-success response from GitHub, or a response we could not make sense of. */
export class GitHubError extends Error {
  constructor(
    readonly status: number,
    message: string
  ) {
    super(message);
    this.name = "GitHubError";
  }
}

export type MergeMethod = "squash" | "rebase" | "merge";

export interface RepoSettings {
  defaultBranch: string;
  archived: boolean;
  fork: boolean;
  /** In preference order: squash, rebase, merge. Only the methods the repo allows. */
  allowedMergeMethods: readonly MergeMethod[];
}

export interface FileListing {
  /** Paths from the repo root, files only (no directories or submodules), in no particular order. */
  paths: string[];
  /** True when GitHub gave only part of the repo's files because it has too many to list. */
  truncated: boolean;
}

export interface RepoFile {
  content: string;
  /** Blob SHA, needed to update or delete the file. */
  sha: string;
}

export interface Commit {
  sha: string;
  message: string;
  /** Null when the commit author is not linked to a GitHub account. */
  authorLogin: string | null;
}

export interface PullRequest {
  number: number;
  title: string;
  body: string;
  state: "open" | "closed";
  merged: boolean;
  draft: boolean;
  headRef: string;
  headSha: string;
  baseRef: string;
  authorLogin: string;
}

export interface CheckRun {
  name: string;
  status: "queued" | "in_progress" | "completed";
  /** Null until completed. Anything other than success, neutral or skipped should be treated as not green. */
  conclusion: string | null;
}

export interface CombinedStatus {
  state: "success" | "pending" | "failure";
  /** Zero means no commit statuses exist at all (and GitHub reports "pending"). */
  totalCount: number;
}

export interface PullRequestQuery {
  state: "open" | "closed" | "all";
  /** Exact head branch name. */
  head?: string;
  /** Head branch name prefix. Implementations may scan a bounded number of pages. */
  headPrefix?: string;
}

/**
 * Acts as a GitHub App installation: scoped to the repos that installation covers.
 * Mutations that GitHub can refuse (stale SHA, disallowed merge method) throw GitHubError.
 */
export interface InstallationGitHub {
  getRepoSettings(repo: RepoRef): Promise<RepoSettings>;
  /** Every file on a branch, at any depth. An empty repo has none. A branch that does not exist is a 404. */
  listFiles(repo: RepoRef, branch: string): Promise<FileListing>;
  /** Null when the file (or the ref) does not exist, or the path is a directory. */
  getFile(repo: RepoRef, path: string, ref?: string): Promise<RepoFile | null>;
  /** Creates or updates. Updating requires the current blob `sha`. */
  putFile(
    repo: RepoRef,
    input: { path: string; content: string; message: string; branch: string; sha?: string }
  ): Promise<{ commitSha: string }>;
  deleteFile(
    repo: RepoRef,
    input: { path: string; message: string; branch: string; sha: string }
  ): Promise<{ commitSha: string }>;
  getBranchSha(repo: RepoRef, branch: string): Promise<string | null>;
  createBranch(repo: RepoRef, branch: string, sha: string): Promise<void>;
  /** A no-op if the branch is already gone (GitHub may delete merged branches itself). */
  deleteBranch(repo: RepoRef, branch: string): Promise<void>;
  getCommit(repo: RepoRef, sha: string): Promise<Commit>;
  /** Up to `limit` of the newest commits on a branch, newest first. An empty repo has none. A branch that does not exist is a 404. */
  listCommits(repo: RepoRef, branch: string, limit: number): Promise<Commit[]>;
  createPullRequest(
    repo: RepoRef,
    input: { title: string; body: string; head: string; base: string }
  ): Promise<PullRequest>;
  /** Closes, optionally leaving a comment first. */
  closePullRequest(repo: RepoRef, number: number, comment?: string): Promise<void>;
  /** Changes only the title. The pull request's state, branches and description are left as they are. */
  updatePullRequestTitle(repo: RepoRef, number: number, title: string): Promise<void>;
  /** Newest first. */
  findPullRequests(repo: RepoRef, query: PullRequestQuery): Promise<PullRequest[]>;
  getPullRequest(repo: RepoRef, number: number): Promise<PullRequest>;
  /** Every path the PR touches, including the old path of a rename. */
  listPullRequestFiles(repo: RepoRef, number: number): Promise<string[]>;
  listCheckRuns(repo: RepoRef, sha: string): Promise<CheckRun[]>;
  getCombinedStatus(repo: RepoRef, sha: string): Promise<CombinedStatus>;
  /** `sha` must equal the PR's current head, otherwise GitHub refuses with 409. */
  mergePullRequest(
    repo: RepoRef,
    number: number,
    input: { sha: string; method: MergeMethod }
  ): Promise<void>;
}

export interface AppIdentity {
  slug: string;
  /** The login GitHub shows for actions the app takes, for example "my-app[bot]". */
  botLogin: string;
}

export interface InstallationToken {
  token: string;
  /** ISO 8601. */
  expiresAt: string;
}

/** Acts as the GitHub App itself (authenticated with a signed JWT). */
export interface AppGitHub {
  getApp(): Promise<AppIdentity>;
  /** Null when the app is not installed on the repo. */
  getInstallationForRepo(repo: RepoRef): Promise<{ installationId: number } | null>;
  /**
   * `repositories` are repo names (without the owner) within the installation's account. Left out, the token
   * covers every repo the installation does.
   */
  createInstallationToken(
    installationId: number,
    input: { repositories?: string[]; permissions: Record<string, "read" | "write"> }
  ): Promise<InstallationToken>;
  /** Every installation of the app, on any account. */
  listInstallations(): Promise<AppInstallation[]>;
  /** Every repo an installation covers. */
  listInstallationRepos(installationId: number): Promise<RepoRef[]>;
}

export interface AppInstallation {
  installationId: number;
  /** The login of the account the app is installed on. */
  account: string;
}

export const splitRepo = (repo: RepoRef): { owner: string; name: string } => {
  const index = repo.indexOf("/");
  return { owner: repo.slice(0, index), name: repo.slice(index + 1) };
};
