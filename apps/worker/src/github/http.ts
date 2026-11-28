import { z } from "zod";
import { GitHubError } from "./github";

/** The part of fetch we use, so tests can substitute their own. */
export type FetchLike = (url: URL, init: RequestInit) => Promise<Response>;

export interface HttpOptions {
  /** For example https://api.github.com. */
  baseUrl: string;
  /** Defaults to the global fetch. Tests inject their own. */
  fetch?: FetchLike | undefined;
  /** The Authorization header value for each request, so an app can sign a fresh JWT every time. */
  authorization: () => Promise<string>;
}

export interface RequestOptions {
  query?: Record<string, string | number> | undefined;
  body?: unknown;
}

const apiVersion = "2022-11-28";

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

export const createHttp = (options: HttpOptions) => {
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
      authorization: await options.authorization(),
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
