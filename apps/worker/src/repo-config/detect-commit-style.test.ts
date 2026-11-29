import { describe, expect, it } from "bun:test";
import { detectConventionalCommits, type CommitSample } from "./detect-commit-style";

describe("detectConventionalCommits", () => {
  const person = (message: string): CommitSample => ({ message, authorLogin: "alice" });
  const bot = (message: string, login = "dependabot[bot]"): CommitSample => ({
    message,
    authorLogin: login
  });

  it("is true when every commit is conventional", () => {
    const commits = [
      person("feat: add a thing"),
      person("fix(parser): handle a comma"),
      person("chore: tidy")
    ];

    const actual = detectConventionalCommits(commits);

    expect(actual).toBe(true);
  });

  it("is false when none is", () => {
    const commits = [person("Add a thing"), person("Fix the parser"), person("Tidy up")];

    const actual = detectConventionalCommits(commits);

    expect(actual).toBe(false);
  });

  it("is true when exactly half are conventional, and false below that", () => {
    const half = [person("fix: a"), person("Add b"), person("feat: c"), person("Tidy d")];
    const fewer = [person("fix: a"), person("Add b"), person("Tidy c"), person("Tidy d")];

    const firstActual = detectConventionalCommits(half);
    expect(firstActual).toBe(true);
    const secondActual = detectConventionalCommits(fewer);
    expect(secondActual).toBe(false);
  });

  it("is false when there is too little to go on, even if all of it is conventional", () => {
    const commits = [person("feat: add a thing"), person("fix: a bug")];

    const firstActual = detectConventionalCommits(commits);
    expect(firstActual).toBe(false);
    const secondActual = detectConventionalCommits([]);
    expect(secondActual).toBe(false);
  });

  it("recognises scopes, breaking changes and capital letters", () => {
    const commits = [
      person("feat(api)!: drop v1"),
      person("Fix(ui): a button"),
      person("refactor!: rename things")
    ];

    const actual = detectConventionalCommits(commits);

    expect(actual).toBe(true);
  });

  it("only reads the first line of a message", () => {
    const commits = [
      person("Add a thing\n\nfix: this is only the body"),
      person("Tidy up\n\nchore: so is this"),
      person("Rename\n\nfeat: and this")
    ];

    const actual = detectConventionalCommits(commits);

    expect(actual).toBe(false);
  });

  it("does not count a word and a colon that is not a conventional type", () => {
    const commits = [person("Note: something"), person("TODO: later"), person("Wip: more")];

    const actual = detectConventionalCommits(commits);

    expect(actual).toBe(false);
  });

  it("needs something after the colon", () => {
    const commits = [person("fix:"), person("feat: "), person("fix:nospace")];

    const actual = detectConventionalCommits(commits);

    expect(actual).toBe(false);
  });

  it("leaves out commits by bots, so their conventions do not decide", () => {
    const commits = [
      bot("chore(deps): bump a"),
      bot("chore(deps): bump b"),
      bot("fix(deps): audit fix bun.lock", "github-actions[bot]"),
      person("Add a thing"),
      person("Fix the parser"),
      person("Tidy up")
    ];

    const actual = detectConventionalCommits(commits);

    expect(actual).toBe(false);
  });

  it("leaves out merge commits and the reverts that git writes", () => {
    const commits = [
      person("Merge pull request #4 from alice/thing"),
      person("Merge branch 'main' into thing"),
      person('Revert "feat: add a thing"'),
      person("feat: one"),
      person("fix: two"),
      person("chore: three")
    ];

    const actual = detectConventionalCommits(commits);

    expect(actual).toBe(true);
  });

  it("is false when only merges and bots are left", () => {
    const commits = [
      person("Merge pull request #4 from alice/thing"),
      bot("feat: one"),
      bot("feat: two"),
      bot("feat: three")
    ];

    const actual = detectConventionalCommits(commits);

    expect(actual).toBe(false);
  });

  it("counts a commit whose author is not linked to an account", () => {
    const commits = [
      { message: "feat: one", authorLogin: null },
      { message: "fix: two", authorLogin: null },
      { message: "chore: three", authorLogin: null }
    ];

    const actual = detectConventionalCommits(commits);

    expect(actual).toBe(true);
  });
});
