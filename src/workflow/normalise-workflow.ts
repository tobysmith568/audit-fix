import { parse } from "yaml";

/** The text could not be read as YAML. */
export class WorkflowParseError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "WorkflowParseError";
  }
}

/**
 * Reduces a workflow to a canonical string, so that two files compare equal exactly when they mean the
 * same thing to us. It deliberately ignores what a formatter, an editor or a dependency bot may change:
 * whitespace, quoting style, comments, key order within a mapping, and the version an action is pinned to.
 * It does not ignore anything that changes behaviour: steps, their order, commands, permissions, schedule,
 * or which action is used.
 */
export const normaliseWorkflow = (text: string): string => {
  let document: unknown;
  try {
    document = parse(text);
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    throw new WorkflowParseError(`The workflow is not valid YAML: ${reason}`);
  }
  const normalised = normaliseValue(document, undefined);
  return JSON.stringify(normalised);
};

const normaliseValue = (value: unknown, key: string | undefined): unknown => {
  if (Array.isArray(value)) {
    return value.map(item => normaliseValue(item, undefined));
  }
  if (isRecord(value)) {
    const entries = Object.keys(value)
      .sort()
      .map(name => [name, normaliseValue(value[name], name)]);
    return Object.fromEntries(entries);
  }
  if (key === "uses" && typeof value === "string") {
    return withoutVersion(value);
  }
  return value;
};

/** "actions/checkout@abc123" becomes "actions/checkout". Local paths and docker images are left alone. */
const withoutVersion = (uses: string): string => {
  const isRemoteAction = /^[^@\s]+@[^@\s]+$/.test(uses) && !uses.startsWith("docker://");
  if (!isRemoteAction) {
    return uses;
  }
  const versionStart = uses.lastIndexOf("@");
  return uses.slice(0, versionStart);
};

const isRecord = (value: unknown): value is Record<string, unknown> => {
  return typeof value === "object" && value !== null && !Array.isArray(value);
};
