import { lockfilePath, type Target } from "./target";

/*
 * The name a lockfile goes by in the pipeline: its patch artifact and its branch. It has to be safe in a git ref and
 * in an artifact name, and flat (git cannot hold both chore/audit-fix/a and chore/audit-fix/a/b), so it is the
 * lockfile's path with every run of characters other than letters and digits turned into a dash.
 *
 * The generated plan step computes the same key with yq, and the two are tested against each other.
 */

/** For the lockfile at "apps/web/bun.lock", "apps-web-bun-lock". */
export const targetKey = (target: Target): string => {
  const path = lockfilePath(target);
  return lockfileSlug(path);
};

/** Each run of characters other than letters and digits becomes one "-". */
const lockfileSlug = (path: string): string => {
  return path.replace(/[^A-Za-z0-9]+/g, "-");
};
