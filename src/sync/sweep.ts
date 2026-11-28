import type { Config } from "../config/config";
import type { AppGitHub } from "../github/github";
import type { Logger } from "../platform/logger";
import type { WorkQueue } from "../platform/work-queue";
import type { SyncJob } from "./jobs";

/**
 * The scheduled sweep. A new version of the Worker changes what pipelines should look like without a single event
 * reaching any repo, and an installation that predates the Worker has repos nobody has looked at, so on a schedule
 * every installation is queued to be looked at. It only lists installations: a long list of repos is the next
 * step's job, so that no single invocation has to find them all and queue them all.
 */

export interface SweepDeps {
  config: Pick<Config, "allowedOwners">;
  logger: Logger;
  appGitHub: AppGitHub;
  queue: WorkQueue<SyncJob>;
}

export const runSweep = async (deps: SweepDeps): Promise<void> => {
  const installations = await deps.appGitHub.listInstallations();
  const wanted = installations.filter(installation => {
    const account = installation.account.toLowerCase();
    return deps.config.allowedOwners.includes(account);
  });

  const jobs: SyncJob[] = wanted.map(installation => ({
    kind: "sync-installation",
    installationId: installation.installationId
  }));
  if (jobs.length > 0) {
    await deps.queue.sendBatch(jobs);
  }
  deps.logger.info("sweep queued", {
    installations: jobs.length,
    skipped: installations.length - jobs.length
  });
};
