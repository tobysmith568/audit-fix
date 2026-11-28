import { splitRepo, type RepoRef } from "../github/github";

/**
 * Whether a repo belongs to an account this deployment serves. The app may be installed on accounts that are
 * not on the list (an app can be made installable by anyone), and nothing here should act for them.
 */
export const isAllowedOwner = (repo: RepoRef, allowedOwners: readonly string[]): boolean => {
  const { owner } = splitRepo(repo);
  const normalised = owner.toLowerCase();
  return allowedOwners.includes(normalised);
};
