/**
 * Every audit-fix branch starts with this, so PRs for them can be recognised by their head branch. What follows is
 * the key of the lockfile it fixes, for example "chore/audit-fix/apps-web-bun-lock".
 */
export const auditFixBranchPrefix = "chore/audit-fix/";

/** What follows the prefix: letters, digits and dashes, which is all a key is made of. */
const keyShape = /^[A-Za-z0-9-]+$/;

/**
 * Whether a branch is shaped like one the pipeline pushes. The name says nothing the files do not (it is the path of
 * the lockfile), so what a pull request from it may change is decided from the files, not from the name.
 */
export const isAuditFixBranch = (branch: string): boolean => {
  if (!branch.startsWith(auditFixBranchPrefix)) {
    return false;
  }
  const key = branch.slice(auditFixBranchPrefix.length);
  return keyShape.test(key);
};

/** Every pipeline sync branch starts with this. It is a different prefix from the audit-fix branches, not a child of it. */
export const syncBranchPrefix = "chore/audit-fix-sync/";

/** The branch for one version of the pipeline, named by a short hash of what it would contain. */
export const syncBranch = (versionHash: string): string => {
  return `${syncBranchPrefix}${versionHash}`;
};
