import { describe, expect, it } from "bun:test";
import { staggeredCron } from "./cron";

describe("staggeredCron", () => {
  it("is deterministic for a repo", () => {
    const first = staggeredCron("me/app");
    const second = staggeredCron("me/app");

    expect(first).toBe(second);
  });

  it("ignores the case of the repo name", () => {
    const lower = staggeredCron("me/app");
    const mixed = staggeredCron("Me/App");

    expect(mixed).toBe(lower);
  });

  it("is a weekday schedule between 04:00 and 07:59 that avoids the top of the hour", () => {
    for (let index = 0; index < 500; index += 1) {
      const cron = staggeredCron(`me/repo-${index}`);

      const [minuteText, hourText, dayOfMonth, month, weekdays] = cron.split(" ");
      const minute = Number(minuteText);
      const hour = Number(hourText);
      expect(minute).toBeGreaterThanOrEqual(3);
      expect(minute).toBeLessThanOrEqual(57);
      expect(hour).toBeGreaterThanOrEqual(4);
      expect(hour).toBeLessThanOrEqual(7);
      expect([dayOfMonth, month, weekdays]).toEqual(["*", "*", "1-5"]);
    }
  });

  it("spreads repos across many different times", () => {
    const times = new Set<string>();
    const hours = new Set<string>();
    for (let index = 0; index < 500; index += 1) {
      const cron = staggeredCron(`me/repo-${index}`);
      const [minute, hour] = cron.split(" ");
      times.add(`${hour}:${minute}`);
      hours.add(hour ?? "");
    }

    expect(times.size).toBeGreaterThan(100);
    expect(hours.size).toBe(4);
  });
});
