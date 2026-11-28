import { describe, expect, it } from "bun:test";
import { nowSeconds } from "./clock";
import { FakeClock } from "./fake-clock";

describe("FakeClock", () => {
  it("starts at a fixed, deterministic time", () => {
    const first = new FakeClock();
    const second = new FakeClock();

    const firstTime = first.now();
    const secondTime = second.now();
    expect(firstTime).toBe(secondTime);
  });

  it("accepts a Date or a number as the start time", () => {
    const fromNumber = new FakeClock(1000);
    const fromDate = new FakeClock(new Date(2000));

    const numberTime = fromNumber.now();
    const dateTime = fromDate.now();
    expect(numberTime).toBe(1000);
    expect(dateTime).toBe(2000);
  });

  it("only moves when advanced", () => {
    const clock = new FakeClock(0);

    clock.advance(1500);

    const time = clock.now();
    const seconds = nowSeconds(clock);
    expect(time).toBe(1500);
    expect(seconds).toBe(1);
  });

  it("can be set to an absolute time", () => {
    const clock = new FakeClock(0);

    clock.set(new Date(5000));

    const time = clock.now();
    expect(time).toBe(5000);
  });
});
