/**
 * Test support: payloads shaped like GitHub's, with the noise real deliveries carry (fields we never read), so the
 * schemas are exercised against more than the minimum. Each builder takes only what a test needs to vary.
 *
 * These are trimmed by hand from the documented payloads. Replace them with captured deliveries from a live app as
 * they become available: the Worker logs the delivery ID of anything it cannot parse, which finds mismatches.
 */

export interface BuilderBase {
  /** "owner/name". Defaults to me/app. */
  repo?: string;
  /** Null makes a delivery that did not come through an installation. Defaults to 1001. */
  installationId?: number | null;
}

export interface PushedFiles {
  added?: string[];
  removed?: string[];
  modified?: string[];
}

export interface PushOptions extends BuilderBase {
  /** A branch name, or a full ref such as "refs/tags/v1". Defaults to chore/audit-fix/bun. */
  ref?: string;
  deleted?: boolean;
  sha?: string;
  /** Defaults to audit-fix-test[bot]. */
  sender?: string;
  /** Defaults to Bot when the login ends in [bot], otherwise User. */
  senderType?: string;
  /** The default branch the repository reports. Defaults to main. */
  defaultBranch?: string;
  /** Files the pushed commit touched. Defaults to nothing. */
  files?: PushedFiles;
  /** Several commits, each with its own files, replacing `files`. */
  commits?: PushedFiles[];
}

export interface CheckSuiteOptions extends BuilderBase {
  action?: string;
  sha?: string;
  branch?: string | null;
  conclusion?: string | null;
}

export interface CheckRunOptions extends BuilderBase {
  action?: string;
  sha?: string;
  branch?: string | null;
  conclusion?: string | null;
}

export interface StatusOptions extends BuilderBase {
  sha?: string;
  state?: string;
  branches?: string[];
}

export interface InstallationOptions {
  /** Defaults to created. */
  action?: string;
  installationId?: number;
  /** The repos the event lists. Omitted entirely when undefined. */
  repositories?: string[];
}

export interface InstallationRepositoriesOptions {
  /** Defaults to added. */
  action?: string;
  installationId?: number;
  added?: string[];
}

const defaultSha = "0123456789abcdef0123456789abcdef01234567";

export const pushEvent = (options: PushOptions = {}): Record<string, unknown> => {
  const ref = options.ref ?? "chore/audit-fix/bun";
  const login = options.sender ?? "audit-fix-test[bot]";
  const sha = options.sha ?? defaultSha;
  return {
    ref: ref.startsWith("refs/") ? ref : `refs/heads/${ref}`,
    before: "0000000000000000000000000000000000000000",
    after: sha,
    created: false,
    deleted: options.deleted ?? false,
    forced: true,
    base_ref: null,
    compare: "https://github.com/me/app/compare/abc...def",
    commits: (options.commits ?? [options.files ?? {}]).map((files, index) => ({
      id: `${sha.slice(0, 38)}${String(index).padStart(2, "0")}`,
      message: "fix(deps): bun audit fix",
      distinct: true,
      added: files.added ?? [],
      removed: files.removed ?? [],
      modified: files.modified ?? []
    })),
    head_commit: { id: sha, message: "fix(deps): bun audit fix" },
    pusher: { name: login, email: null },
    repository: { ...repositoryOf(options), default_branch: options.defaultBranch ?? "main" },
    sender: senderOf(login, options.senderType),
    ...installationOf(options)
  };
};

export const checkSuiteEvent = (options: CheckSuiteOptions = {}): Record<string, unknown> => {
  const branch = options.branch === undefined ? "chore/audit-fix/bun" : options.branch;
  return {
    action: options.action ?? "completed",
    check_suite: {
      id: 5,
      node_id: "CS_kwDOxxxx",
      head_branch: branch,
      head_sha: options.sha ?? defaultSha,
      status: "completed",
      conclusion: options.conclusion === undefined ? "success" : options.conclusion,
      app: { id: 15368, slug: "github-actions" },
      pull_requests: [],
      created_at: "2026-11-28T00:00:00Z"
    },
    repository: repositoryOf(options),
    sender: senderOf("github-actions[bot]", "Bot"),
    ...installationOf(options)
  };
};

export const checkRunEvent = (options: CheckRunOptions = {}): Record<string, unknown> => {
  const branch = options.branch === undefined ? "chore/audit-fix/bun" : options.branch;
  return {
    action: options.action ?? "completed",
    check_run: {
      id: 9,
      name: "test",
      head_sha: options.sha ?? defaultSha,
      status: "completed",
      conclusion: options.conclusion === undefined ? "success" : options.conclusion,
      check_suite: { id: 5, head_branch: branch, head_sha: options.sha ?? defaultSha },
      app: { id: 15368, slug: "github-actions" },
      pull_requests: []
    },
    repository: repositoryOf(options),
    sender: senderOf("github-actions[bot]", "Bot"),
    ...installationOf(options)
  };
};

export const statusEvent = (options: StatusOptions = {}): Record<string, unknown> => {
  const branches = options.branches ?? ["chore/audit-fix/bun"];
  return {
    id: 77,
    sha: options.sha ?? defaultSha,
    name: "me/app",
    context: "ci/other",
    description: "Build finished",
    state: options.state ?? "success",
    commit: { sha: options.sha ?? defaultSha },
    branches: branches.map(name => ({ name, commit: { sha: options.sha ?? defaultSha } })),
    repository: repositoryOf(options),
    sender: senderOf("someone", "User"),
    ...installationOf(options)
  };
};

export const installationEvent = (options: InstallationOptions = {}): Record<string, unknown> => {
  const listed = options.repositories?.map(name => ({ id: 1, full_name: name, private: true }));
  return {
    action: options.action ?? "created",
    installation: {
      id: options.installationId ?? 1001,
      account: { login: "me", type: "User" },
      repository_selection: listed ? "selected" : "all"
    },
    ...(listed ? { repositories: listed } : {}),
    sender: senderOf("me", "User")
  };
};

export const installationRepositoriesEvent = (
  options: InstallationRepositoriesOptions = {}
): Record<string, unknown> => {
  const added = (options.added ?? []).map(name => ({ id: 1, full_name: name, private: true }));
  return {
    action: options.action ?? "added",
    installation: { id: options.installationId ?? 1001, account: { login: "me", type: "User" } },
    repository_selection: "selected",
    repositories_added: added,
    repositories_removed: [],
    sender: senderOf("me", "User")
  };
};

const repositoryOf = (options: BuilderBase): Record<string, unknown> => {
  const fullName = options.repo ?? "me/app";
  const [owner = "me", name = "app"] = fullName.split("/");
  return {
    id: 42,
    name,
    full_name: fullName,
    private: true,
    owner: { login: owner, type: "User" },
    default_branch: "main"
  };
};

const senderOf = (login: string, type?: string): Record<string, unknown> => ({
  login,
  id: 7,
  type: type ?? (login.endsWith("[bot]") ? "Bot" : "User")
});

const installationOf = (options: BuilderBase): Record<string, unknown> => {
  if (options.installationId === null) {
    return {};
  }
  return {
    installation: { id: options.installationId ?? 1001, node_id: "MDIzOkluc3RhbGxhdGlvbjE=" }
  };
};
