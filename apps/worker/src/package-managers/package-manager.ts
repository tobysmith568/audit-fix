/**
 * A GitHub Actions step, as plain data. Nothing here runs anything: package managers describe
 * the steps their jobs need, and the workflow generator turns them into YAML.
 */
export interface Step {
  name: string;
  id?: string;
  /** A condition in GitHub expression syntax, without the surrounding expression delimiters. */
  if?: string;
  /** An action by name only, for example "oven-sh/setup-bun". The generator attaches a pinned version. */
  uses?: string;
  with?: Record<string, string | number | boolean>;
  /** A shell script. Runs under bash with `-e` and `pipefail`. */
  run?: string;
  env?: Record<string, string>;
  continueOnError?: boolean;
}

/**
 * Everything that varies per package manager, and nothing else. Supporting a new manager means
 * adding one file that implements this and listing it in the registry: no other module needs to change.
 */
export interface PackageManager {
  /** Used in job and branch names, for example "bun". */
  readonly id: string;
  /** The file name of this manager's lockfile, in whatever directory it is, for example "bun.lock". */
  readonly lockfile: string;
  /**
   * The only files a fix is allowed to change, as names within the lockfile's directory. The pipeline's patch is
   * restricted to them, it is applied with only them included, and a PR touching anything else is never auto-merged.
   */
  readonly trackedFiles: readonly string[];
  /** Installs the tool itself on the runner. */
  setupSteps(): Step[];
  /** Installs the repo's dependencies exactly as locked. Must not run lifecycle scripts. */
  installSteps(): Step[];
  /**
   * Runs the manager's audit fix. These steps must tolerate a non-zero exit, because a fix that leaves some
   * advisories unfixable still counts as a normal outcome; whether anything changed is decided by the diff.
   */
  fixSteps(): Step[];
}
