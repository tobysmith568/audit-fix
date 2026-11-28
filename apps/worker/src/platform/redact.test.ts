import { describe, expect, it } from "bun:test";
import { redact, redacted } from "./redact";

describe("redact", () => {
  it("replaces values of sensitive keys", () => {
    const input = {
      token: "abc",
      webhookSecret: "def",
      authorization: "Bearer x",
      password: "p",
      APP_PRIVATE_KEY: "pem",
      repo: "me/app"
    };

    const result = redact(input);

    expect(result).toEqual({
      token: redacted,
      webhookSecret: redacted,
      authorization: redacted,
      password: redacted,
      APP_PRIVATE_KEY: redacted,
      repo: "me/app"
    });
  });

  it("redacts inside nested objects and arrays", () => {
    const input = { outer: { items: [{ accessToken: "abc", name: "n" }] } };

    const result = redact(input);

    expect(result).toEqual({ outer: { items: [{ accessToken: redacted, name: "n" }] } });
  });

  it("does not mutate its input", () => {
    const input = { token: "abc" };

    redact(input);

    expect(input.token).toBe("abc");
  });

  it("leaves non-plain objects alone", () => {
    const date = new Date(0);

    const result = redact({ when: date });

    expect(result["when"]).toBe(date);
  });
});
