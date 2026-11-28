import { packageManagers } from "../package-managers/registry";
import type { PushActivity } from "../webhooks/events";
import { pipelinePath } from "../workflow/pipeline-path";

/**
 * Whether a push is one that could change what a repo's pipeline should be. Every push to every branch arrives,
 * and almost none of them matter, so this looks only at what the payload already says.
 *
 * A push to the default branch matters when it adds or removes a lockfile at the repo root (the pipeline's job set
 * follows the lockfiles) or touches the pipeline file itself (it may have drifted). Changing a lockfile does not
 * matter: every merged audit-fix pull request does that.
 */

export type SyncTrigger = { kind: "sync" } | { kind: "skip"; reason: string };

export const pushRequestsSync = (push: PushActivity): SyncTrigger => {
  if (push.branch === null || push.branch !== push.defaultBranch) {
    return { kind: "skip", reason: "the push is not to the default branch" };
  }
  if (push.deleted) {
    return { kind: "skip", reason: "the default branch was deleted" };
  }
  // The payload lists a limited number of commits, so with that many there may be changes it does not show.
  if (push.changes.incomplete) {
    return { kind: "sync" };
  }

  const lockfiles = packageManagers.map(manager => manager.lockfile);
  const addedOrRemoved = [...push.changes.added, ...push.changes.removed];
  if (addedOrRemoved.some(path => lockfiles.includes(path))) {
    return { kind: "sync" };
  }

  const touched = [...push.changes.added, ...push.changes.removed, ...push.changes.modified];
  if (touched.includes(pipelinePath)) {
    return { kind: "sync" };
  }
  return {
    kind: "skip",
    reason: "no lockfile was added or removed, and the pipeline file was not touched"
  };
};
