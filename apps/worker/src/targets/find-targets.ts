import { packageManagers } from "../package-managers/registry";
import { inDirectory, type Target } from "./target";

/*
 * Finding the lockfiles in a repo from its list of files. A directory is a target for a manager when every one of
 * the manager's tracked files is there, so a lockfile with no package.json beside it (a test fixture, say) is not.
 * Some places are never searched: dependencies and vendored code are not the repo's to fix, and neither are fixtures.
 */

/** The most lockfiles one repo may have. The pipeline's matrix allows 256, and a repo past this is not one to guess about. */
export const maxTargets = 100;

/** A directory with one of these names, at any depth, is not searched. Directories that start with "." are not either. */
const ignoredDirectoryNames: readonly string[] = [
  "node_modules",
  "vendor",
  "fixtures",
  "__fixtures__",
  "testdata"
];

/**
 * Every target among the files, root first and then by directory, and in registry order within a directory.
 * Nothing in an ignored location is returned.
 */
export const findTargets = (paths: readonly string[]): Target[] => {
  const files = new Set(paths);
  const directories = new Set<string>();
  for (const path of paths) {
    if (isIgnoredLocation(path)) {
      continue;
    }
    const directory = directoryOf(path);
    directories.add(directory);
  }

  const targets: Target[] = [];
  for (const directory of [...directories].sort(compareDirectories)) {
    for (const manager of packageManagers) {
      const complete = manager.trackedFiles.every(file => {
        const path = inDirectory(directory, file);
        return files.has(path);
      });
      if (complete) {
        targets.push({ manager, directory });
      }
    }
  }
  return targets;
};

/** Whether a file is in a place that is never searched for lockfiles. */
export const isIgnoredLocation = (path: string): boolean => {
  const segments = path.split("/");
  const directories = segments.slice(0, -1);
  return directories.some(
    segment => segment.startsWith(".") || ignoredDirectoryNames.includes(segment)
  );
};

/**
 * Whether this path is a lockfile we support, somewhere it would be searched. A push that adds or removes one could
 * change what the repo's targets are.
 */
export const isCandidateLockfile = (path: string): boolean => {
  if (isIgnoredLocation(path)) {
    return false;
  }
  const fileName = path.slice(path.lastIndexOf("/") + 1);
  return packageManagers.some(manager => manager.lockfile === fileName);
};

const directoryOf = (path: string): string => {
  const separator = path.lastIndexOf("/");
  return separator === -1 ? "" : path.slice(0, separator);
};

const compareDirectories = (a: string, b: string): number => {
  if (a === b) {
    return 0;
  }
  if (a === "") {
    return -1;
  }
  if (b === "") {
    return 1;
  }
  return a < b ? -1 : 1;
};
