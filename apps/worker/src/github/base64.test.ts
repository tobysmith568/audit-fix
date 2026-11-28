import { describe, expect, it } from "bun:test";
import { base64ToUtf8, utf8ToBase64 } from "./base64";

describe("base64", () => {
  it("round-trips ASCII", () => {
    const encoded = utf8ToBase64("hello world");

    const decoded = base64ToUtf8(encoded);

    expect(decoded).toBe("hello world");
  });

  it("round-trips multi-byte characters", () => {
    const text = "naïve café 🚀 日本語";
    const encoded = utf8ToBase64(text);

    const decoded = base64ToUtf8(encoded);

    expect(decoded).toBe(text);
  });

  it("round-trips an empty string", () => {
    const encoded = utf8ToBase64("");

    const decoded = base64ToUtf8(encoded);

    expect(encoded).toBe("");
    expect(decoded).toBe("");
  });

  it("round-trips content larger than one chunk", () => {
    const text = "line of text\n".repeat(20_000);
    const encoded = utf8ToBase64(text);

    const decoded = base64ToUtf8(encoded);

    expect(decoded).toBe(text);
  });

  it("matches the standard encoding", () => {
    const encoded = utf8ToBase64("hello");

    expect(encoded).toBe("aGVsbG8=");
  });

  it("ignores line breaks in the input, as GitHub emits them", () => {
    const decoded = base64ToUtf8("aGVs\nbG8=\n");

    expect(decoded).toBe("hello");
  });
});
