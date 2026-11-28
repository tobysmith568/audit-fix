import { z } from "zod";
import type { RepoRef } from "../github/github";

/**
 * The webhook events we act on, reduced to the fields we read and turned into plain data. Everything else in
 * a payload is ignored, so GitHub adding fields never breaks us, and a payload that is missing something we
 * need is reported as invalid instead of crashing a handler.
 */

/** A branch was pushed, or deleted. Tags and other refs have no branch. */
export interface PushActivity {
  kind: "push";
  repo: RepoRef;
  branch: string | null;
  deleted: boolean;
  /** The commit the branch points at after the push. */
  sha: string;
  senderLogin: string;
  senderIsBot: boolean;
  /** Null when the delivery did not come through an app installation. */
  installationId: number | null;
}

/** Something finished on a commit that might make a pull request ready to merge. */
export interface CheckActivity {
  kind: "checks";
  source: "check_suite" | "check_run" | "status";
  repo: RepoRef;
  sha: string;
  /** The branches the commit is the head of, as far as the event says. May be empty. */
  branches: string[];
  installationId: number | null;
}

export type ParsedWebhook =
  | PushActivity
  | CheckActivity
  | { kind: "ignored"; reason: string }
  | { kind: "invalid"; problems: string[] };

/** Conclusions that do not stand in the way of a merge. Anything else cannot make a PR ready. */
const passingConclusions: readonly string[] = ["success", "neutral", "skipped"];

const repository = z.object({ full_name: z.string().regex(/^[\w.-]+\/[\w.-]+$/) });
const installation = z.object({ id: z.number() }).optional();
const sender = z.object({ login: z.string(), type: z.string() });

const pushSchema = z.object({
  ref: z.string(),
  deleted: z.boolean(),
  after: z.string(),
  repository,
  sender,
  installation
});

const checkSuiteSchema = z.object({
  action: z.string(),
  check_suite: z.object({
    head_sha: z.string(),
    head_branch: z.string().nullable(),
    conclusion: z.string().nullable()
  }),
  repository,
  installation
});

const checkRunSchema = z.object({
  action: z.string(),
  check_run: z.object({
    head_sha: z.string(),
    conclusion: z.string().nullable(),
    check_suite: z.object({ head_branch: z.string().nullable() })
  }),
  repository,
  installation
});

const branchRef = z.object({ name: z.string() });

const statusSchema = z.object({
  sha: z.string(),
  state: z.string(),
  branches: z.array(branchRef),
  repository,
  installation
});

export const parseWebhook = (eventName: string, payload: unknown): ParsedWebhook => {
  switch (eventName) {
    case "push":
      return parse(pushSchema, payload, toPush);
    case "check_suite":
      return parse(checkSuiteSchema, payload, toCheckSuite);
    case "check_run":
      return parse(checkRunSchema, payload, toCheckRun);
    case "status":
      return parse(statusSchema, payload, toStatus);
    default:
      return { kind: "ignored", reason: `the ${eventName} event is not one we act on` };
  }
};

const parse = <Schema extends z.ZodType>(
  schema: Schema,
  payload: unknown,
  convert: (data: z.output<Schema>) => ParsedWebhook
): ParsedWebhook => {
  const result = schema.safeParse(payload);
  if (!result.success) {
    const problems = result.error.issues.map(issue => `${issue.path.join(".")}: ${issue.message}`);
    return { kind: "invalid", problems };
  }
  return convert(result.data);
};

const toPush = (data: z.output<typeof pushSchema>): ParsedWebhook => {
  const prefix = "refs/heads/";
  const isBranch = data.ref.startsWith(prefix);
  return {
    kind: "push",
    repo: data.repository.full_name as RepoRef,
    branch: isBranch ? data.ref.slice(prefix.length) : null,
    deleted: data.deleted,
    sha: data.after,
    senderLogin: data.sender.login,
    senderIsBot: data.sender.type === "Bot",
    installationId: data.installation?.id ?? null
  };
};

const toCheckSuite = (data: z.output<typeof checkSuiteSchema>): ParsedWebhook => {
  if (data.action !== "completed") {
    return { kind: "ignored", reason: `the check suite was ${data.action}, not completed` };
  }
  if (!passes(data.check_suite.conclusion)) {
    return { kind: "ignored", reason: "the check suite did not pass" };
  }
  const branch = data.check_suite.head_branch;
  return {
    kind: "checks",
    source: "check_suite",
    repo: data.repository.full_name as RepoRef,
    sha: data.check_suite.head_sha,
    branches: branch === null ? [] : [branch],
    installationId: data.installation?.id ?? null
  };
};

const toCheckRun = (data: z.output<typeof checkRunSchema>): ParsedWebhook => {
  if (data.action !== "completed") {
    return { kind: "ignored", reason: `the check run was ${data.action}, not completed` };
  }
  if (!passes(data.check_run.conclusion)) {
    return { kind: "ignored", reason: "the check run did not pass" };
  }
  const branch = data.check_run.check_suite.head_branch;
  return {
    kind: "checks",
    source: "check_run",
    repo: data.repository.full_name as RepoRef,
    sha: data.check_run.head_sha,
    branches: branch === null ? [] : [branch],
    installationId: data.installation?.id ?? null
  };
};

const toStatus = (data: z.output<typeof statusSchema>): ParsedWebhook => {
  if (data.state !== "success") {
    return { kind: "ignored", reason: `the status is ${data.state}, not success` };
  }
  return {
    kind: "checks",
    source: "status",
    repo: data.repository.full_name as RepoRef,
    sha: data.sha,
    branches: data.branches.map(branch => branch.name),
    installationId: data.installation?.id ?? null
  };
};

const passes = (conclusion: string | null): boolean => {
  return conclusion !== null && passingConclusions.includes(conclusion);
};
