/*
 * Whether a repo writes its commit messages as conventional commits, worked out from its latest commits. It is
 * only asked once, when audit-fix first writes the repo's config file; after that the file says, and a person can
 * change it.
 */

export interface CommitSample {
  message: string;
  /** Null when the commit author is not linked to a GitHub account. */
  authorLogin: string | null;
}

/** How many commits it takes to say anything: fewer than this and the answer is no. */
export const minimumSamples = 3;

/** The types a conventional commit may start with. A fixed list, so "Note: this" and "TODO: later" do not count. */
const conventionalLine =
  /^(feat|fix|chore|docs|style|refactor|perf|test|build|ci|revert)(\([^)]+\))?!?: \S/i;

/**
 * True when at least half of the commits that show a person's habit are conventional. Merge commits, reverts that git
 * wrote and commits by bots are not a person's habit (dependabot and renovate, and audit-fix itself, follow their own
 * conventions), so they are not counted. With fewer than `minimumSamples` left there is no evidence, and the answer
 * is false: conventional commits are only used when a repo shows that it uses them.
 */
export const detectConventionalCommits = (commits: readonly CommitSample[]): boolean => {
  const samples = commits.filter(isPersonsCommit);
  if (samples.length < minimumSamples) {
    return false;
  }
  const conventional = samples.filter(commit => isConventional(commit.message));
  return conventional.length * 2 >= samples.length;
};

const isConventional = (message: string): boolean => {
  const subject = firstLine(message);
  return conventionalLine.test(subject);
};

const isPersonsCommit = (commit: CommitSample): boolean => {
  if (commit.authorLogin !== null && commit.authorLogin.endsWith("[bot]")) {
    return false;
  }
  const subject = firstLine(commit.message);
  return !subject.startsWith("Merge ") && !subject.startsWith('Revert "');
};

const firstLine = (message: string): string => {
  const [line = ""] = message.trimStart().split("\n");
  return line.trim();
};
