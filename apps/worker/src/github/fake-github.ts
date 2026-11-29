import { createHash } from "node:crypto";
import {
  GitHubError,
  splitRepo,
  type AppGitHub,
  type AppIdentity,
  type AppInstallation,
  type CheckRun,
  type CombinedStatus,
  type Commit,
  type FileListing,
  type InstallationGitHub,
  type InstallationToken,
  type MergeMethod,
  type PullRequest,
  type PullRequestQuery,
  type RepoFile,
  type RepoRef,
  type RepoSettings
} from "./github";

/*
 * A stateful, in-memory GitHub that implements both ports.
 *
 * It enforces the GitHub behaviours our handlers depend on, so wrong code fails in tests:
 * stale-SHA merges are refused with 409, merge methods the repo disallows with 405,
 * duplicate PRs and PRs with no changes with 422, file updates without the current blob SHA with 422.
 *
 * Setup goes through `repo(...)` and the `seed*` methods. Setup does not count as calls and cannot be made to fail;
 * only the port methods are recorded in `calls` and affected by `failNext`.
 */

type PortMethod = keyof AppGitHub | keyof InstallationGitHub;

export interface RecordedCall {
  method: string;
  args: unknown[];
}

export interface IssuedToken {
  installationId: number;
  token: string;
  repositories: string[];
  permissions: Record<string, "read" | "write">;
  expiresAt: string;
}

export type FakeCheckOutcome =
  "success" | "failure" | "neutral" | "skipped" | "cancelled" | "timed_out" | "pending" | "queued";

export type FakeStatusState = "success" | "pending" | "failure";

export interface FakeGitHubOptions {
  /** Defaults to "audit-fix-test", making the bot login "audit-fix-test[bot]". */
  appSlug?: string;
  /** Used for token expiry. Defaults to Date.now. */
  now?: () => number;
}

export interface FakeRepoOptions {
  files?: Record<string, string>;
  defaultBranch?: string;
  archived?: boolean;
  fork?: boolean;
  /** Defaults to all three. */
  mergeMethods?: MergeMethod[];
}

export interface FakePullRequestOptions {
  branch: string;
  /** Changes on the branch relative to the base. A null value deletes the file. Defaults to one new file. */
  files?: Record<string, string | null>;
  base?: string;
  title?: string;
  body?: string;
  /** Defaults to the app's bot login. */
  authorLogin?: string;
  draft?: boolean;
  /** Check runs to attach to the head commit. */
  checks?: FakeCheckOutcome[];
  /** Commit statuses to attach to the head commit. */
  statuses?: FakeStatusState[];
}

interface FakeCommit {
  sha: string;
  message: string;
  authorLogin: string | null;
  /** The commit this one was made on top of. Null for a repo's first commit. */
  parent: string | null;
  files: ReadonlyMap<string, string>;
}

interface FakePullRequest {
  number: number;
  title: string;
  body: string;
  state: "open" | "closed";
  merged: boolean;
  draft: boolean;
  headRef: string;
  /** Used once the branch is gone (for example after a merge deleted it). */
  lastHeadSha: string;
  baseRef: string;
  authorLogin: string;
  comments: string[];
}

interface FakeRepo {
  name: RepoRef;
  defaultBranch: string;
  archived: boolean;
  fork: boolean;
  mergeMethods: Set<MergeMethod>;
  commits: Map<string, FakeCommit>;
  branches: Map<string, string>;
  pullRequests: FakePullRequest[];
  checkRuns: Map<string, CheckRun[]>;
  statuses: Map<string, FakeStatusState[]>;
}

interface FakeInstallation {
  id: number;
  account: string;
  /** Undefined means every repo of the account. */
  repos: Set<RepoRef> | undefined;
}

const mergeMethodOrder: readonly MergeMethod[] = ["squash", "rebase", "merge"];

export class FakeGitHub implements AppGitHub, InstallationGitHub {
  readonly calls: RecordedCall[] = [];
  readonly issuedTokens: IssuedToken[] = [];
  readonly appSlug: string;

  private readonly now: () => number;
  private readonly repos = new Map<RepoRef, FakeRepo>();
  private readonly installations: FakeInstallation[] = [];
  private readonly failures: { method: PortMethod; status: number; message: string }[] = [];
  private shaCounter = 0;
  private tokenCounter = 0;
  private fileListingLimit: number | undefined;

  constructor(options: FakeGitHubOptions = {}) {
    this.appSlug = options.appSlug ?? "audit-fix-test";
    this.now = options.now ?? (() => Date.now());
  }

  get botLogin(): string {
    return `${this.appSlug}[bot]`;
  }

  // ---------------------------------------------------------------------------
  // Test setup and inspection (not part of the ports)
  // ---------------------------------------------------------------------------

  /** Gets or creates a repo. Options may only be given when creating. */
  repo(name: RepoRef, options?: FakeRepoOptions): FakeRepoHandle {
    if (this.repos.has(name)) {
      if (options !== undefined) {
        throw new Error(
          `Repo ${name} already exists; options can only be given when it is created.`
        );
      }
      return new FakeRepoHandle(this, name);
    }

    const defaultBranch = options?.defaultBranch ?? "main";
    const initialEntries = Object.entries(options?.files ?? {});
    const initialFiles = new Map(initialEntries);
    const { owner } = splitRepo(name);
    const initial = this.makeCommit("initial", initialFiles, "Initial commit", owner, null);
    this.repos.set(name, {
      name,
      defaultBranch,
      archived: options?.archived ?? false,
      fork: options?.fork ?? false,
      mergeMethods: new Set(options?.mergeMethods ?? mergeMethodOrder),
      commits: new Map([[initial.sha, initial]]),
      branches: new Map([[defaultBranch, initial.sha]]),
      pullRequests: [],
      checkRuns: new Map(),
      statuses: new Map()
    });
    return new FakeRepoHandle(this, name);
  }

  /** Installs the app on an account. Without `repos`, it covers every repo of the account. */
  install(account: string, options: { repos?: RepoRef[] } = {}): number {
    const id = 1000 + this.installations.length + 1;
    this.installations.push({
      id,
      account: account.toLowerCase(),
      repos: options.repos ? new Set(options.repos) : undefined
    });
    return id;
  }

  /** Makes every file listing stop after this many paths and say it was truncated, as GitHub does for a huge repo. */
  limitFileListings(maxPaths: number): void {
    this.fileListingLimit = maxPaths;
  }

  /** Makes the next call to `method` fail with the given status. Failures queue and are consumed in order. */
  failNext(method: PortMethod, status: number, message = "Injected failure"): void {
    this.failures.push({ method, status, message });
  }

  callsTo(method: PortMethod): RecordedCall[] {
    return this.calls.filter(call => call.method === method);
  }

  /** Commits on the default branch, as if someone pushed them. */
  seedFiles(repo: RepoRef, files: Record<string, string | null>): string {
    const state = this.requireRepo(repo);
    return this.pushTo(repo, state.defaultBranch, files);
  }

  /** Commits that change no files on the default branch, oldest first, as if people had pushed them. */
  seedCommits(
    repo: RepoRef,
    commits: readonly { message: string; authorLogin?: string | null }[]
  ): void {
    const state = this.requireRepo(repo);
    for (const { message, authorLogin } of commits) {
      const parent = this.headCommit(state, state.defaultBranch);
      const author = authorLogin === undefined ? this.botLogin : authorLogin;
      const commit = this.commitOn(state, parent, {}, message, author);
      state.branches.set(state.defaultBranch, commit.sha);
    }
  }

  /** Creates a branch from the head of the default branch, optionally with changes on it. */
  seedBranch(repo: RepoRef, branch: string, files: Record<string, string | null> = {}): string {
    const state = this.requireRepo(repo);
    const base = this.headCommit(state, state.defaultBranch);
    state.branches.set(branch, base.sha);
    const hasChanges = Object.keys(files).length > 0;
    return hasChanges ? this.pushTo(repo, branch, files) : base.sha;
  }

  /** Adds a commit to an existing branch (moving its head) and returns the new head SHA. */
  pushTo(
    repo: RepoRef,
    branch: string,
    files: Record<string, string | null>,
    message = `Update ${branch}`
  ): string {
    const state = this.requireRepo(repo);
    const parent = this.headCommit(state, branch);
    const commit = this.commitOn(state, parent, files, message, this.botLogin);
    state.branches.set(branch, commit.sha);
    return commit.sha;
  }

  /** Creates a branch with changes, a PR for it, and any check runs and statuses on its head. */
  seedPullRequest(
    repo: RepoRef,
    options: FakePullRequestOptions
  ): { number: number; headSha: string } {
    const state = this.requireRepo(repo);
    const baseBranch = options.base ?? state.defaultBranch;
    const files = options.files ?? {
      [`changes/${options.branch}.txt`]: `change for ${options.branch}\n`
    };
    const title = options.title ?? "Update dependencies";
    const baseCommit = this.headCommit(state, baseBranch);
    state.branches.set(options.branch, baseCommit.sha);
    const headSha = this.pushTo(repo, options.branch, files, title);

    const number = this.nextPullRequestNumber(state);
    state.pullRequests.push({
      number,
      title,
      body: options.body ?? "",
      state: "open",
      merged: false,
      draft: options.draft ?? false,
      headRef: options.branch,
      lastHeadSha: headSha,
      baseRef: baseBranch,
      authorLogin: options.authorLogin ?? this.botLogin,
      comments: []
    });

    if (options.checks) {
      this.seedCheckRuns(repo, headSha, options.checks);
    }
    if (options.statuses) {
      this.seedStatuses(repo, headSha, options.statuses);
    }
    return { number, headSha };
  }

  /** Appends check runs to a commit. "pending" is in progress; "queued" has not started. */
  seedCheckRuns(repo: RepoRef, sha: string, outcomes: FakeCheckOutcome[]): void {
    const state = this.requireRepo(repo);
    const runs = state.checkRuns.get(sha) ?? [];
    for (const outcome of outcomes) {
      const name = `check-${runs.length + 1}`;
      if (outcome === "pending") {
        runs.push({ name, status: "in_progress", conclusion: null });
      } else if (outcome === "queued") {
        runs.push({ name, status: "queued", conclusion: null });
      } else {
        runs.push({ name, status: "completed", conclusion: outcome });
      }
    }
    state.checkRuns.set(sha, runs);
  }

  seedStatuses(repo: RepoRef, sha: string, states: FakeStatusState[]): void {
    const state = this.requireRepo(repo);
    const existing = state.statuses.get(sha) ?? [];
    state.statuses.set(sha, [...existing, ...states]);
  }

  /** The content of a file on a branch (default branch if omitted), or undefined. */
  fileContent(repo: RepoRef, path: string, branch?: string): string | undefined {
    const state = this.requireRepo(repo);
    const branchName = branch ?? state.defaultBranch;
    if (!state.branches.has(branchName)) {
      return undefined;
    }
    const commit = this.headCommit(state, branchName);
    return commit.files.get(path);
  }

  branchNames(repo: RepoRef): string[] {
    const state = this.requireRepo(repo);
    return [...state.branches.keys()].sort();
  }

  headShaOf(repo: RepoRef, branch: string): string | undefined {
    const state = this.requireRepo(repo);
    return state.branches.get(branch);
  }

  /** Snapshot of every PR in the repo (any state), newest first. */
  pullRequestsOf(repo: RepoRef): PullRequest[] {
    const state = this.requireRepo(repo);
    return [...state.pullRequests].reverse().map(pr => this.toPullRequest(state, pr));
  }

  commentsOn(repo: RepoRef, number: number): string[] {
    const state = this.requireRepo(repo);
    const pr = this.requirePullRequest(state, number);
    return [...pr.comments];
  }

  /** Not a port method: the real client leaves comments with a separate REST call. */
  addPullRequestComment(repo: RepoRef, number: number, body: string): void {
    const state = this.requireRepo(repo);
    const pr = this.requirePullRequest(state, number);
    pr.comments.push(body);
  }

  // ---------------------------------------------------------------------------
  // AppGitHub
  // ---------------------------------------------------------------------------

  getApp(): Promise<AppIdentity> {
    return this.run("getApp", [], () => ({ slug: this.appSlug, botLogin: this.botLogin }));
  }

  getInstallationForRepo(repo: RepoRef): Promise<{ installationId: number } | null> {
    return this.run("getInstallationForRepo", [repo], () => {
      const installation = this.installationFor(repo);
      return installation && this.repos.has(repo) ? { installationId: installation.id } : null;
    });
  }

  createInstallationToken(
    installationId: number,
    input: { repositories?: string[]; permissions: Record<string, "read" | "write"> }
  ): Promise<InstallationToken> {
    return this.run("createInstallationToken", [installationId, input], () => {
      const installation = this.installations.find(candidate => candidate.id === installationId);
      if (!installation) {
        throw new GitHubError(404, "Not Found");
      }
      const requested = input.repositories ?? [];
      for (const name of requested) {
        const repo: RepoRef = `${installation.account}/${name}`;
        if (!this.repos.has(repo) || (installation.repos && !installation.repos.has(repo))) {
          throw new GitHubError(422, `Repository ${name} is not accessible to this installation`);
        }
      }
      const token = `fake-installation-token-${++this.tokenCounter}`;
      const expiryTime = this.now() + 60 * 60 * 1000;
      const expiresAt = new Date(expiryTime).toISOString();
      this.issuedTokens.push({
        installationId,
        token,
        repositories: [...requested],
        permissions: { ...input.permissions },
        expiresAt
      });
      return { token, expiresAt };
    });
  }

  listInstallations(): Promise<AppInstallation[]> {
    return this.run("listInstallations", [], () => {
      return this.installations.map(installation => ({
        installationId: installation.id,
        account: installation.account
      }));
    });
  }

  listInstallationRepos(installationId: number): Promise<RepoRef[]> {
    return this.run("listInstallationRepos", [installationId], () => {
      const installation = this.installations.find(candidate => candidate.id === installationId);
      if (!installation) {
        throw new GitHubError(404, "Not Found");
      }
      return [...this.repos.keys()].filter(repo => {
        const covered = installation.repos === undefined || installation.repos.has(repo);
        return covered && splitRepo(repo).owner.toLowerCase() === installation.account;
      });
    });
  }

  // ---------------------------------------------------------------------------
  // InstallationGitHub
  // ---------------------------------------------------------------------------

  getRepoSettings(repo: RepoRef): Promise<RepoSettings> {
    return this.run("getRepoSettings", [repo], () => {
      const state = this.requireRepo(repo);
      return {
        defaultBranch: state.defaultBranch,
        archived: state.archived,
        fork: state.fork,
        allowedMergeMethods: mergeMethodOrder.filter(method => state.mergeMethods.has(method))
      };
    });
  }

  listFiles(repo: RepoRef, branch: string): Promise<FileListing> {
    return this.run("listFiles", [repo, branch], () => {
      const state = this.requireRepo(repo);
      if (!state.branches.has(branch)) {
        throw new GitHubError(404, "Branch not found");
      }
      const head = this.headCommit(state, branch);
      const paths = [...head.files.keys()].sort();
      const limit = this.fileListingLimit;
      if (limit !== undefined && paths.length > limit) {
        return { paths: paths.slice(0, limit), truncated: true };
      }
      return { paths, truncated: false };
    });
  }

  getFile(repo: RepoRef, path: string, ref?: string): Promise<RepoFile | null> {
    return this.run("getFile", [repo, path, ref], () => {
      const state = this.requireRepo(repo);
      const branch = ref ?? state.defaultBranch;
      if (!state.branches.has(branch)) {
        return null;
      }
      const head = this.headCommit(state, branch);
      const content = head.files.get(path);
      if (content === undefined) {
        return null;
      }
      return { content, sha: blobSha(content) };
    });
  }

  putFile(
    repo: RepoRef,
    input: { path: string; content: string; message: string; branch: string; sha?: string }
  ): Promise<{ commitSha: string }> {
    return this.run("putFile", [repo, input], () => {
      const state = this.requireRepo(repo);
      if (!state.branches.has(input.branch)) {
        throw new GitHubError(404, "Branch not found");
      }
      const parent = this.headCommit(state, input.branch);
      const existing = parent.files.get(input.path);
      if (existing !== undefined) {
        if (input.sha === undefined) {
          throw new GitHubError(422, 'Invalid request. "sha" wasn\'t supplied.');
        }
        if (input.sha !== blobSha(existing)) {
          throw new GitHubError(409, `${input.path} does not match ${input.sha}`);
        }
      }
      const commit = this.commitOn(
        state,
        parent,
        { [input.path]: input.content },
        input.message,
        this.botLogin
      );
      state.branches.set(input.branch, commit.sha);
      return { commitSha: commit.sha };
    });
  }

  deleteFile(
    repo: RepoRef,
    input: { path: string; message: string; branch: string; sha: string }
  ): Promise<{ commitSha: string }> {
    return this.run("deleteFile", [repo, input], () => {
      const state = this.requireRepo(repo);
      if (!state.branches.has(input.branch)) {
        throw new GitHubError(404, "Branch not found");
      }
      const parent = this.headCommit(state, input.branch);
      const existing = parent.files.get(input.path);
      if (existing === undefined) {
        throw new GitHubError(404, "Not Found");
      }
      if (input.sha !== blobSha(existing)) {
        throw new GitHubError(409, `${input.path} does not match ${input.sha}`);
      }
      const commit = this.commitOn(
        state,
        parent,
        { [input.path]: null },
        input.message,
        this.botLogin
      );
      state.branches.set(input.branch, commit.sha);
      return { commitSha: commit.sha };
    });
  }

  getBranchSha(repo: RepoRef, branch: string): Promise<string | null> {
    return this.run("getBranchSha", [repo, branch], () => {
      const state = this.requireRepo(repo);
      return state.branches.get(branch) ?? null;
    });
  }

  createBranch(repo: RepoRef, branch: string, sha: string): Promise<void> {
    return this.run("createBranch", [repo, branch, sha], () => {
      const state = this.requireRepo(repo);
      if (state.branches.has(branch)) {
        throw new GitHubError(422, "Reference already exists");
      }
      if (!state.commits.has(sha)) {
        throw new GitHubError(422, "Object does not exist");
      }
      state.branches.set(branch, sha);
    });
  }

  deleteBranch(repo: RepoRef, branch: string): Promise<void> {
    return this.run("deleteBranch", [repo, branch], () => {
      this.requireRepo(repo).branches.delete(branch);
    });
  }

  getCommit(repo: RepoRef, sha: string): Promise<Commit> {
    return this.run("getCommit", [repo, sha], () => {
      const state = this.requireRepo(repo);
      const commit = state.commits.get(sha);
      if (!commit) {
        throw new GitHubError(404, "Not Found");
      }
      return { sha: commit.sha, message: commit.message, authorLogin: commit.authorLogin };
    });
  }

  listCommits(repo: RepoRef, branch: string, limit: number): Promise<Commit[]> {
    return this.run("listCommits", [repo, branch, limit], () => {
      const state = this.requireRepo(repo);
      const found: Commit[] = [];
      let current: FakeCommit | undefined = this.headCommit(state, branch);
      while (current !== undefined && found.length < limit) {
        found.push({
          sha: current.sha,
          message: current.message,
          authorLogin: current.authorLogin
        });
        current = current.parent === null ? undefined : state.commits.get(current.parent);
      }
      return found;
    });
  }

  createPullRequest(
    repo: RepoRef,
    input: { title: string; body: string; head: string; base: string }
  ): Promise<PullRequest> {
    return this.run("createPullRequest", [repo, input], () => {
      const state = this.requireRepo(repo);
      if (!state.branches.has(input.head)) {
        throw new GitHubError(422, "Validation Failed: head ref does not exist");
      }
      if (!state.branches.has(input.base)) {
        throw new GitHubError(422, "Validation Failed: base ref does not exist");
      }
      const duplicate = state.pullRequests.find(
        pr => pr.state === "open" && pr.headRef === input.head && pr.baseRef === input.base
      );
      if (duplicate) {
        throw new GitHubError(422, `A pull request already exists for ${input.head}.`);
      }
      const headSha = state.branches.get(input.head) ?? "";
      const changed = this.changedPaths(state, input.base, headSha);
      if (changed.length === 0) {
        throw new GitHubError(422, `No commits between ${input.base} and ${input.head}`);
      }

      const pr: FakePullRequest = {
        number: this.nextPullRequestNumber(state),
        title: input.title,
        body: input.body,
        state: "open",
        merged: false,
        draft: false,
        headRef: input.head,
        lastHeadSha: headSha,
        baseRef: input.base,
        authorLogin: this.botLogin,
        comments: []
      };
      state.pullRequests.push(pr);
      return this.toPullRequest(state, pr);
    });
  }

  closePullRequest(repo: RepoRef, number: number, comment?: string): Promise<void> {
    return this.run("closePullRequest", [repo, number, comment], () => {
      const state = this.requireRepo(repo);
      const pr = this.requirePullRequest(state, number);
      if (comment !== undefined) {
        pr.comments.push(comment);
      }
      if (!pr.merged) {
        pr.state = "closed";
      }
    });
  }

  updatePullRequestTitle(repo: RepoRef, number: number, title: string): Promise<void> {
    return this.run("updatePullRequestTitle", [repo, number, title], () => {
      const state = this.requireRepo(repo);
      const pr = this.requirePullRequest(state, number);
      pr.title = title;
    });
  }

  findPullRequests(repo: RepoRef, query: PullRequestQuery): Promise<PullRequest[]> {
    return this.run("findPullRequests", [repo, query], () => {
      const state = this.requireRepo(repo);
      return [...state.pullRequests]
        .reverse()
        .filter(pr => query.state === "all" || pr.state === query.state)
        .filter(pr => query.head === undefined || pr.headRef === query.head)
        .filter(pr => query.headPrefix === undefined || pr.headRef.startsWith(query.headPrefix))
        .map(pr => this.toPullRequest(state, pr));
    });
  }

  getPullRequest(repo: RepoRef, number: number): Promise<PullRequest> {
    return this.run("getPullRequest", [repo, number], () => {
      const state = this.requireRepo(repo);
      const pr = this.requirePullRequest(state, number);
      return this.toPullRequest(state, pr);
    });
  }

  listPullRequestFiles(repo: RepoRef, number: number): Promise<string[]> {
    return this.run("listPullRequestFiles", [repo, number], () => {
      const state = this.requireRepo(repo);
      const pr = this.requirePullRequest(state, number);
      const headSha = this.headShaOfPullRequest(state, pr);
      return this.changedPaths(state, pr.baseRef, headSha);
    });
  }

  listCheckRuns(repo: RepoRef, sha: string): Promise<CheckRun[]> {
    return this.run("listCheckRuns", [repo, sha], () => {
      const state = this.requireRepo(repo);
      const runs = state.checkRuns.get(sha) ?? [];
      return runs.map(run => ({ ...run }));
    });
  }

  getCombinedStatus(repo: RepoRef, sha: string): Promise<CombinedStatus> {
    return this.run("getCombinedStatus", [repo, sha], () => {
      const state = this.requireRepo(repo);
      const statuses = state.statuses.get(sha) ?? [];
      if (statuses.length === 0) {
        return { state: "pending", totalCount: 0 };
      }
      let combined: CombinedStatus["state"] = "success";
      if (statuses.includes("failure")) {
        combined = "failure";
      } else if (statuses.includes("pending")) {
        combined = "pending";
      }
      return { state: combined, totalCount: statuses.length };
    });
  }

  mergePullRequest(
    repo: RepoRef,
    number: number,
    input: { sha: string; method: MergeMethod }
  ): Promise<void> {
    return this.run("mergePullRequest", [repo, number, input], () => {
      const state = this.requireRepo(repo);
      const pr = this.requirePullRequest(state, number);
      if (pr.state !== "open") {
        throw new GitHubError(405, "Pull Request is not mergeable");
      }
      if (pr.draft) {
        throw new GitHubError(405, "Draft pull requests cannot be merged");
      }
      const headSha = this.headShaOfPullRequest(state, pr);
      if (input.sha !== headSha) {
        throw new GitHubError(409, "Head branch was modified. Review and try the merge again.");
      }
      if (!state.mergeMethods.has(input.method)) {
        const label = describeMethod(input.method);
        throw new GitHubError(405, `${label} are not allowed on this repository.`);
      }

      const base = this.headCommit(state, pr.baseRef);
      const head = state.commits.get(headSha);
      const changes: Record<string, string | null> = {};
      const paths = this.changedPaths(state, pr.baseRef, headSha);
      for (const path of paths) {
        changes[path] = head?.files.get(path) ?? null;
      }
      const message = `Merge pull request #${number} (${input.method})`;
      const merged = this.commitOn(state, base, changes, message, this.botLogin);
      state.branches.set(pr.baseRef, merged.sha);
      pr.merged = true;
      pr.state = "closed";
      pr.lastHeadSha = headSha;
    });
  }

  // ---------------------------------------------------------------------------
  // Internals
  // ---------------------------------------------------------------------------

  private run<T>(method: PortMethod, args: unknown[], action: () => T): Promise<T> {
    this.calls.push({ method, args });
    const index = this.failures.findIndex(failure => failure.method === method);
    if (index >= 0) {
      const [failure] = this.failures.splice(index, 1);
      const error = new GitHubError(failure?.status ?? 500, failure?.message ?? "Injected failure");
      return Promise.reject(error);
    }
    try {
      const result = action();
      return Promise.resolve(result);
    } catch (error) {
      return Promise.reject(error);
    }
  }

  private installationFor(repo: RepoRef): FakeInstallation | undefined {
    const owner = splitRepo(repo).owner.toLowerCase();
    return this.installations.find(
      installation =>
        installation.account === owner &&
        (installation.repos === undefined || installation.repos.has(repo))
    );
  }

  private requireRepo(repo: RepoRef): FakeRepo {
    const state = this.repos.get(repo);
    if (!state) {
      throw new GitHubError(404, "Not Found");
    }
    return state;
  }

  private requirePullRequest(state: FakeRepo, number: number): FakePullRequest {
    const pr = state.pullRequests.find(candidate => candidate.number === number);
    if (!pr) {
      throw new GitHubError(404, "Not Found");
    }
    return pr;
  }

  private headCommit(state: FakeRepo, branch: string): FakeCommit {
    const sha = state.branches.get(branch);
    const commit = sha === undefined ? undefined : state.commits.get(sha);
    if (!commit) {
      throw new GitHubError(404, `Branch ${branch} not found`);
    }
    return commit;
  }

  private headShaOfPullRequest(state: FakeRepo, pr: FakePullRequest): string {
    return state.branches.get(pr.headRef) ?? pr.lastHeadSha;
  }

  private commitOn(
    state: FakeRepo,
    parent: FakeCommit,
    changes: Record<string, string | null>,
    message: string,
    authorLogin: string | null
  ): FakeCommit {
    const files = new Map(parent.files);
    for (const [path, content] of Object.entries(changes)) {
      if (content === null) {
        files.delete(path);
      } else {
        files.set(path, content);
      }
    }
    const commit = this.makeCommit(state.name, files, message, authorLogin, parent.sha);
    state.commits.set(commit.sha, commit);
    return commit;
  }

  private makeCommit(
    label: string,
    files: ReadonlyMap<string, string>,
    message: string,
    authorLogin: string | null,
    parent: string | null
  ): FakeCommit {
    const seed = `${label}:${++this.shaCounter}`;
    const sha = createHash("sha1").update(seed).digest("hex");
    return { sha, message, authorLogin, parent, files };
  }

  private changedPaths(state: FakeRepo, baseBranch: string, headSha: string): string[] {
    const baseCommit = this.headCommit(state, baseBranch);
    const base = baseCommit.files;
    const head = state.commits.get(headSha)?.files ?? new Map<string, string>();
    const paths = new Set([...base.keys(), ...head.keys()]);
    return [...paths].filter(path => base.get(path) !== head.get(path)).sort();
  }

  private nextPullRequestNumber(state: FakeRepo): number {
    return state.pullRequests.length + 1;
  }

  private toPullRequest(state: FakeRepo, pr: FakePullRequest): PullRequest {
    return {
      number: pr.number,
      title: pr.title,
      body: pr.body,
      state: pr.state,
      merged: pr.merged,
      draft: pr.draft,
      headRef: pr.headRef,
      headSha: this.headShaOfPullRequest(state, pr),
      baseRef: pr.baseRef,
      authorLogin: pr.authorLogin
    };
  }
}

/** Fluent setup for one repo in a FakeGitHub. */
export class FakeRepoHandle {
  /** The PR created by the most recent `withPr`. */
  lastPullRequest: { number: number; headSha: string } | undefined;

  constructor(
    private readonly github: FakeGitHub,
    readonly name: RepoRef
  ) {}

  withFile(path: string, content = ""): this {
    this.github.seedFiles(this.name, { [path]: content });
    return this;
  }

  withFiles(files: Record<string, string>): this {
    this.github.seedFiles(this.name, files);
    return this;
  }

  withBranch(branch: string, files: Record<string, string | null> = {}): this {
    this.github.seedBranch(this.name, branch, files);
    return this;
  }

  withPr(options: FakePullRequestOptions): this {
    this.lastPullRequest = this.github.seedPullRequest(this.name, options);
    return this;
  }

  /** Pushes a commit to a branch and returns its new head SHA. */
  pushTo(branch: string, files: Record<string, string | null>): string {
    return this.github.pushTo(this.name, branch, files);
  }

  file(path: string, branch?: string): string | undefined {
    return this.github.fileContent(this.name, path, branch);
  }

  branches(): string[] {
    return this.github.branchNames(this.name);
  }

  pullRequests(): PullRequest[] {
    return this.github.pullRequestsOf(this.name);
  }

  comments(number: number): string[] {
    return this.github.commentsOn(this.name, number);
  }
}

/** Git's blob hash, so the fake's file SHAs look and behave like real ones. */
const blobSha = (content: string): string => {
  const bytes = Buffer.from(content, "utf8");
  const header = `blob ${bytes.length}\0`;
  return createHash("sha1").update(header).update(bytes).digest("hex");
};

const describeMethod = (method: MergeMethod): string => {
  return { squash: "Squash merges", rebase: "Rebase merges", merge: "Merge commits" }[method];
};
