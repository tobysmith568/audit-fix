/** Every audit-fix branch starts with this, so PRs for them can be recognised by their head branch. */
export const auditFixBranchPrefix = "chore/audit-fix/";

/** The branch the pipeline pushes for a package manager, for example "chore/audit-fix/bun". */
export const auditFixBranch = (packageManagerId: string): string => {
  return `${auditFixBranchPrefix}${packageManagerId}`;
};
