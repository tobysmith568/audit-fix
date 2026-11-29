import { bun } from "./bun";
import { npm } from "./npm";
import type { PackageManager } from "./package-manager";

/**
 * The only list of supported package managers, in the order they are generated and reported.
 * Everything else iterates this; nothing else names a manager.
 */
export const packageManagers: readonly PackageManager[] = [bun, npm];

export const findPackageManager = (id: string): PackageManager | undefined => {
  return packageManagers.find(manager => manager.id === id);
};

/**
 * The manager that owns a lockfile of this exact file name, for example "bun.lock", wherever in a repo it is.
 * Lockfiles we do not support (for example pnpm-lock.yaml) are simply not recognised.
 */
export const managerOfLockfile = (fileName: string): PackageManager | undefined => {
  return packageManagers.find(manager => manager.lockfile === fileName);
};
