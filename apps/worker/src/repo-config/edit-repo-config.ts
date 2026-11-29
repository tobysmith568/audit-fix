import { isSeq, parseDocument, YAMLSeq, type Document } from "yaml";
import { normaliseLockfilePath } from "../targets/lockfile-path";
import { repoConfigSchemaUrl } from "./repo-config";

/*
 * Writing the config file: a new one, or an edit to a person's own. An edit only touches the `lockfiles` list, and
 * only the entries it is told to remove or add, so everything else in the file stays exactly as it was written,
 * comments included.
 */

export interface RepoConfigEdit {
  /** Lockfile paths to add to `lockfiles`, from the repo root. */
  add: readonly string[];
  /** Lockfile paths to take out of `lockfiles`, from the repo root. Entries written differently ("./a" and "a") match. */
  remove: readonly string[];
}

const header = [
  `# yaml-language-server: $schema=${repoConfigSchemaUrl}`,
  "",
  "# The lockfiles that audit-fix keeps free of known vulnerabilities, as paths from the repository root.",
  "# audit-fix proposes a pull request to this file when a lockfile is added or removed. It is never merged for you.",
  "#",
  "# To say that a lockfile must never be proposed, list it under ignore:",
  "#",
  "#   ignore:",
  "#     - ./path/to/bun.lock"
];

const conventionalCommitsComment = [
  "# Whether audit-fix writes commit messages and pull request titles as conventional commits, for example",
  '# "fix(deps): audit fix bun.lock", or plainly, as "Audit fix bun.lock". It was chosen from the latest commits in this',
  "# repository when this file was created. Change it to whichever you prefer: audit-fix never changes it."
];

/** The file for a repo that has none. `conventionalCommits` is what audit-fix worked out from the repo's commits. */
export const newRepoConfig = (
  lockfiles: readonly string[],
  conventionalCommits: boolean
): string => {
  const entries = lockfiles.map(path => `  - ./${path}`);
  return [
    ...header,
    "",
    ...conventionalCommitsComment,
    `conventionalCommits: ${conventionalCommits}`,
    "",
    "lockfiles:",
    ...entries,
    ""
  ].join("\n");
};

/** The existing file with the edit applied. The file must already be valid YAML, which `parseRepoConfig` checks. */
export const editRepoConfig = (current: string, edit: RepoConfigEdit): string => {
  const document = parseDocument(current);
  if (document.errors.length > 0) {
    throw new Error("Cannot edit a config file that is not valid YAML");
  }

  const list = lockfilesOf(document);
  const removed = new Set(edit.remove);
  list.items = list.items.filter(item => !isRemoved(item, removed));
  const presentPaths = list.items.map(readPath);
  const present = new Set(presentPaths);
  for (const path of edit.add) {
    if (!present.has(path)) {
      const entry = document.createNode(`./${path}`);
      list.add(entry);
      present.add(path);
    }
  }
  if (list.items.length > 0) {
    list.flow = false;
  }
  return document.toString();
};

/** The `lockfiles` list, created if the document has none (or has an empty value there). */
const lockfilesOf = (document: Document.Parsed): YAMLSeq => {
  const existing = document.get("lockfiles", true);
  if (isSeq(existing)) {
    return existing;
  }
  document.set("lockfiles", new YAMLSeq());
  const created = document.get("lockfiles", true);
  if (!isSeq(created)) {
    throw new Error("Could not create the lockfiles list");
  }
  return created;
};

const isRemoved = (item: unknown, removed: ReadonlySet<string>): boolean => {
  const path = readPath(item);
  return path !== null && removed.has(path);
};

/** The normalised path an entry names, or null for an entry that is not a plain path. */
const readPath = (item: unknown): string | null => {
  const value = typeof item === "object" && item !== null && "value" in item ? item.value : item;
  if (typeof value !== "string") {
    return null;
  }
  return normaliseLockfilePath(value);
};
