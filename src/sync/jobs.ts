import { z } from "zod";
import type { RepoRef } from "../github/github";

/**
 * The work that goes through the queue. A message is parsed when it comes out, because a queue is a boundary like
 * any other: a malformed or out-of-date message must be dropped with a log, not crash a handler.
 */

const repoName = z
  .string()
  .regex(/^[\w.-]+\/[\w.-]+$/)
  .transform(value => value as RepoRef);

export const syncJobSchema = z.discriminatedUnion("kind", [
  /** Bring one repo's pipeline up to date. */
  z.object({ kind: z.literal("sync-repo"), repo: repoName, installationId: z.number() }),
  /** Find every repo an installation covers and queue a sync for each. */
  z.object({ kind: z.literal("sync-installation"), installationId: z.number() })
]);

export type SyncJob = z.output<typeof syncJobSchema>;

export type ParsedJob = { ok: true; job: SyncJob } | { ok: false; problems: string[] };

export const parseSyncJob = (message: unknown): ParsedJob => {
  const result = syncJobSchema.safeParse(message);
  if (result.success) {
    return { ok: true, job: result.data };
  }
  const problems = result.error.issues.map(issue => `${issue.path.join(".")}: ${issue.message}`);
  return { ok: false, problems };
};

export const syncRepoJob = (repo: RepoRef, installationId: number): SyncJob => ({
  kind: "sync-repo",
  repo,
  installationId
});
