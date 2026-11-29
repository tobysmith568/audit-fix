import type { Step } from "../package-managers/package-manager";
import type { ActionPin } from "./pins";

/*
 * Writes steps as YAML text, by hand, so the output is exactly as readable as a person would write it
 * (block scripts, blank lines between steps) and stays stable under Prettier. Anything this cannot
 * represent safely it refuses, and the tests parse the output back to prove it round-trips.
 */

export type ResolvePin = (action: string) => ActionPin;

/** A step as the pipeline has it: what a package manager describes, and where the generator says it runs. */
export interface PipelineStep extends Step {
  /** Where a `run` step runs, relative to the checkout. */
  workingDirectory?: string;
}

/** One step as lines of a YAML sequence item: the first line starts with "- ", the rest are aligned beneath it. */
export const emitStep = (step: PipelineStep, resolvePin: ResolvePin): string[] => {
  const lines: string[] = [];
  lines.push(...emitEntry("name", step.name, false));
  if (step.id !== undefined) {
    lines.push(...emitEntry("id", step.id, false));
  }
  if (step.if !== undefined) {
    lines.push(...emitEntry("if", step.if, false));
  }
  if (step.uses !== undefined) {
    const pin = resolvePin(step.uses);
    lines.push(`uses: ${step.uses}@${pin.sha} # ${pin.version}`);
  }
  if (step.with !== undefined) {
    lines.push(...emitMapping("with", step.with));
  }
  if (step.workingDirectory !== undefined) {
    lines.push(...emitEntry("working-directory", step.workingDirectory, false));
  }
  if (step.run !== undefined) {
    lines.push(...emitEntry("run", step.run, true));
  }
  if (step.env !== undefined) {
    lines.push(...emitMapping("env", step.env));
  }
  if (step.continueOnError === true) {
    lines.push("continue-on-error: true");
  }

  return lines.map((line, index) => {
    if (line === "") {
      return line;
    }
    return index === 0 ? `- ${line}` : `  ${line}`;
  });
};

/** A string as a single-line YAML scalar: plain when that is safe, otherwise double-quoted. */
export const emitScalar = (value: string): string => {
  return isPlainSafe(value) ? value : JSON.stringify(value);
};

const emitMapping = (key: string, entries: Record<string, string | number | boolean>): string[] => {
  const lines = [`${checkedKey(key)}:`];
  for (const [entryKey, value] of Object.entries(entries)) {
    const text = typeof value === "string" ? emitScalar(value) : String(value);
    lines.push(`  ${checkedKey(entryKey)}: ${text}`);
  }
  return lines;
};

/** `key: value`, or for scripts that need it, a literal block scalar. */
const emitEntry = (key: string, value: string, scriptLike: boolean): string[] => {
  const isMultiline = value.includes("\n");
  if (scriptLike && (isMultiline || !isPlainSafe(value))) {
    return emitBlock(key, value);
  }
  if (isMultiline) {
    return [`${checkedKey(key)}: ${JSON.stringify(value)}`];
  }
  return [`${checkedKey(key)}: ${emitScalar(value)}`];
};

const emitBlock = (key: string, value: string): string[] => {
  const body = value.replace(/\n+$/, "").split("\n");
  if (body[0] === undefined || body[0] === "" || /^\s/.test(body[0])) {
    throw new Error(`The script for "${key}" must start with a non-blank, unindented line`);
  }
  return [`${checkedKey(key)}: |`, ...body.map(line => (line === "" ? "" : `  ${line}`))];
};

const plainShape = /^[A-Za-z0-9_$./][A-Za-z0-9_$./@(){}\-=!'<>,+~%:* ]*$/;
const reservedWord = /^(true|false|null|yes|no|on|off|y|n|~)$/i;

const isPlainSafe = (value: string): boolean => {
  const looksLikeMapping = /:(\s|$)/.test(value);
  if (
    !plainShape.test(value) ||
    looksLikeMapping ||
    /\s$/.test(value) ||
    reservedWord.test(value)
  ) {
    return false;
  }
  const asNumber = Number(value);
  return Number.isNaN(asNumber);
};

const checkedKey = (key: string): string => {
  if (!/^[A-Za-z_][A-Za-z0-9_-]*$/.test(key)) {
    throw new Error(`"${key}" is not a key the YAML emitter can write safely`);
  }
  return key;
};
