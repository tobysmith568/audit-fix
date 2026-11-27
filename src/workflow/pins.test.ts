import { describe, expect, it } from "bun:test";
import { actionPins, pinFor } from "./pins";

describe("action pins", () => {
  it("pins every action to a full 40 character commit SHA", () => {
    for (const [action, pin] of Object.entries(actionPins)) {
      expect({ action, valid: /^[0-9a-f]{40}$/.test(pin.sha) }).toEqual({ action, valid: true });
    }
  });

  it("records the release each SHA belongs to", () => {
    for (const [action, pin] of Object.entries(actionPins)) {
      expect({ action, valid: /^v\d+\.\d+\.\d+$/.test(pin.version) }).toEqual({
        action,
        valid: true
      });
    }
  });

  it("looks up a pin by action name", () => {
    const pin = pinFor("actions/checkout");

    expect(pin.sha).toBe(actionPins["actions/checkout"]?.sha ?? "");
  });

  it("throws for an action that is not pinned", () => {
    const lookup = () => pinFor("someone/unpinned-action");

    expect(lookup).toThrow('"someone/unpinned-action" has no entry');
  });
});
