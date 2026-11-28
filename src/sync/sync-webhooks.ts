import type { Config } from "../config/config";
import { isAllowedOwner } from "../config/is-allowed-owner";
import type { Logger } from "../platform/logger";
import type { WorkQueue } from "../platform/work-queue";
import type { InstallationActivity, PushActivity } from "../webhooks/events";
import { syncRepoJob, type SyncJob } from "./jobs";
import { pushRequestsSync } from "./sync-triggers";

/**
 * What the webhooks that can change a pipeline's needs do: nothing but queue the work. Looking at a repo costs
 * requests, and a single install can name hundreds of repos, so no event handler does it inline.
 */

export interface SyncWebhookDeps {
  config: Pick<Config, "allowedOwners">;
  logger: Logger;
  queue: WorkQueue<SyncJob>;
}

export const handleSyncPush = async (push: PushActivity, deps: SyncWebhookDeps): Promise<void> => {
  const logger = deps.logger.child({ repository: push.repo });

  const trigger = pushRequestsSync(push);
  if (trigger.kind === "skip") {
    logger.debug("push does not need a sync", { reason: trigger.reason });
    return;
  }
  if (push.installationId === null) {
    logger.warn("sync not queued", { reason: "the delivery has no installation" });
    return;
  }
  if (!isAllowedOwner(push.repo, deps.config.allowedOwners)) {
    logger.warn("sync not queued", { reason: "the repository's owner is not allowed" });
    return;
  }
  const job = syncRepoJob(push.repo, push.installationId);
  await deps.queue.send(job);
  logger.info("sync queued", { reason: "the push changed what the pipeline should be" });
};

export const handleInstallation = async (
  activity: InstallationActivity,
  deps: SyncWebhookDeps
): Promise<void> => {
  const logger = deps.logger.child({ installationId: activity.installationId });

  if (activity.wholeInstallation) {
    await deps.queue.send({ kind: "sync-installation", installationId: activity.installationId });
    logger.info("installation queued", { reason: "the event does not say which repos changed" });
    return;
  }

  const wanted = activity.repos.filter(repo => isAllowedOwner(repo, deps.config.allowedOwners));
  const jobs = wanted.map(repo => syncRepoJob(repo, activity.installationId));
  if (jobs.length > 0) {
    await deps.queue.sendBatch(jobs);
  }
  logger.info("repositories queued", {
    queued: jobs.length,
    skipped: activity.repos.length - jobs.length
  });
};
