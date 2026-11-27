import { z } from "zod";
import { base64ToUtf8, utf8ToBase64 } from "./base64";
import {
  GitHubError,
  splitRepo,
  type CheckRun,
  type InstallationGitHub,
  type MergeMethod,
  type PullRequest,
  type RepoRef
} from "./github";

/** The part of fetch we use, so tests can substitute their own. */
export type FetchLike = (url: URL, init: RequestInit) => Promise<Response>;

export interface InstallationClientOptions {
  /** For example https://api.github.com. */
  baseUrl: string;
  /** An installation access token. */
  token: string;
  /** Defaults to the global fetch. Tests inject their own. */
  fetch?: FetchLike;
  /** Upper bound on pages scanned when listing pull requests without an exact head. Defaults to 10. */
  maxPullRequestPages?: number;
}

interface RequestOptions {
  query?: Record<string, string | number>;
  body?: unknown;
}

const apiVersion = "2022-11-28";
const pageSize = 100;
const defaultMaxPullRequestPages = 10;

const repoSchema = z.object({
  default_branch: z.string(),
  archived: z.boolean(),
  fork: z.boolean(),
  // Reported only to callers with enough access. When absent we assume the method is allowed;
  // a merge that GitHub then refuses surfaces as a GitHubError.
  allow_squash_merge: z.boolean().optional(),
  allow_rebase_merge: z.boolean().optional(),
  allow_merge_commit: z.boolean().optional()
});

const rootEntrySchema = z.object({ name: z.string(), type: z.string() });
const rootEntriesSchema = z.array(rootEntrySchema);

const fileSchema = z.object({ content: z.string(), sha: z.string(), type: z.literal("file") });
// A directory comes back as an array.
const unknownEntrySchema = z.unknown();
const directoryListingSchema = z.array(unknownEntrySchema);
const fileOrDirectorySchema = z.union([fileSchema, directoryListingSchema]);

const commitResultSchema = z.object({ commit: z.object({ sha: z.string() }) });

const refSchema = z.object({ object: z.object({ sha: z.string() }) });

const commitSchema = z.object({
  sha: z.string(),
  commit: z.object({ message: z.string() }),
  author: z.object({ login: z.string() }).nullable()
});

const pullRequestSchema = z.object({
  number: z.number(),
  title: z.string(),
  body: z.string().nullable(),
  state: z.enum(["open", "closed"]),
  draft: z.boolean().optional(),
  merged_at: z.string().nullable().optional(),
  head: z.object({ ref: z.string(), sha: z.string() }),
  base: z.object({ ref: z.string() }),
  // Null for deleted accounts, which GitHub displays as "ghost".
  user: z.object({ login: z.string() }).nullable()
});

const pullRequestsSchema = z.array(pullRequestSchema);

const pullRequestFileSchema = z.object({
  filename: z.string(),
  previous_filename: z.string().optional()
});
const pullRequestFilesSchema = z.array(pullRequestFileSchema);

const checkRunSchema = z.object({
  name: z.string(),
  status: z.string(),
  conclusion: z.string().nullable()
});
const checkRunsSchema = z.object({ check_runs: z.array(checkRunSchema) });

const combinedStatusSchema = z.object({
  state: z.enum(["success", "pending", "failure", "error"]),
  total_count: z.number()
});

const mergeMethodFlags: Record<MergeMethod, keyof z.infer<typeof repoSchema>> = {
  squash: "allow_squash_merge",
  rebase: "allow_rebase_merge",
  merge: "allow_merge_commit"
};

const mergeMethodOrder: readonly MergeMethod[] = ["squash", "rebase", "merge"];

/** The real InstallationGitHub, speaking REST over fetch. Every response is validated before it is trusted. */
export const createInstallationGitHub = (
  options: InstallationClientOptions
): InstallationGitHub => {
  const http = createHttp(options);
  const maxPullRequestPages = options.maxPullRequestPages ?? defaultMaxPullRequestPages;

  const listPullRequests = async (
    repo: RepoRef,
    query: Record<string, string | number>,
    maxPages: number
  ): Promise<PullRequest[]> => {
    const path = `${repoPath(repo)}/pulls`;
    const pages = await http.getPages(path, query, pullRequestsSchema, page => page, maxPages);
    return pages.map(toPullRequest);
  };

  return {
    getRepoSettings: async repo => {
      const path = repoPath(repo);
      const data = await http.request("GET", path, repoSchema);
      const allowed = mergeMethodOrder.filter(method => {
        const flag = mergeMethodFlags[method];
        return data[flag] !== false;
      });
      return {
        defaultBranch: data.default_branch,
        archived: data.archived,
        fork: data.fork,
        allowedMergeMethods: allowed
      };
    },

    listRootEntries: async repo => {
      const data = await http.requestOrNull("GET", `${repoPath(repo)}/contents`, rootEntriesSchema);
      const entries = data ?? [];
      return entries.map(entry => ({
        name: entry.name,
        type: entry.type === "file" || entry.type === "dir" ? entry.type : "other"
      }));
    },

    getFile: async (repo, path, ref) => {
      const query = ref === undefined ? undefined : { ref };
      const target = `${repoPath(repo)}/contents/${encodePath(path)}`;
      const data = await http.requestOrNull("GET", target, fileOrDirectorySchema, { query });
      if (data === null || Array.isArray(data)) {
        return null;
      }
      return { content: base64ToUtf8(data.content), sha: data.sha };
    },

    putFile: async (repo, input) => {
      const target = `${repoPath(repo)}/contents/${encodePath(input.path)}`;
      const body = {
        message: input.message,
        content: utf8ToBase64(input.content),
        branch: input.branch,
        sha: input.sha
      };
      const data = await http.request("PUT", target, commitResultSchema, { body });
      return { commitSha: data.commit.sha };
    },

    deleteFile: async (repo, input) => {
      const target = `${repoPath(repo)}/contents/${encodePath(input.path)}`;
      const body = { message: input.message, branch: input.branch, sha: input.sha };
      const data = await http.request("DELETE", target, commitResultSchema, { body });
      return { commitSha: data.commit.sha };
    },

    getBranchSha: async (repo, branch) => {
      const target = `${repoPath(repo)}/git/ref/heads/${encodePath(branch)}`;
      const data = await http.requestOrNull("GET", target, refSchema);
      return data === null ? null : data.object.sha;
    },

    createBranch: async (repo, branch, sha) => {
      const body = { ref: `refs/heads/${branch}`, sha };
      await http.requestVoid("POST", `${repoPath(repo)}/git/refs`, { body });
    },

    deleteBranch: async (repo, branch) => {
      const target = `${repoPath(repo)}/git/refs/heads/${encodePath(branch)}`;
      try {
        await http.requestVoid("DELETE", target);
      } catch (error) {
        if (isMissingReference(error)) {
          return;
        }
        throw error;
      }
    },

    getCommit: async (repo, sha) => {
      const target = `${repoPath(repo)}/commits/${encodeURIComponent(sha)}`;
      const data = await http.request("GET", target, commitSchema);
      return {
        sha: data.sha,
        message: data.commit.message,
        authorLogin: data.author === null ? null : data.author.login
      };
    },

    createPullRequest: async (repo, input) => {
      const data = await http.request("POST", `${repoPath(repo)}/pulls`, pullRequestSchema, {
        body: input
      });
      return toPullRequest(data);
    },

    closePullRequest: async (repo, number, comment) => {
      if (comment !== undefined) {
        const commentTarget = `${repoPath(repo)}/issues/${number}/comments`;
        await http.requestVoid("POST", commentTarget, { body: { body: comment } });
      }
      const target = `${repoPath(repo)}/pulls/${number}`;
      await http.requestVoid("PATCH", target, { body: { state: "closed" } });
    },

    findPullRequests: async (repo, query) => {
      const params: Record<string, string | number> = { state: query.state, per_page: pageSize };
      if (query.head !== undefined) {
        const { owner } = splitRepo(repo);
        params["head"] = `${owner}:${query.head}`;
      }
      const prefix = query.headPrefix;
      const maxPages = query.head === undefined ? maxPullRequestPages : 1;
      const found = await listPullRequests(repo, params, maxPages);
      if (prefix === undefined) {
        return found;
      }
      return found.filter(pr => pr.headRef.startsWith(prefix));
    },

    getPullRequest: async (repo, number) => {
      const data = await http.request(
        "GET",
        `${repoPath(repo)}/pulls/${number}`,
        pullRequestSchema
      );
      return toPullRequest(data);
    },

    listPullRequestFiles: async (repo, number) => {
      const target = `${repoPath(repo)}/pulls/${number}/files`;
      const query = { per_page: pageSize };
      const files = await http.getPages(target, query, pullRequestFilesSchema, page => page);
      const paths = new Set<string>();
      for (const file of files) {
        paths.add(file.filename);
        if (file.previous_filename !== undefined) {
          paths.add(file.previous_filename);
        }
      }
      return [...paths];
    },

    listCheckRuns: async (repo, sha) => {
      const target = `${repoPath(repo)}/commits/${encodeURIComponent(sha)}/check-runs`;
      const query = { per_page: pageSize };
      const runs = await http.getPages(target, query, checkRunsSchema, page => page.check_runs);
      return runs.map(toCheckRun);
    },

    getCombinedStatus: async (repo, sha) => {
      const target = `${repoPath(repo)}/commits/${encodeURIComponent(sha)}/status`;
      const data = await http.request("GET", target, combinedStatusSchema);
      return {
        state: data.state === "error" ? "failure" : data.state,
        totalCount: data.total_count
      };
    },

    mergePullRequest: async (repo, number, input) => {
      const target = `${repoPath(repo)}/pulls/${number}/merge`;
      const body = { sha: input.sha, merge_method: input.method };
      await http.requestVoid("PUT", target, { body });
    }
  };
};

const repoPath = (repo: RepoRef): string => {
  const { owner, name } = splitRepo(repo);
  return `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(name)}`;
};

/** Encodes each segment but keeps the slashes, as file paths and branch names need. */
const encodePath = (path: string): string => {
  const segments = path.split("/");
  const encoded = segments.map(segment => encodeURIComponent(segment));
  return encoded.join("/");
};

const toPullRequest = (data: z.infer<typeof pullRequestSchema>): PullRequest => ({
  number: data.number,
  title: data.title,
  body: data.body ?? "",
  state: data.state,
  merged: data.merged_at !== null && data.merged_at !== undefined,
  draft: data.draft ?? false,
  headRef: data.head.ref,
  headSha: data.head.sha,
  baseRef: data.base.ref,
  authorLogin: data.user === null ? "ghost" : data.user.login
});

const toCheckRun = (data: {
  name: string;
  status: string;
  conclusion: string | null;
}): CheckRun => {
  let status: CheckRun["status"] = "queued";
  if (data.status === "completed" || data.status === "in_progress") {
    status = data.status;
  }
  return { name: data.name, status, conclusion: data.conclusion };
};

/** GitHub answers 422 "Reference does not exist" (and sometimes 404) when a branch is already gone. */
const isMissingReference = (error: unknown): boolean => {
  if (!(error instanceof GitHubError)) {
    return false;
  }
  return error.status === 404 || (error.status === 422 && /does not exist/i.test(error.message));
};

const nextLink = (header: string | null): string | null => {
  if (header === null) {
    return null;
  }
  for (const part of header.split(",")) {
    const match = /<([^>]+)>\s*;\s*rel="next"/.exec(part);
    if (match?.[1] !== undefined) {
      return match[1];
    }
  }
  return null;
};

const createHttp = (options: InstallationClientOptions) => {
  const doFetch = options.fetch ?? fetch;
  const baseUrl = options.baseUrl.replace(/\/+$/, "");
  const baseOrigin = new URL(baseUrl).origin;

  const send = async (
    method: string,
    target: string,
    requestOptions: RequestOptions = {}
  ): Promise<Response> => {
    const isAbsolute = /^https?:\/\//i.test(target);
    const url = new URL(isAbsolute ? target : `${baseUrl}${target}`);
    if (url.origin !== baseOrigin) {
      throw new GitHubError(502, `Refusing to follow a link to a different origin: ${url.origin}`);
    }
    for (const [key, value] of Object.entries(requestOptions.query ?? {})) {
      const text = String(value);
      url.searchParams.set(key, text);
    }

    const headers: Record<string, string> = {
      authorization: `Bearer ${options.token}`,
      accept: "application/vnd.github+json",
      "x-github-api-version": apiVersion,
      "user-agent": "audit-fix"
    };
    let body: string | undefined;
    if (requestOptions.body !== undefined) {
      body = JSON.stringify(requestOptions.body);
      headers["content-type"] = "application/json";
    }

    const response = await doFetch(url, { method, headers, body });
    if (!response.ok) {
      throw await toError(response);
    }
    return response;
  };

  const parse = async <T>(response: Response, schema: z.ZodType<T>, what: string): Promise<T> => {
    let json: unknown;
    try {
      json = await response.json();
    } catch {
      throw new GitHubError(502, `GitHub returned a non-JSON response for ${what}`);
    }
    const result = schema.safeParse(json);
    if (!result.success) {
      const problems = result.error.issues.map(
        issue => `${issue.path.join(".")}: ${issue.message}`
      );
      const detail = problems.join("; ");
      throw new GitHubError(502, `Unexpected response shape from GitHub for ${what}: ${detail}`);
    }
    return result.data;
  };

  const request = async <T>(
    method: string,
    target: string,
    schema: z.ZodType<T>,
    requestOptions?: RequestOptions
  ): Promise<T> => {
    const response = await send(method, target, requestOptions);
    return parse(response, schema, `${method} ${target}`);
  };

  /** Treats 404 as "does not exist". */
  const requestOrNull = async <T>(
    method: string,
    target: string,
    schema: z.ZodType<T>,
    requestOptions?: RequestOptions
  ): Promise<T | null> => {
    try {
      return await request(method, target, schema, requestOptions);
    } catch (error) {
      if (error instanceof GitHubError && error.status === 404) {
        return null;
      }
      throw error;
    }
  };

  const requestVoid = async (
    method: string,
    target: string,
    requestOptions?: RequestOptions
  ): Promise<void> => {
    const response = await send(method, target, requestOptions);
    // The body is not needed, but it must be consumed so the connection can be reused.
    await response.arrayBuffer();
  };

  /** Follows `Link: rel="next"` until the pages run out, or `maxPages` is reached. */
  const getPages = async <Page, Item>(
    target: string,
    query: Record<string, string | number>,
    schema: z.ZodType<Page>,
    items: (page: Page) => Item[],
    maxPages = Number.POSITIVE_INFINITY
  ): Promise<Item[]> => {
    const all: Item[] = [];
    let next: string | null = target;
    let fetched = 0;
    while (next !== null && fetched < maxPages) {
      const requestOptions = fetched === 0 ? { query } : undefined;
      const response = await send("GET", next, requestOptions);
      const page = await parse(response, schema, `GET ${next}`);
      all.push(...items(page));
      const linkHeader = response.headers.get("link");
      next = nextLink(linkHeader);
      fetched += 1;
    }
    return all;
  };

  return { request, requestOrNull, requestVoid, getPages };
};

const toError = async (response: Response): Promise<GitHubError> => {
  let message = response.statusText || `HTTP ${response.status}`;
  try {
    const data = (await response.json()) as { message?: unknown };
    if (typeof data.message === "string") {
      message = data.message;
    }
  } catch {
    // Keep the status text.
  }
  return new GitHubError(response.status, message);
};
