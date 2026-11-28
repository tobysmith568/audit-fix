import type { PackageManager } from "../package-managers/package-manager";
import { pipelinePath } from "../workflow/pipeline-path";

/** What a pull request that proposes a pipeline change says, written for whoever finds it in their repo. */

/**
 * What a proposal's title starts with once audit-fix has closed it because a newer one replaced it. That is how a
 * proposal that was replaced is told from one that a person closed, which declines it: both are closed and unmerged.
 */
export const supersededTitlePrefix = "[Superseded] ";

export const isSuperseded = (title: string): boolean => title.startsWith(supersededTitlePrefix);

export type SyncChange = "create" | "update" | "remove";

export interface SyncPullRequestText {
  title: string;
  body: string;
  /** The message of the commit that changes the file. */
  commitMessage: string;
}

export const syncPullRequestText = (
  change: SyncChange,
  managers: readonly PackageManager[]
): SyncPullRequestText => {
  const lockfiles = managers.map(manager => `\`${manager.lockfile}\``).join(", ");
  const file = `\`${pipelinePath}\``;
  const neverMerged =
    "This pull request is never merged automatically. Closing it declines it, and audit-fix will not propose the same thing again.";

  if (change === "create") {
    return {
      title: "Add the audit-fix pipeline",
      commitMessage: "chore(ci): add the audit-fix pipeline",
      body: [
        `This repository has ${lockfiles}, so audit-fix can keep its dependencies free of known vulnerabilities, but it has no audit-fix pipeline yet. This pull request adds ${file}.`,
        "Once it is merged, the pipeline runs on a weekday schedule. It runs the package manager's own audit fix and, when that changes something, a pull request with the result is opened. Those pull requests are merged automatically once their checks pass.",
        neverMerged,
        `The file is generated, so please do not edit it by hand. If it ever drifts from what is generated, a pull request restoring it is opened.`
      ].join("\n\n")
    };
  }

  if (change === "update") {
    return {
      title: "Update the audit-fix pipeline",
      commitMessage: "chore(ci): update the audit-fix pipeline",
      body: [
        `${file} no longer matches what audit-fix generates for this repository (it covers ${lockfiles}). This pull request brings it back in line. The diff shows exactly what changes.`,
        neverMerged,
        "The file is generated, so a change made by hand is replaced by the generated version. Formatting, comments and the versions that actions are pinned to do not count as a change."
      ].join("\n\n")
    };
  }

  return {
    title: "Remove the audit-fix pipeline",
    commitMessage: "chore(ci): remove the audit-fix pipeline",
    body: [
      `This repository no longer has a lockfile that audit-fix supports, so ${file} has nothing to fix. This pull request removes it.`,
      neverMerged,
      "If a supported lockfile is added again later, a pull request adding the pipeline back is opened."
    ].join("\n\n")
  };
};
