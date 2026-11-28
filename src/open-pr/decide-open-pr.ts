import type { PullRequest } from "../github/github";
import type { PushActivity } from "../webhooks/events";
import { packageManagerOfBranch } from "../workflow/branch-names";

/**
 * Whether a push should become a pull request. Every push to every branch of every installed repo arrives here,
 * so the decision is made in stages, each needing a little more from the outside world than the last:
 * `screenBranch` needs only the push, so almost every push is dismissed without a single request;
 * `screenSender` needs our bot's login, so a person who happens to name a branch like ours is dismissed before a
 * token is minted; and `decideOpenPr` looks at what was gathered from the repo.
 */

export type PushScreen = { kind: "proceed"; branch: string } | { kind: "skip"; reason: string };

export type OpenPrDecision =
  | { kind: "open"; title: string; body: string; head: string; base: string }
  | { kind: "skip"; reason: string };

export interface OpenPrFacts {
  branch: string;
  defaultBranch: string;
  /** Open pull requests whose head is the branch. */
  openPullRequests: readonly Pick<PullRequest, "number">[];
  /** The full message of the commit at the branch's head. */
  commitMessage: string;
}

export const screenBranch = (push: PushActivity): PushScreen => {
  if (push.branch === null) {
    return { kind: "skip", reason: "the push is not to a branch" };
  }
  if (packageManagerOfBranch(push.branch) === undefined) {
    return {
      kind: "skip",
      reason: "the branch is not an audit-fix branch for a supported manager"
    };
  }
  if (push.deleted) {
    return { kind: "skip", reason: "the branch was deleted" };
  }
  return { kind: "proceed", branch: push.branch };
};

/** A person who creates a branch with this name does not get a pull request opened on their behalf. */
export const screenSender = (push: PushActivity, botLogin: string): PushScreen => {
  if (!push.senderIsBot || push.senderLogin !== botLogin) {
    return { kind: "skip", reason: `the push was by ${push.senderLogin}, not ${botLogin}` };
  }
  return { kind: "proceed", branch: push.branch ?? "" };
};

export const decideOpenPr = (facts: OpenPrFacts): OpenPrDecision => {
  const [existing] = facts.openPullRequests;
  if (existing) {
    return { kind: "skip", reason: `pull request #${existing.number} is already open` };
  }

  const { title, body } = splitMessage(facts.commitMessage);
  if (title === "") {
    return { kind: "skip", reason: "the head commit has no message to use as a title" };
  }
  return { kind: "open", title, body, head: facts.branch, base: facts.defaultBranch };
};

/** The first line is the title, and everything after the first blank line is the description. */
const splitMessage = (message: string): { title: string; body: string } => {
  const normalised = message.replace(/\r\n/g, "\n").trim();
  const newline = normalised.indexOf("\n");
  if (newline === -1) {
    return { title: normalised, body: "" };
  }
  const title = normalised.slice(0, newline).trim();
  const body = normalised.slice(newline + 1).trim();
  return { title, body };
};
