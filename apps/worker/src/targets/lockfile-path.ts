import { managerOfLockfile } from "../package-managers/registry";
import type { Target } from "./target";

/*
 * The rule for a lockfile path that the Worker writes into .audit-fix.yml, or reads from it. The pipeline is more
 * forgiving: it only needs to find a package manager for a path, and passes the path to commands as a quoted value, so
 * a path that does not work fails its own run. The Worker never proposes one that would.
 */

const allowedCharacters = /^[A-Za-z0-9._@+/-]+$/;

/**
 * The path as it is written without a leading "./", or null when it is not a path we accept: characters outside
 * letters, digits and `._@+-/`, a leading "/" or "-", an empty or "." segment, or any "..".
 */
export const normaliseLockfilePath = (raw: string): string | null => {
  const path = raw.startsWith("./") ? raw.slice(2) : raw;
  if (!allowedCharacters.test(path) || path.startsWith("-") || path.includes("..")) {
    return null;
  }
  const segments = path.split("/");
  if (segments.some(segment => segment === "" || segment === ".")) {
    return null;
  }
  return path;
};

/**
 * The target a lockfile path names, or null when the path is not acceptable, the file is not a lockfile we support,
 * or the directory has no letter or digit in it (so no branch name could be made from it).
 */
export const parseLockfilePath = (raw: string): Target | null => {
  const path = normaliseLockfilePath(raw);
  if (path === null) {
    return null;
  }
  const separator = path.lastIndexOf("/");
  const directory = separator === -1 ? "" : path.slice(0, separator);
  const fileName = path.slice(separator + 1);
  const manager = managerOfLockfile(fileName);
  if (manager === undefined) {
    return null;
  }
  if (directory !== "" && !/[A-Za-z0-9]/.test(directory)) {
    return null;
  }
  return { manager, directory };
};
