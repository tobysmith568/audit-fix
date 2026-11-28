import type { PackageManager } from "../package-managers/package-manager";
import { findPackageManager } from "../package-managers/registry";

/** Every audit-fix branch starts with this, so PRs for them can be recognised by their head branch. */
export const auditFixBranchPrefix = "chore/audit-fix/";

/** The branch the pipeline pushes for a package manager, for example "chore/audit-fix/bun". */
export const auditFixBranch = (packageManagerId: string): string => {
  return `${auditFixBranchPrefix}${packageManagerId}`;
};

/**
 * The package manager an audit-fix branch belongs to, or undefined for any other branch, including one that
 * has the prefix but names a manager we do not support.
 */
export const packageManagerOfBranch = (branch: string): PackageManager | undefined => {
  if (!branch.startsWith(auditFixBranchPrefix)) {
    return undefined;
  }
  const id = branch.slice(auditFixBranchPrefix.length);
  return findPackageManager(id);
};

/** Every pipeline sync branch starts with this. It is a different prefix from the audit-fix branches, not a child of it. */
export const syncBranchPrefix = "chore/audit-fix-sync/";

/** The branch for one version of the pipeline, named by a short hash of what it would contain. */
export const syncBranch = (versionHash: string): string => {
  return `${syncBranchPrefix}${versionHash}`;
};
