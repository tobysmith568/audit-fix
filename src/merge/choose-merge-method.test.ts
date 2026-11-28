import { describe, expect, it } from "bun:test";
import type { MergeMethod } from "../github/github";
import { chooseMergeMethod } from "./choose-merge-method";

describe("chooseMergeMethod", () => {
  it.each<[MergeMethod[], MergeMethod | null]>([
    [["squash", "rebase", "merge"], "squash"],
    [["squash"], "squash"],
    [["rebase", "merge"], "rebase"],
    [["rebase"], "rebase"],
    [["merge"], "merge"],
    [["merge", "squash"], "squash"],
    [["merge", "rebase", "squash"], "squash"],
    [[], null]
  ])("from %p picks %p", (allowed, expected) => {
    const chosen = chooseMergeMethod(allowed);

    expect(chosen).toBe(expected);
  });
});
