import type { LogFields, Logger, LogLevel } from "./logger";
import { redact } from "./redact";

export interface LogEntry {
  level: LogLevel;
  message: string;
  fields: LogFields;
}

/** Collects entries so tests can assert on what was logged, including that secrets were redacted. */
export class MemoryLogger implements Logger {
  readonly entries: LogEntry[];

  constructor(
    private readonly bound: LogFields = {},
    entries: LogEntry[] = []
  ) {
    this.entries = entries;
  }

  debug(message: string, fields?: LogFields): void {
    this.record("debug", message, fields);
  }

  info(message: string, fields?: LogFields): void {
    this.record("info", message, fields);
  }

  warn(message: string, fields?: LogFields): void {
    this.record("warn", message, fields);
  }

  error(message: string, fields?: LogFields): void {
    this.record("error", message, fields);
  }

  /** Children share the parent's entry list, so tests see everything in order. */
  child(fields: LogFields): Logger {
    return new MemoryLogger({ ...this.bound, ...fields }, this.entries);
  }

  find(level: LogLevel, message?: string): LogEntry[] {
    return this.entries.filter(entry => {
      return entry.level === level && (message === undefined || entry.message === message);
    });
  }

  private record(level: LogLevel, message: string, fields: LogFields = {}): void {
    const merged = { ...this.bound, ...fields };
    const safeFields = redact(merged);
    this.entries.push({ level, message, fields: safeFields });
  }
}
