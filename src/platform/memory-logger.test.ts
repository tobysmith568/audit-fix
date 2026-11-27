import { describe, expect, it } from "bun:test";
import { FakeClock } from "./fake-clock";
import { createConsoleLogger } from "./logger";
import { MemoryLogger } from "./memory-logger";

describe("loggers", () => {
  describe("MemoryLogger", () => {
    it("records entries in order with their level", () => {
      const logger = new MemoryLogger();

      logger.info("first");
      logger.warn("second", { repo: "me/app" });

      const summary = logger.entries.map(entry => [entry.level, entry.message]);
      expect(summary).toEqual([
        ["info", "first"],
        ["warn", "second"]
      ]);
    });

    it("redacts sensitive fields", () => {
      const logger = new MemoryLogger();

      logger.info("minted", { token: "ghs_secret", repo: "me/app" });

      expect(logger.entries[0]?.fields).toEqual({ token: "[redacted]", repo: "me/app" });
    });

    it("children add bound fields and share the entry list", () => {
      const logger = new MemoryLogger();
      const child = logger.child({ delivery: "d1" });

      child.info("handled");

      expect(logger.entries[0]?.fields).toEqual({ delivery: "d1" });
    });

    it("finds entries by level and message", () => {
      const logger = new MemoryLogger();
      logger.error("boom");
      logger.info("fine");

      const errors = logger.find("error");
      const otherErrors = logger.find("error", "other");

      expect(errors).toHaveLength(1);
      expect(otherErrors).toHaveLength(0);
    });
  });

  describe("createConsoleLogger", () => {
    it("writes one JSON line per entry with a timestamp from the clock", () => {
      const lines: string[] = [];
      const start = Date.UTC(2026, 0, 2, 3, 4, 5);
      const logger = createConsoleLogger({
        clock: new FakeClock(start),
        write: line => lines.push(line)
      });

      logger.info("hello", { repo: "me/app" });

      const parsed: unknown = JSON.parse(lines[0] ?? "");
      expect(parsed).toEqual({
        level: "info",
        message: "hello",
        time: "2026-01-02T03:04:05.000Z",
        repo: "me/app"
      });
    });

    it("redacts sensitive fields, including bound ones", () => {
      const lines: string[] = [];
      const root = createConsoleLogger({
        clock: new FakeClock(0),
        write: line => lines.push(line)
      });
      const logger = root.child({ authorization: "Bearer abc" });

      logger.info("hello");

      const line = lines[0] ?? "";
      const parsed = JSON.parse(line) as Record<string, unknown>;
      expect(line).not.toContain("Bearer abc");
      expect(parsed["authorization"]).toBe("[redacted]");
    });
  });
});
