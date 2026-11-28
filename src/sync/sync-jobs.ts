import { isAllowedOwner } from "../config/is-allowed-owner";
import { GitHubError } from "../github/github";
import type { WorkQueue } from "../platform/work-queue";
import { parseSyncJob, syncRepoJob, type SyncJob } from "./jobs";
import { syncRepo, type SyncDeps } from "./sync-handler";

/**
 * Running what comes out of the queue. Fan-out is the reason the queue exists: every repo is its own message, so
 * its work gets its own invocation, and its own budget of requests, however many repos an installation has.
 */

export interface SyncJobDeps extends SyncDeps {
  queue: WorkQueue<SyncJob>;
}

export const runSyncJob = async (job: SyncJob, deps: SyncJobDeps): Promise<void> => {
  if (job.kind === "sync-repo") {
    await syncRepo(job.repo, job.installationId, deps);
    return;
  }
  await queueInstallationRepos(job.installationId, deps);
};

const queueInstallationRepos = async (installationId: number, deps: SyncJobDeps): Promise<void> => {
  const logger = deps.logger.child({ installationId });
  let repos;
  try {
    repos = await deps.appGitHub.listInstallationRepos(installationId);
  } catch (error) {
    // An installation that was removed, or is suspended, has nothing to sweep.
    if (error instanceof GitHubError && [403, 404].includes(error.status)) {
      logger.warn("installation skipped", {
        reason: `the installation is not available (${error.status})`
      });
      return;
    }
    throw error;
  }

  const wanted = repos.filter(repo => isAllowedOwner(repo, deps.config.allowedOwners));
  const jobs = wanted.map(repo => syncRepoJob(repo, installationId));
  if (jobs.length > 0) {
    await deps.queue.sendBatch(jobs);
  }
  logger.info("installation queued", {
    repositories: jobs.length,
    skipped: repos.length - jobs.length
  });
};

/** A message as the queue delivers it. */
export interface QueueMessage {
  body: unknown;
  ack(): void;
  retry(options?: { delaySeconds?: number }): void;
}

/** How long to wait before a failed job is tried again. */
const retryDelaySeconds = 60;

/**
 * Runs each message on its own, so one failure never costs the others their turn. A message that cannot be
 * understood is acknowledged (it never will be), and one whose work failed is retried later by the queue,
 * which gives up after its configured number of attempts.
 */
export const consumeSyncMessages = async (
  messages: readonly QueueMessage[],
  deps: SyncJobDeps
): Promise<void> => {
  for (const message of messages) {
    const parsed = parseSyncJob(message.body);
    if (!parsed.ok) {
      deps.logger.error("queue message not understood", { problems: parsed.problems });
      message.ack();
      continue;
    }
    try {
      await runSyncJob(parsed.job, deps);
      message.ack();
    } catch (error) {
      const text = error instanceof Error ? error.message : String(error);
      deps.logger.error("sync job failed", { job: parsed.job, error: text });
      message.retry({ delaySeconds: retryDelaySeconds });
    }
  }
};
