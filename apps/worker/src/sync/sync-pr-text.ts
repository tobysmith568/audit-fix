import { repoConfigPath } from "../repo-config/repo-config";
import { pipelinePath } from "../workflow/pipeline-path";

/* What a pull request that proposes a pipeline or config change says, written for whoever finds it in their repo. */

/**
 * What a proposal's title starts with once audit-fix has closed it because a newer one replaced it. That is how a
 * proposal that was replaced is told from one that a person closed, which declines it: both are closed and unmerged.
 */
export const supersededTitlePrefix = "[Superseded] ";

export const isSuperseded = (title: string): boolean => title.startsWith(supersededTitlePrefix);

export type SyncChange = "create" | "update" | "remove";

/** What a proposal changes, which is all its text needs to know. */
export interface SyncSummary {
  change: SyncChange;
  /** Whether the pipeline file is part of the change. */
  pipeline: boolean;
  /** Lockfiles the change adds to the config, as paths from the repo root. */
  added: readonly string[];
  /** Lockfiles the change takes out of the config. */
  removed: readonly string[];
  /** Every lockfile that will be fixed once the change is merged. */
  lockfiles: readonly string[];
  /** Whether commit messages are written as conventional commits. Titles are the same either way. */
  conventionalCommits: boolean;
}

export interface SyncPullRequestText {
  title: string;
  body: string;
  /** The message of the commit that changes the pipeline file. */
  commitMessage: string;
  /** The message of the commit that changes the config file. */
  configCommitMessage: string;
}

export const syncPullRequestText = (summary: SyncSummary): SyncPullRequestText => {
  const configChanged = summary.added.length > 0 || summary.removed.length > 0;
  const pipeline = `\`${pipelinePath}\``;
  const config = `\`${repoConfigPath}\``;
  const neverMerged =
    "This pull request is never merged automatically. Closing it declines it, and audit-fix will not propose the same thing again.";
  const lockfileList = summary.lockfiles.map(path => `- \`${path}\``).join("\n");
  const message = (conventional: string, plain: string): string => {
    return summary.conventionalCommits ? conventional : plain;
  };
  const configCommitMessage = message(
    "chore(ci): update the lockfiles audit-fix fixes",
    "Update the lockfiles audit-fix fixes"
  );

  if (summary.change === "remove") {
    return {
      title: "Remove the audit-fix pipeline",
      commitMessage: message(
        "chore(ci): remove the audit-fix pipeline",
        "Remove the audit-fix pipeline"
      ),
      configCommitMessage,
      body: [
        `This repository no longer has a lockfile that audit-fix supports, so ${pipeline} has nothing to fix. This pull request removes it.`,
        neverMerged,
        "If a supported lockfile is added again later, a pull request adding the pipeline back is opened."
      ].join("\n\n")
    };
  }

  const changes: string[] = [];
  if (summary.pipeline) {
    changes.push(pipeline);
  }
  if (configChanged) {
    changes.push(config);
  }
  const files = changes.join(" and ");

  const lockfilesText = [
    "These are the lockfiles audit-fix will fix, each in a pull request of its own:",
    lockfileList
  ].join("\n\n");
  const configText = configChanged
    ? [
        `${config} lists the lockfiles to fix${describeEdits(summary)}. To say that a lockfile must never be proposed, list it under \`ignore:\` in that file, or close this pull request to decline just this change.`
      ]
    : [];

  if (summary.change === "create") {
    return {
      title: "Add the audit-fix pipeline",
      commitMessage: message("chore(ci): add the audit-fix pipeline", "Add the audit-fix pipeline"),
      configCommitMessage: message(
        "chore(ci): list the lockfiles audit-fix fixes",
        "List the lockfiles audit-fix fixes"
      ),
      body: [
        `This repository has lockfiles that audit-fix can keep free of known vulnerabilities, but it has no audit-fix pipeline yet. This pull request adds ${files}.`,
        lockfilesText,
        "Once it is merged, the pipeline runs on a weekday schedule. It runs each package manager's own audit fix and, when that changes something, a pull request with the result is opened. Those pull requests are merged automatically once their checks pass.",
        ...configText,
        neverMerged,
        `${pipeline} is generated, so please do not edit it by hand. If it ever drifts from what is generated, a pull request restoring it is opened.`
      ].join("\n\n")
    };
  }

  const pipelineText = summary.pipeline
    ? [
        `${pipeline} no longer matches what audit-fix generates. This pull request brings it back in line. The diff shows exactly what changes. The file is generated, so a change made by hand is replaced by the generated version. Formatting, comments and the versions that actions are pinned to do not count as a change.`
      ]
    : [];
  return {
    title: updateTitle(summary.pipeline, configChanged),
    commitMessage: message(
      "chore(ci): update the audit-fix pipeline",
      "Update the audit-fix pipeline"
    ),
    configCommitMessage,
    body: [
      `This pull request changes ${files}.`,
      ...pipelineText,
      ...configText,
      lockfilesText,
      neverMerged
    ].join("\n\n")
  };
};

const updateTitle = (pipeline: boolean, config: boolean): string => {
  if (pipeline && config) {
    return "Update the audit-fix pipeline and lockfiles";
  }
  return pipeline ? "Update the audit-fix pipeline" : "Update the lockfiles audit-fix fixes";
};

const describeEdits = (summary: SyncSummary): string => {
  const parts: string[] = [];
  if (summary.added.length > 0) {
    parts.push(`this pull request adds ${paths(summary.added)}`);
  }
  if (summary.removed.length > 0) {
    parts.push(`it removes ${paths(summary.removed)}, which no longer exists`);
  }
  return ` (${parts.join(", and ")})`;
};

const paths = (list: readonly string[]): string => {
  return list.map(path => `\`${path}\``).join(", ");
};
