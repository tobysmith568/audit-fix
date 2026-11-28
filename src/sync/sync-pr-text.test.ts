import { describe, expect, it } from "bun:test";
import { bun } from "../package-managers/bun";
import { npm } from "../package-managers/npm";
import { syncPullRequestText, type SyncChange } from "./sync-pr-text";

describe("syncPullRequestText", () => {
  /** Built from its code point, so that this file itself contains none. */
  const emDash = String.fromCodePoint(0x2014);

  const changes: SyncChange[] = ["create", "update", "remove"];

  it("has a distinct title and commit message for each kind of change", () => {
    const titles = changes.map(change => syncPullRequestText(change, [bun]).title);
    const messages = changes.map(change => syncPullRequestText(change, [bun]).commitMessage);

    expect(new Set(titles).size).toBe(3);
    expect(new Set(messages).size).toBe(3);
  });

  it.each(changes)(
    "tells the reader that a %s pull request is never merged automatically and how to decline it",
    change => {
      const { body } = syncPullRequestText(change, [bun]);

      expect(body).toContain("never merged automatically");
      expect(body).toContain("Closing it declines it");
    }
  );

  it("names the file it changes", () => {
    const { body } = syncPullRequestText("create", [bun]);

    expect(body).toContain("`.github/workflows/audit-fix.yml`");
  });

  it("names every lockfile the pipeline covers", () => {
    const { body } = syncPullRequestText("create", [bun, npm]);

    expect(body).toContain(`\`${bun.lockfile}\``);
    expect(body).toContain(`\`${npm.lockfile}\``);
  });

  it("explains an update by what the pipeline covers, and that formatting and pins are not changes", () => {
    const { body } = syncPullRequestText("update", [bun]);

    expect(body).toContain("no longer matches");
    expect(body).toContain(
      "Formatting, comments and the versions that actions are pinned to do not count"
    );
  });

  it("explains a removal by there being nothing left to fix, and that it comes back with a lockfile", () => {
    const { body } = syncPullRequestText("remove", []);

    expect(body).toContain("no longer has a lockfile");
    expect(body).toContain("adding the pipeline back");
  });

  it.each(changes)("never uses an em dash, in %s text", change => {
    const text = syncPullRequestText(change, [bun, npm]);

    expect(`${text.title}${text.body}${text.commitMessage}`).not.toContain(emDash);
  });
});
