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

const pageSize = 100;

const appSchema = z.object({ slug: z.string() });
const installationSchema = z.object({ id: z.number() });
const installationItem = z.object({
  id: z.number(),
  account: z.object({ login: z.string() }).nullable()
});
const installationsSchema = z.array(installationItem);
const repoItem = z.object({ full_name: z.string() });
const accessibleReposSchema = z.object({ repositories: z.array(repoItem) });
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

  const mintToken = async (
    installationId: number,
    input: { repositories?: string[]; permissions: Record<string, "read" | "write"> }
  ) => {
    const target = `/app/installations/${installationId}/access_tokens`;
    const body = { repositories: input.repositories, permissions: input.permissions };
    return http.request("POST", target, accessTokenSchema, { body });
  };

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
      const data = await mintToken(installationId, input);
      return { token: data.token, expiresAt: data.expires_at };
    },

    listInstallations: async () => {
      const query = { per_page: pageSize };
      const items = await http.getPages(
        "/app/installations",
        query,
        installationsSchema,
        page => page
      );
      // An installation whose account is gone has nothing to sweep.
      return items.flatMap(item =>
        item.account === null ? [] : [{ installationId: item.id, account: item.account.login }]
      );
    },

    listInstallationRepos: async installationId => {
      // Which repos a token can see is a property of the token, so reading the list takes a token of the
      // installation's own, minted for the whole installation and able to do nothing but read metadata.
      const minted = await mintToken(installationId, { permissions: { metadata: "read" } });
      const asInstallation = createHttp({
        baseUrl: options.baseUrl,
        fetch: options.fetch,
        authorization: async () => `Bearer ${minted.token}`
      });
      const query = { per_page: pageSize };
      const target = "/installation/repositories";
      const repos = await asInstallation.getPages(
        target,
        query,
        accessibleReposSchema,
        page => page.repositories
      );
      return repos.map(repo => repo.full_name as RepoRef);
    }
  };
};

const repoPath = (repo: RepoRef): string => {
  const { owner, name } = splitRepo(repo);
  return `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(name)}`;
};
