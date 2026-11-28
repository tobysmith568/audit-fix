import { describe, expect, it } from "bun:test";
import { isAllowedOwner } from "./is-allowed-owner";

describe("isAllowedOwner", () => {
  const allowed = ["me", "my-org"];

  it.each([
    ["me/app", true],
    ["my-org/tool", true],
    ["Me/app", true],
    ["MY-ORG/Tool", true],
    ["stranger/app", false],
    ["me-too/app", false],
    ["notme/app", false],
    ["my-org-evil/app", false]
  ] as const)("%s is %p", (repo, expected) => {
    const result = isAllowedOwner(repo, allowed);

    expect(result).toBe(expected);
  });

  it("allows nobody when the list is empty", () => {
    const result = isAllowedOwner("me/app", []);

    expect(result).toBe(false);
  });
});
