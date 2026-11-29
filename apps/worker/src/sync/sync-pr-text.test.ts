import { describe, expect, it } from "bun:test";
import { syncPullRequestText, type SyncChange, type SyncSummary } from "./sync-pr-text";

describe("syncPullRequestText", () => {
  /** Built from its code point, so that this file itself contains none. */
  const emDash = String.fromCodePoint(0x2014);

  const summary = (overrides: Partial<SyncSummary> = {}): SyncSummary => ({
    change: "create",
    pipeline: true,
    added: [],
    removed: [],
    lockfiles: ["bun.lock"],
    conventionalCommits: true,
    ...overrides
  });
  const changes: SyncChange[] = ["create", "update", "remove"];
  /** The text for a summary that differs from the usual one in what is given. */
  const textFor = (overrides: Partial<SyncSummary> = {}) => {
    const full = summary(overrides);
    return syncPullRequestText(full);
  };

  it("has a distinct title and commit message for each kind of change", () => {
    const texts = changes.map(change => textFor({ change }));

    const titles = texts.map(text => text.title);
    const messages = texts.map(text => text.commitMessage);
    expect(new Set(titles).size).toBe(3);
    expect(new Set(messages).size).toBe(3);
  });

  describe("the style of the commit messages", () => {
    it("writes conventional commit messages when asked to", () => {
      const create = textFor({ change: "create", conventionalCommits: true });
      const update = textFor({ change: "update", conventionalCommits: true });
      const remove = textFor({ change: "remove", conventionalCommits: true });

      expect(create.commitMessage).toBe("chore(ci): add the audit-fix pipeline");
      expect(create.configCommitMessage).toBe("chore(ci): list the lockfiles audit-fix fixes");
      expect(update.commitMessage).toBe("chore(ci): update the audit-fix pipeline");
      expect(update.configCommitMessage).toBe("chore(ci): update the lockfiles audit-fix fixes");
      expect(remove.commitMessage).toBe("chore(ci): remove the audit-fix pipeline");
    });

    it("writes plain commit messages when not asked for conventional ones", () => {
      const create = textFor({ change: "create", conventionalCommits: false });
      const update = textFor({ change: "update", conventionalCommits: false });
      const remove = textFor({ change: "remove", conventionalCommits: false });

      expect(create.commitMessage).toBe("Add the audit-fix pipeline");
      expect(create.configCommitMessage).toBe("List the lockfiles audit-fix fixes");
      expect(update.commitMessage).toBe("Update the audit-fix pipeline");
      expect(update.configCommitMessage).toBe("Update the lockfiles audit-fix fixes");
      expect(remove.commitMessage).toBe("Remove the audit-fix pipeline");
    });

    it.each(changes)("gives a %s pull request the same title and body in either style", change => {
      const conventional = textFor({ change, added: ["a/bun.lock"], conventionalCommits: true });
      const plain = textFor({ change, added: ["a/bun.lock"], conventionalCommits: false });

      expect(plain.title).toBe(conventional.title);
      expect(plain.body).toBe(conventional.body);
    });
  });

  it.each(changes)(
    "tells the reader that a %s pull request is never merged automatically and how to decline it",
    change => {
      const { body } = textFor({ change });

      expect(body).toContain("never merged automatically");
      expect(body).toContain("Closing it declines it");
    }
  );

  it("names the pipeline file it adds", () => {
    const { body } = textFor();

    expect(body).toContain("`.github/workflows/audit-fix.yml`");
  });

  it("lists every lockfile that will be fixed, with its path", () => {
    const { body } = textFor({ lockfiles: ["bun.lock", "apps/web/package-lock.json"] });

    expect(body).toContain("- `bun.lock`");
    expect(body).toContain("- `apps/web/package-lock.json`");
  });

  it("names the config it adds along with the pipeline, and explains how to ignore a lockfile", () => {
    const { body } = textFor({ added: ["bun.lock"] });

    expect(body).toContain("`.audit-fix.yml`");
    expect(body).toContain("`ignore:`");
  });

  describe("an update", () => {
    it("explains a pipeline change by what the generator would make, and that formatting and pins are not changes", () => {
      const { title, body } = textFor({ change: "update" });

      expect(title).toBe("Update the audit-fix pipeline");
      expect(body).toContain("no longer matches");
      expect(body).toContain(
        "Formatting, comments and the versions that actions are pinned to do not count"
      );
    });

    it("explains a config change by the lockfiles it adds, and says how to stop a lockfile being proposed", () => {
      const { title, body } = textFor({
        change: "update",
        pipeline: false,
        added: ["apps/web/bun.lock"]
      });

      expect(title).toBe("Update the lockfiles audit-fix fixes");
      expect(body).toContain("this pull request adds `apps/web/bun.lock`");
      expect(body).toContain("`ignore:`");
      expect(body).not.toContain("no longer matches");
    });

    it("explains a config change by the lockfiles it removes", () => {
      const { body } = textFor({ change: "update", pipeline: false, removed: ["old/bun.lock"] });

      expect(body).toContain("it removes `old/bun.lock`, which no longer exists");
    });

    it("says so when it changes both files", () => {
      const { title, body } = textFor({ change: "update", added: ["a/bun.lock"] });

      expect(title).toBe("Update the audit-fix pipeline and lockfiles");
      expect(body).toContain("`.github/workflows/audit-fix.yml` and `.audit-fix.yml`");
    });
  });

  it("explains a removal by there being nothing left to fix, and that it comes back with a lockfile", () => {
    const { body } = textFor({ change: "remove", lockfiles: [] });

    expect(body).toContain("no longer has a lockfile");
    expect(body).toContain("adding the pipeline back");
  });

  it.each(changes)("never uses an em dash, in %s text", change => {
    const text = textFor({ change, added: ["a/bun.lock"], removed: ["b/bun.lock"] });

    const everything = `${text.title}${text.body}${text.commitMessage}${text.configCommitMessage}`;
    expect(everything).not.toContain(emDash);
  });
});
