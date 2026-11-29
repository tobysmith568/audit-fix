import { jwtVerify, type CryptoKey } from "jose";
import { base64ToUtf8, utf8ToBase64 } from "./base64";
import type { FakeGitHub } from "./fake-github";
import {
  GitHubError,
  type MergeMethod,
  type PullRequest,
  type PullRequestQuery,
  type RepoRef
} from "./github";

/*
 * Serves the subset of the GitHub REST API we use, backed by a FakeGitHub.
 * This lets the real fetch client be tested for URL shapes, headers, bodies, pagination and error mapping,
 * against the same state model the handler tests use.
 */

/** What the server needs to authenticate the app: the app-level routes require a JWT signed by its key. */
export interface FakeAppOptions {
  id: string;
  /** The public half of the app's private key. */
  publicKey: CryptoKey;
  /** The time the server believes it is, for JWT expiry. Defaults to Date.now. */
  now?: () => number;
}

export interface FakeGitHubServerOptions {
  /**
   * A bearer token that is accepted for every repo. Tokens the FakeGitHub issues are accepted too, for the repos
   * they were minted for. Defaults to "test-installation-token".
   */
  token?: string;
  /** Enables the app-level routes (`/app`, installation lookup and token minting). Without it they answer 401. */
  app?: FakeAppOptions;
  /** Upper bound for `per_page`, so tests can force pagination with small data. Defaults to 100. */
  maxPageSize?: number;
}

export interface RecordedRequest {
  method: string;
  /** Path and query string. */
  path: string;
  headers: Headers;
}

export interface FakeGitHubServer {
  /** Origin, for example http://localhost:51234. */
  readonly url: string;
  readonly token: string;
  readonly requests: RecordedRequest[];
  stop(): Promise<void>;
}

interface Call {
  github: FakeGitHub;
  repo: RepoRef;
  /** Capture groups from the route's pattern. */
  params: string[];
  request: Request;
  url: URL;
  maxPageSize: number;
  body(): Promise<Record<string, unknown>>;
}

interface Route {
  method: string;
  pattern: RegExp;
  handle(call: Call): Promise<Response>;
}

const defaultToken = "test-installation-token";

const mergeMethodFlags: Record<MergeMethod, string> = {
  squash: "allow_squash_merge",
  rebase: "allow_rebase_merge",
  merge: "allow_merge_commit"
};

const routes: Route[] = [
  {
    method: "GET",
    pattern: /^$/,
    handle: async ({ github, repo }) => {
      const settings = await github.getRepoSettings(repo);
      const flags: Record<string, boolean> = {};
      for (const [method, flag] of Object.entries(mergeMethodFlags)) {
        flags[flag] = settings.allowedMergeMethods.includes(method as MergeMethod);
      }
      return json(200, {
        default_branch: settings.defaultBranch,
        archived: settings.archived,
        fork: settings.fork,
        ...flags
      });
    }
  },
  {
    method: "GET",
    pattern: /^\/git\/trees\/([^/]+)$/,
    handle: async ({ github, repo, params, url }) => {
      const branch = decodeURIComponent(params[0] ?? "");
      if (url.searchParams.get("recursive") !== "1") {
        return json(422, { message: "The fake serves only recursive trees." });
      }
      const listing = await github.listFiles(repo, branch);
      if (listing.paths.length === 0) {
        // No commits (or no files in them): GitHub reports an empty repo as a 409.
        return json(409, { message: "Git Repository is empty." });
      }
      const tree = listing.paths.map(path => ({ path, type: "blob", mode: "100644" }));
      return json(200, { sha: "tree", tree, truncated: listing.truncated });
    }
  },
  {
    method: "GET",
    pattern: /^\/contents\/(.+)$/,
    handle: async ({ github, repo, params, url }) => {
      const path = decodePath(params[0]);
      const ref = url.searchParams.get("ref") ?? undefined;
      const file = await github.getFile(repo, path, ref);
      if (!file) {
        return json(404, { message: "Not Found" });
      }
      const content = utf8ToBase64(file.content);
      return json(200, { type: "file", encoding: "base64", path, sha: file.sha, content });
    }
  },
  {
    method: "PUT",
    pattern: /^\/contents\/(.+)$/,
    handle: async ({ github, repo, params, body }) => {
      const fields = await body();
      const path = decodePath(params[0]);
      const encodedContent = requireString(fields, "content");
      const content = base64ToUtf8(encodedContent);
      const message = requireString(fields, "message");
      const branch = requireString(fields, "branch");
      const sha = optionalString(fields, "sha");
      const { commitSha } = await github.putFile(repo, { path, content, message, branch, sha });
      return json(200, { commit: { sha: commitSha } });
    }
  },
  {
    method: "DELETE",
    pattern: /^\/contents\/(.+)$/,
    handle: async ({ github, repo, params, body }) => {
      const fields = await body();
      const path = decodePath(params[0]);
      const message = requireString(fields, "message");
      const branch = requireString(fields, "branch");
      const sha = requireString(fields, "sha");
      const { commitSha } = await github.deleteFile(repo, { path, message, branch, sha });
      return json(200, { commit: { sha: commitSha } });
    }
  },
  {
    method: "GET",
    pattern: /^\/git\/ref\/heads\/(.+)$/,
    handle: async ({ github, repo, params }) => {
      const branch = decodePath(params[0]);
      const sha = await github.getBranchSha(repo, branch);
      if (sha === null) {
        return json(404, { message: "Not Found" });
      }
      return json(200, { object: { sha } });
    }
  },
  {
    method: "POST",
    pattern: /^\/git\/refs$/,
    handle: async ({ github, repo, body }) => {
      const fields = await body();
      const ref = requireString(fields, "ref");
      const branch = ref.replace(/^refs\/heads\//, "");
      const sha = requireString(fields, "sha");
      await github.createBranch(repo, branch, sha);
      return json(201, { ref });
    }
  },
  {
    method: "DELETE",
    pattern: /^\/git\/refs\/heads\/(.+)$/,
    handle: async ({ github, repo, params }) => {
      const branch = decodePath(params[0]);
      const existing = await github.getBranchSha(repo, branch);
      if (existing === null) {
        return json(422, { message: "Reference does not exist" });
      }
      await github.deleteBranch(repo, branch);
      return new Response(null, { status: 204 });
    }
  },
  {
    method: "GET",
    pattern: /^\/commits$/,
    handle: async ({ github, repo, url }) => {
      const branch = url.searchParams.get("sha") ?? "";
      const perPage = Number(url.searchParams.get("per_page") ?? "30");
      const commits = await github.listCommits(repo, branch, perPage);
      const items = commits.map(commit => ({
        sha: commit.sha,
        commit: { message: commit.message },
        author: commit.authorLogin === null ? null : { login: commit.authorLogin }
      }));
      return json(200, items);
    }
  },
  {
    method: "GET",
    pattern: /^\/commits\/([^/]+)$/,
    handle: async ({ github, repo, params }) => {
      const sha = decodeURIComponent(params[0] ?? "");
      const commit = await github.getCommit(repo, sha);
      const author = commit.authorLogin === null ? null : { login: commit.authorLogin };
      return json(200, { sha: commit.sha, commit: { message: commit.message }, author });
    }
  },
  {
    method: "GET",
    pattern: /^\/commits\/([^/]+)\/check-runs$/,
    handle: async call => {
      const sha = decodeURIComponent(call.params[0] ?? "");
      const runs = await call.github.listCheckRuns(call.repo, sha);
      const items = runs.map(run => ({
        name: run.name,
        status: run.status,
        conclusion: run.conclusion
      }));
      return paginate(call, items, page => ({ total_count: items.length, check_runs: page }));
    }
  },
  {
    method: "GET",
    pattern: /^\/commits\/([^/]+)\/status$/,
    handle: async ({ github, repo, params }) => {
      const sha = decodeURIComponent(params[0] ?? "");
      const status = await github.getCombinedStatus(repo, sha);
      return json(200, { state: status.state, total_count: status.totalCount });
    }
  },
  {
    method: "POST",
    pattern: /^\/pulls$/,
    handle: async ({ github, repo, body }) => {
      const fields = await body();
      const title = requireString(fields, "title");
      const description = optionalString(fields, "body") ?? "";
      const head = requireString(fields, "head");
      const base = requireString(fields, "base");
      const pr = await github.createPullRequest(repo, { title, body: description, head, base });
      const created = pullRequestJson(pr);
      return json(201, created);
    }
  },
  {
    method: "GET",
    pattern: /^\/pulls$/,
    handle: async call => {
      const state = call.url.searchParams.get("state") ?? "open";
      const head = call.url.searchParams.get("head");
      const query: PullRequestQuery = { state: state as PullRequestQuery["state"] };
      if (head !== null) {
        // GitHub expects "owner:branch" here.
        const separator = head.indexOf(":");
        query.head = head.slice(separator + 1);
      }
      const prs = await call.github.findPullRequests(call.repo, query);
      const items = prs.map(pullRequestJson);
      return paginate(call, items, page => page);
    }
  },
  {
    method: "GET",
    pattern: /^\/pulls\/(\d+)$/,
    handle: async ({ github, repo, params }) => {
      const number = Number(params[0]);
      const pr = await github.getPullRequest(repo, number);
      const body = pullRequestJson(pr);
      return json(200, body);
    }
  },
  {
    method: "PATCH",
    pattern: /^\/pulls\/(\d+)$/,
    handle: async ({ github, repo, params, body }) => {
      const fields = await body();
      const number = Number(params[0]);
      const title = optionalString(fields, "title");
      if (title !== undefined) {
        await github.updatePullRequestTitle(repo, number, title);
      }
      if (optionalString(fields, "state") === "closed") {
        await github.closePullRequest(repo, number);
      }
      const pr = await github.getPullRequest(repo, number);
      const result = pullRequestJson(pr);
      return json(200, result);
    }
  },
  {
    method: "GET",
    pattern: /^\/pulls\/(\d+)\/files$/,
    handle: async call => {
      const number = Number(call.params[0]);
      const paths = await call.github.listPullRequestFiles(call.repo, number);
      const items = paths.map(filename => ({ filename }));
      return paginate(call, items, page => page);
    }
  },
  {
    method: "PUT",
    pattern: /^\/pulls\/(\d+)\/merge$/,
    handle: async ({ github, repo, params, body }) => {
      const fields = await body();
      const method = requireString(fields, "merge_method") as MergeMethod;
      const sha = requireString(fields, "sha");
      const number = Number(params[0]);
      await github.mergePullRequest(repo, number, { sha, method });
      return json(200, { merged: true, sha, message: "Pull Request successfully merged" });
    }
  },
  {
    method: "POST",
    pattern: /^\/issues\/(\d+)\/comments$/,
    handle: async ({ github, repo, params, body }) => {
      const fields = await body();
      const number = Number(params[0]);
      const comment = requireString(fields, "body");
      github.addPullRequestComment(repo, number, comment);
      return json(201, { id: 1 });
    }
  }
];

export const startFakeGitHubServer = (
  github: FakeGitHub,
  options: FakeGitHubServerOptions = {}
): FakeGitHubServer => {
  const token = options.token ?? defaultToken;
  const maxPageSize = options.maxPageSize ?? 100;
  const requests: RecordedRequest[] = [];

  const app = options.app;
  const server = Bun.serve({
    port: 0,
    fetch: request => handle(request, { github, token, maxPageSize, requests, app })
  });

  return {
    url: server.url.origin,
    token,
    requests,
    stop: async () => {
      await server.stop(true);
    }
  };
};

interface ServerContext {
  github: FakeGitHub;
  token: string;
  maxPageSize: number;
  requests: RecordedRequest[];
  app: FakeAppOptions | undefined;
}

const handle = async (request: Request, context: ServerContext): Promise<Response> => {
  const url = new URL(request.url);
  context.requests.push({
    method: request.method,
    path: `${url.pathname}${url.search}`,
    headers: request.headers
  });

  if (isAppRoute(url.pathname)) {
    return handleAppRoute(request, url, context);
  }

  const bearer = /^Bearer (.+)$/.exec(request.headers.get("authorization") ?? "")?.[1];
  const issued = context.github.issuedTokens.find(candidate => candidate.token === bearer);
  if (bearer !== context.token && !issued) {
    return json(401, { message: "Bad credentials" });
  }

  if (url.pathname === "/installation/repositories" && request.method === "GET") {
    return listAccessibleRepos(request, url, context, issued?.installationId);
  }

  const target = /^\/repos\/([^/]+)\/([^/]+)(\/.*)?$/.exec(url.pathname);
  if (!target) {
    return json(404, { message: "Not Found" });
  }
  const owner = decodeURIComponent(target[1] ?? "");
  const name = decodeURIComponent(target[2] ?? "");
  const repo: RepoRef = `${owner}/${name}`;
  // A token minted for some repos is useless on any other, as on GitHub. One minted for none by name covers all.
  if (issued && issued.repositories.length > 0 && !issued.repositories.includes(name)) {
    return json(404, { message: "Not Found" });
  }
  const rest = target[3] ?? "";

  for (const route of routes) {
    const match = route.pattern.exec(rest);
    if (route.method !== request.method || !match) {
      continue;
    }
    const call: Call = {
      github: context.github,
      repo,
      params: match.slice(1),
      request,
      url,
      maxPageSize: context.maxPageSize,
      body: async () => (await request.json()) as Record<string, unknown>
    };
    try {
      return await route.handle(call);
    } catch (error) {
      if (error instanceof GitHubError) {
        return json(error.status, { message: error.message });
      }
      throw error;
    }
  }
  return json(404, { message: "Not Found" });
};

/** Routes that are authenticated as the app (with a JWT) rather than as an installation. */
const isAppRoute = (pathname: string): boolean => {
  return (
    pathname === "/app" ||
    pathname.startsWith("/app/") ||
    /^\/repos\/[^/]+\/[^/]+\/installation$/.test(pathname)
  );
};

/** What an installation token can see: the repos of its installation, narrowed to those it was minted for. */
const listAccessibleRepos = async (
  request: Request,
  url: URL,
  context: ServerContext,
  installationId: number | undefined
): Promise<Response> => {
  if (installationId === undefined) {
    return json(403, { message: "Resource not accessible by personal access token" });
  }
  try {
    const repos = await context.github.listInstallationRepos(installationId);
    const issued = context.github.issuedTokens.find(
      candidate => `Bearer ${candidate.token}` === request.headers.get("authorization")
    );
    const scope = issued?.repositories ?? [];
    const visible = repos.filter(
      repo => scope.length === 0 || scope.includes(repo.split("/")[1] ?? "")
    );
    const items = visible.map(full_name => ({ full_name }));
    return paginateRequest(url, context.maxPageSize, items, page => ({
      total_count: items.length,
      repositories: page
    }));
  } catch (error) {
    if (error instanceof GitHubError) {
      return json(error.status, { message: error.message });
    }
    throw error;
  }
};

/** The longest a JWT may live, which GitHub enforces. */
const maxJwtLifetimeSeconds = 10 * 60;

const handleAppRoute = async (
  request: Request,
  url: URL,
  context: ServerContext
): Promise<Response> => {
  const authenticated = await hasValidAppJwt(request, context.app);
  if (!authenticated) {
    return json(401, { message: "A JSON web token could not be decoded" });
  }

  try {
    if (request.method === "GET" && url.pathname === "/app") {
      const identity = await context.github.getApp();
      return json(200, { slug: identity.slug });
    }

    if (request.method === "GET" && url.pathname === "/app/installations") {
      const installations = await context.github.listInstallations();
      const items = installations.map(item => ({
        id: item.installationId,
        account: { login: item.account }
      }));
      return paginateRequest(url, context.maxPageSize, items, page => page);
    }

    const installation = /^\/repos\/([^/]+)\/([^/]+)\/installation$/.exec(url.pathname);
    if (request.method === "GET" && installation) {
      const owner = decodeURIComponent(installation[1] ?? "");
      const name = decodeURIComponent(installation[2] ?? "");
      const found = await context.github.getInstallationForRepo(`${owner}/${name}`);
      if (!found) {
        return json(404, { message: "Not Found" });
      }
      return json(200, { id: found.installationId });
    }

    const tokens = /^\/app\/installations\/(\d+)\/access_tokens$/.exec(url.pathname);
    if (request.method === "POST" && tokens) {
      const installationId = Number(tokens[1]);
      const fields = (await request.json()) as Record<string, unknown>;
      const repositories = stringArray(fields["repositories"]);
      const permissions = permissionMap(fields["permissions"]);
      const issued = await context.github.createInstallationToken(installationId, {
        repositories,
        permissions
      });
      return json(201, {
        token: issued.token,
        expires_at: issued.expiresAt,
        permissions,
        repository_selection: "selected"
      });
    }
  } catch (error) {
    if (error instanceof GitHubError) {
      return json(error.status, { message: error.message });
    }
    throw error;
  }
  return json(404, { message: "Not Found" });
};

const hasValidAppJwt = async (
  request: Request,
  app: FakeAppOptions | undefined
): Promise<boolean> => {
  const header = request.headers.get("authorization") ?? "";
  const token = /^Bearer (.+)$/.exec(header)?.[1];
  if (!app || token === undefined) {
    return false;
  }
  const now = app.now ?? (() => Date.now());
  try {
    const currentTime = now();
    const currentDate = new Date(currentTime);
    const { payload } = await jwtVerify(token, app.publicKey, {
      issuer: app.id,
      algorithms: ["RS256"],
      currentDate
    });
    const lifetime = (payload.exp ?? 0) - (payload.iat ?? 0);
    return lifetime > 0 && lifetime <= maxJwtLifetimeSeconds;
  } catch {
    return false;
  }
};

const stringArray = (value: unknown): string[] => {
  if (value === undefined) {
    return [];
  }
  if (!Array.isArray(value) || !value.every(item => typeof item === "string")) {
    throw new GitHubError(422, "Validation Failed: repositories must be a list of names");
  }
  return value as string[];
};

const permissionMap = (value: unknown): Record<string, "read" | "write"> => {
  const permissions: Record<string, "read" | "write"> = {};
  if (value === undefined) {
    return permissions;
  }
  if (typeof value !== "object" || value === null) {
    throw new GitHubError(422, "Validation Failed: permissions must be an object");
  }
  for (const [name, level] of Object.entries(value)) {
    if (level !== "read" && level !== "write") {
      throw new GitHubError(422, `Validation Failed: permission ${name} must be read or write`);
    }
    permissions[name] = level;
  }
  return permissions;
};

const json = (status: number, body: unknown, headers?: Headers): Response => {
  return Response.json(body, { status, headers });
};

/** Mirrors GitHub: `per_page` and `page` parameters, and a Link header pointing at the next page. */
const paginate = <T>(call: Call, items: T[], wrap: (page: T[]) => unknown): Response => {
  return paginateRequest(call.url, call.maxPageSize, items, wrap);
};

const paginateRequest = <T>(
  requestUrl: URL,
  maxPageSize: number,
  items: T[],
  wrap: (page: T[]) => unknown
): Response => {
  const rawPerPage = requestUrl.searchParams.get("per_page");
  const rawPage = requestUrl.searchParams.get("page");
  const requested = Number(rawPerPage ?? 30);
  const perPage = Math.min(requested, maxPageSize);
  const page = Number(rawPage ?? 1);
  const start = (page - 1) * perPage;
  const slice = items.slice(start, start + perPage);

  const headers = new Headers();
  if (start + perPage < items.length) {
    const next = new URL(requestUrl);
    const perPageText = String(perPage);
    const nextPageText = String(page + 1);
    next.searchParams.set("per_page", perPageText);
    next.searchParams.set("page", nextPageText);
    const nextUrl = next.toString();
    headers.set("link", `<${nextUrl}>; rel="next"`);
  }
  const body = wrap(slice);
  return json(200, body, headers);
};

const pullRequestJson = (pr: PullRequest) => ({
  number: pr.number,
  title: pr.title,
  // GitHub reports an empty description as null.
  body: pr.body === "" ? null : pr.body,
  state: pr.state,
  draft: pr.draft,
  merged_at: pr.merged ? "2026-01-01T00:00:00Z" : null,
  head: { ref: pr.headRef, sha: pr.headSha },
  base: { ref: pr.baseRef },
  user: { login: pr.authorLogin }
});

const decodePath = (encoded: string | undefined): string => {
  const segments = (encoded ?? "").split("/");
  const decoded = segments.map(segment => decodeURIComponent(segment));
  return decoded.join("/");
};

const requireString = (fields: Record<string, unknown>, key: string): string => {
  const value = fields[key];
  if (typeof value !== "string") {
    throw new GitHubError(422, `Validation Failed: ${key} is required`);
  }
  return value;
};

const optionalString = (fields: Record<string, unknown>, key: string): string | undefined => {
  const value = fields[key];
  return typeof value === "string" ? value : undefined;
};
