import type { PackageManager } from "../package-managers/package-manager";

/*
 * A target is one lockfile that audit-fix keeps clean: a package manager, and the directory its lockfile is in.
 * Everything a manager describes (its tracked files, its steps) is relative to that directory.
 */

export interface Target {
  manager: PackageManager;
  /** Relative to the repo root, with no leading or trailing slash. The empty string is the root. */
  directory: string;
}

/** The lockfile's path from the repo root, for example "apps/web/bun.lock". */
export const lockfilePath = (target: Target): string => {
  return inDirectory(target.directory, target.manager.lockfile);
};

/** A file of a directory, as a path from the repo root. */
export const inDirectory = (directory: string, file: string): string => {
  return directory === "" ? file : `${directory}/${file}`;
};

/**
 * The directory a path is a tracked file of for this manager (the empty string for the root), or null when the path
 * is not one of the manager's tracked files in any directory. "apps/web/package.json" is a tracked file of
 * "apps/web", and "README.md" is not a tracked file at all.
 */
export const directoryOfTrackedFile = (manager: PackageManager, path: string): string | null => {
  for (const file of manager.trackedFiles) {
    if (path === file) {
      return "";
    }
    if (path.endsWith(`/${file}`)) {
      return path.slice(0, path.length - file.length - 1);
    }
  }
  return null;
};
