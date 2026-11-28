import { z } from "zod";
import type { Clock } from "../platform/clock";
import { signAppJwt } from "./app-auth";
import { splitRepo, type AppGitHub, type RepoRef } from "./github";
import { createHttp, type FetchLike } from "./http";

export interface AppClientOptions {
  /** For example https://api.github.com. */
  baseUrl: string;
  appId: string;
  /** PKCS#1 or PKCS#8 PEM. */
  privateKey: string;
  clock: Clock;
  /** Defaults to the global fetch. Tests inject their own. */
  fetch?: FetchLike;
}

const appSchema = z.object({ slug: z.string() });
const installationSchema = z.object({ id: z.number() });
const accessTokenSchema = z.object({ token: z.string(), expires_at: z.string() });

/**
 * The real AppGitHub, speaking REST over fetch and authenticating as the app. A fresh JWT is signed for every
 * request, which is cheap and means no cached credential can expire underneath a long-lived isolate.
 * Every response is validated before it is trusted, and a token is never logged or put in an error message.
 */
export const createAppGitHub = (options: AppClientOptions): AppGitHub => {
  const http = createHttp({
    baseUrl: options.baseUrl,
    fetch: options.fetch,
    authorization: async () => {
      const jwt = await signAppJwt({
        appId: options.appId,
        privateKey: options.privateKey,
        clock: options.clock
      });
      return `Bearer ${jwt}`;
    }
  });

  return {
    getApp: async () => {
      const data = await http.request("GET", "/app", appSchema);
      return { slug: data.slug, botLogin: `${data.slug}[bot]` };
    },

    getInstallationForRepo: async repo => {
      const data = await http.requestOrNull(
        "GET",
        `${repoPath(repo)}/installation`,
        installationSchema
      );
      return data === null ? null : { installationId: data.id };
    },

    createInstallationToken: async (installationId, input) => {
      const target = `/app/installations/${installationId}/access_tokens`;
      const body = { repositories: input.repositories, permissions: input.permissions };
      const data = await http.request("POST", target, accessTokenSchema, { body });
      return { token: data.token, expiresAt: data.expires_at };
    }
  };
};

const repoPath = (repo: RepoRef): string => {
  const { owner, name } = splitRepo(repo);
  return `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(name)}`;
};
