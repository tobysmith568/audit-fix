import { splitRepo, type AppGitHub, type InstallationGitHub, type RepoRef } from "./github";

/**
 * How a handler acts on one repo: a token minted for that repo alone, with only the permissions the handler's
 * job needs, wrapped in a client. The app's own credentials never reach a handler, and nothing a handler holds
 * can touch another repo or do more than it was asked for.
 */

export interface InstallationAccessDeps {
  appGitHub: AppGitHub;
  /** Builds a client that acts with the given installation token. */
  installationGitHub: (token: string) => InstallationGitHub;
}

export type Permissions = Record<string, "read" | "write">;

export const installationClientFor = async (
  deps: InstallationAccessDeps,
  installationId: number,
  repo: RepoRef,
  permissions: Permissions
): Promise<InstallationGitHub> => {
  const { name } = splitRepo(repo);
  const issued = await deps.appGitHub.createInstallationToken(installationId, {
    repositories: [name],
    permissions
  });
  return deps.installationGitHub(issued.token);
};
