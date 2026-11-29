import type { PackageManager, Step } from "../package-managers/package-manager";
import { repoConfigPath } from "../repo-config/repo-config";

/*
 * The plan step: the repo's config in, a list of lockfiles for each package manager out. It is read by the people
 * whose repos it runs in, so it is a short run of named variables that each do one thing (load, tidy, filter,
 * describe) and needs no bash to follow. yq does all of it, so there is one tool to understand, and the names stand
 * in for comments. It checks very little: a config that is missing, is not YAML or has no lockfiles fails the step,
 * and so the run, and an entry that is not a lockfile of a known manager is left out.
 *
 * It runs no repo code: the config is only ever parsed, by yq.
 */

/** What a commit message and pull request title for a fix begin with; the lockfile's path follows. */
export const conventionalStart = "fix(deps): audit fix";
export const plainStart = "Audit fix";

export const planStep = (managers: readonly PackageManager[]): Step => {
  const intro = [
    `lockfiles=$(yq --exit-status '.lockfiles' ${repoConfigPath})`,
    `paths=$(yq 'map(sub("^\\./", "")) | unique' <<< "\${lockfiles}")`,
    // Only a setting of exactly true asks for conventional commits: a missing one, or anything else, is plain.
    `title_start=$(yq 'if .conventionalCommits == true then "${conventionalStart}" else "${plainStart}" end' ${repoConfigPath})`
  ];
  const outputs = managers.flatMap(manager => forManager(manager));

  return { name: "List the lockfiles", id: "plan", run: [...intro, ...outputs].join("\n") };
};

/** The lines that find one package manager's lockfiles and say what each run of its jobs needs to know. */
const forManager = (manager: PackageManager): string[] => {
  const id = manager.id;
  const pattern = manager.lockfile.replace(/\./g, "\\.");
  return [
    "",
    `${id}_paths=$(yq 'map(select(test("(^|/)${pattern}$")))' <<< "\${paths}")`,
    `${id}_matrix=$(TITLE_START="\${title_start}" yq --output-format=json --indent=0 'map({"prefix": sub("${pattern}$", ""), "key": sub("[^A-Za-z0-9]+", "-"), "title": strenv(TITLE_START) + " " + .})' <<< "\${${id}_paths}")`,
    `echo "${id}=\${${id}_matrix}" >> "$GITHUB_OUTPUT"`
  ];
};
