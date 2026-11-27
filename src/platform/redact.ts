export const redacted = "[redacted]";

const sensitiveKey = /token|secret|authorization|password|private[_-]?key/i;

/**
 * Returns a copy of the fields with the value of any sensitive-looking key replaced.
 * This is the last line of defence against logging a token; handlers should still avoid passing one.
 */
export const redact = (fields: Record<string, unknown>): Record<string, unknown> => {
  const result = redactValue(fields);
  return result as Record<string, unknown>;
};

const redactValue = (value: unknown): unknown => {
  if (Array.isArray(value)) {
    return value.map(redactValue);
  }
  if (isPlainObject(value)) {
    const entries = Object.entries(value).map(([key, inner]) => {
      return [key, sensitiveKey.test(key) ? redacted : redactValue(inner)];
    });
    return Object.fromEntries(entries);
  }
  return value;
};

const isPlainObject = (value: unknown): value is Record<string, unknown> => {
  if (typeof value !== "object" || value === null) {
    return false;
  }
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype;
};
