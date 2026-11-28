import type { MergeMethod } from "../github/github";

/**
 * GitHub's merge endpoint has no "use the repo's default": leave the method out and it makes a plain merge
 * commit, then refuses with 405 if the repo has that disabled. So there is no setting for this: we pick from the
 * methods the repo allows, preferring the tidiest history.
 */
const preference: readonly MergeMethod[] = ["squash", "rebase", "merge"];

/** The preferred method the repo allows, or null when it allows none of them. */
export const chooseMergeMethod = (allowed: readonly MergeMethod[]): MergeMethod | null => {
  return preference.find(method => allowed.includes(method)) ?? null;
};
