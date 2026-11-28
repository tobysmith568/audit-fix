import type { Clock } from "./clock";

/** A clock that only moves when told to. */
export class FakeClock implements Clock {
  private current: number;

  constructor(start: number | Date = Date.UTC(2026, 10, 27, 12, 0, 0)) {
    this.current = typeof start === "number" ? start : start.getTime();
  }

  now(): number {
    return this.current;
  }

  advance(milliseconds: number): void {
    this.current += milliseconds;
  }

  set(time: number | Date): void {
    this.current = typeof time === "number" ? time : time.getTime();
  }
}
