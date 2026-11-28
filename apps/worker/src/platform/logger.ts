import type { Clock } from "./clock";
import { redact } from "./redact";

export type LogLevel = "debug" | "info" | "warn" | "error";
export type LogFields = Record<string, unknown>;

/** Structured logging. Fields with sensitive-looking keys are redacted by every implementation. */
export interface Logger {
  debug(message: string, fields?: LogFields): void;
  info(message: string, fields?: LogFields): void;
  warn(message: string, fields?: LogFields): void;
  error(message: string, fields?: LogFields): void;
  /** A logger that adds the given fields (for example a delivery ID) to every entry. */
  child(fields: LogFields): Logger;
}

export interface ConsoleLoggerOptions {
  clock: Clock;
  /** Where each JSON line goes. Defaults to console.log. */
  write?: (line: string) => void;
  bound?: LogFields;
}

/** JSON-lines logger, which is what Workers logs expect. */
export const createConsoleLogger = (options: ConsoleLoggerOptions): Logger => {
  const write = options.write ?? ((line: string) => console.log(line));
  const bound = options.bound ?? {};

  const log = (level: LogLevel, message: string, fields: LogFields = {}): void => {
    const merged = { ...bound, ...fields };
    const safeFields = redact(merged);
    const milliseconds = options.clock.now();
    const time = new Date(milliseconds).toISOString();
    const line = JSON.stringify({ level, message, time, ...safeFields });
    write(line);
  };

  return {
    debug: (message, fields) => log("debug", message, fields),
    info: (message, fields) => log("info", message, fields),
    warn: (message, fields) => log("warn", message, fields),
    error: (message, fields) => log("error", message, fields),
    child: fields => createConsoleLogger({ ...options, bound: { ...bound, ...fields } })
  };
};
