import { findTargets, maxTargets } from "./find-targets";
import { normaliseLockfilePath, parseLockfilePath } from "./lockfile-path";
import { inDirectory, lockfilePath, type Target } from "./target";
import { targetKey } from "./target-key";

/*
 * Which lockfiles a repo's config should list, given the repo's files and what the config says now.
 *
 * Whatever is listed and still exists stays, because the list is the repo's own: it may name a lockfile in a place
 * that is never searched. Lockfiles that are gone are dropped. Lockfiles found in the repo that are not listed
 * are added, unless the config ignores them. Entries this does not understand are not its business, so they are
 * neither kept nor counted.
 */

export interface DesiredTargetsInput {
  /** Every file in the repo. */
  paths: readonly string[];
  /** The paths in the config's `lockfiles`, as written. */
  listed: readonly string[];
  /** The paths in the config's `ignore`, as written. */
  ignored: readonly string[];
}

export type DesiredTargets =
  { kind: "targets"; targets: Target[] } | { kind: "skip"; reason: string };

export const desiredTargets = (input: DesiredTargetsInput): DesiredTargets => {
  const files = new Set(input.paths);
  const listed = recognised(input.listed);
  const kept = listed.filter(target => isComplete(target, files));

  const ignoredPaths = input.ignored.map(entry => normaliseLockfilePath(entry));
  const ignored = new Set(ignoredPaths);
  const keptPaths = kept.map(target => lockfilePath(target));
  const known = new Set(keptPaths);
  const found = findTargets(input.paths).filter(target => {
    const path = lockfilePath(target);
    return !known.has(path) && !ignored.has(path);
  });

  const targets = [...kept, ...found];
  if (targets.length > maxTargets) {
    return {
      kind: "skip",
      reason: `the repository has ${targets.length} lockfiles, more than the ${maxTargets} audit-fix handles`
    };
  }
  const clash = firstKeyClash(targets);
  if (clash !== null) {
    return { kind: "skip", reason: clash };
  }
  return { kind: "targets", targets };
};

/** The listed entries that are supported lockfiles, as targets, without repeats and in the order written. */
export const recognised = (entries: readonly string[]): Target[] => {
  const seen = new Set<string>();
  const targets: Target[] = [];
  for (const entry of entries) {
    const target = parseLockfilePath(entry);
    if (target === null) {
      continue;
    }
    const path = lockfilePath(target);
    if (seen.has(path)) {
      continue;
    }
    seen.add(path);
    targets.push(target);
  }
  return targets;
};

const isComplete = (target: Target, files: ReadonlySet<string>): boolean => {
  return target.manager.trackedFiles.every(file => {
    const path = inDirectory(target.directory, file);
    return files.has(path);
  });
};

/** Two lockfiles whose names would make the same branch cannot both be fixed, so none is proposed. */
const firstKeyClash = (targets: readonly Target[]): string | null => {
  const byKey = new Map<string, string>();
  for (const target of targets) {
    const key = targetKey(target);
    const path = lockfilePath(target);
    const other = byKey.get(key);
    if (other !== undefined) {
      return `${other} and ${path} would both use the branch name ${key}`;
    }
    byKey.set(key, path);
  }
  return null;
};
