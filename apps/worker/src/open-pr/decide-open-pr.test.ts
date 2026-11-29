import { describe, expect, it } from "bun:test";
import type { PushActivity } from "../webhooks/events";
import { decideOpenPr, screenBranch, screenSender, type OpenPrFacts } from "./decide-open-pr";

describe("opening pull requests", () => {
  const botLogin = "audit-fix-test[bot]";

  const push = (overrides: Partial<PushActivity> = {}): PushActivity => ({
    kind: "push",
    repo: "me/app",
    branch: "chore/audit-fix/bun",
    deleted: false,
    sha: "a".repeat(40),
    defaultBranch: "main",
    changes: { added: [], removed: [], modified: [], incomplete: false },
    senderLogin: botLogin,
    senderIsBot: true,
    installationId: 1001,
    ...overrides
  });
  const screen = (overrides: Partial<PushActivity> = {}) => {
    const activity = push(overrides);
    const branch = screenBranch(activity);
    return branch.kind === "skip" ? branch : screenSender(activity, botLogin);
  };

  describe("screenBranch and screenSender, together", () => {
    it("lets the app's own push of an audit-fix branch through", () => {
      const result = screen();

      expect(result).toEqual({ kind: "proceed", branch: "chore/audit-fix/bun" });
    });

    it("lets through the branch of a lockfile in a subdirectory", () => {
      const result = screen({ branch: "chore/audit-fix/apps-web-package-lock-json" });

      expect(result.kind).toBe("proceed");
    });

    it.each<[string, Partial<PushActivity>, string]>([
      ["a tag", { branch: null }, "the push is not to a branch"],
      ["an unrelated branch", { branch: "feature/x" }, "the branch is not an audit-fix branch"],
      ["the default branch", { branch: "main" }, "the branch is not an audit-fix branch"],
      [
        "a branch that only starts like an audit-fix one",
        { branch: "chore/audit-fixes/bun" },
        "the branch is not an audit-fix branch"
      ],
      [
        "an audit-fix sync branch, which is a different thing",
        { branch: "chore/audit-fix-sync/abcd1234" },
        "the branch is not an audit-fix branch"
      ],
      ["a deletion", { deleted: true }, "the branch was deleted"],
      [
        "a person pushing the branch",
        { senderLogin: "mallory", senderIsBot: false },
        `the push was by mallory, not ${botLogin}`
      ],
      [
        "another app pushing the branch",
        { senderLogin: "renovate[bot]", senderIsBot: true },
        `the push was by renovate[bot], not ${botLogin}`
      ],
      [
        "a person whose login merely matches the bot's",
        { senderLogin: botLogin, senderIsBot: false },
        `the push was by ${botLogin}, not ${botLogin}`
      ]
    ])("skips %s", (_name, overrides, reason) => {
      const result = screen(overrides);

      expect(result).toEqual({ kind: "skip", reason });
    });
  });

  describe("screenBranch", () => {
    it("needs nothing but the push: a person's push to an audit-fix branch passes this stage", () => {
      const activity = push({ senderLogin: "mallory", senderIsBot: false });

      const result = screenBranch(activity);

      expect(result).toEqual({ kind: "proceed", branch: "chore/audit-fix/bun" });
    });
  });

  describe("screenSender", () => {
    it("does not need to look at the branch", () => {
      const activity = push();

      const result = screenSender(activity, botLogin);

      expect(result.kind).toBe("proceed");
    });
  });

  describe("decideOpenPr", () => {
    const facts = (overrides: Partial<OpenPrFacts> = {}): OpenPrFacts => ({
      branch: "chore/audit-fix/bun",
      defaultBranch: "main",
      openPullRequests: [],
      commitMessage:
        "fix(deps): bun audit fix\n\nOpened by https://github.com/me/app/actions/runs/1\n",
      ...overrides
    });
    const decide = (overrides: Partial<OpenPrFacts> = {}) => {
      const subject = facts(overrides);
      return decideOpenPr(subject);
    };

    it("opens a pull request into the default branch, titled by the commit's first line", () => {
      const decision = decide();

      expect(decision).toEqual({
        kind: "open",
        title: "fix(deps): bun audit fix",
        body: "Opened by https://github.com/me/app/actions/runs/1",
        head: "chore/audit-fix/bun",
        base: "main"
      });
    });

    it("targets whatever the default branch is called", () => {
      const decision = decide({ defaultBranch: "trunk" });

      expect(decision).toMatchObject({ kind: "open", base: "trunk" });
    });

    it("uses a one-line message as the title, with an empty description", () => {
      const decision = decide({ commitMessage: "fix(deps): npm audit fix" });

      expect(decision).toMatchObject({ title: "fix(deps): npm audit fix", body: "" });
    });

    it("titles the pull request with a plain commit subject just as it does a conventional one", () => {
      const decision = decide({
        commitMessage:
          "Audit fix apps/web/bun.lock\n\nOpened by https://github.com/me/app/actions/runs/1"
      });

      expect(decision).toMatchObject({ title: "Audit fix apps/web/bun.lock" });
    });

    it("copes with Windows line endings and trailing blank lines", () => {
      const decision = decide({ commitMessage: "Title\r\n\r\nBody line\r\n\r\n\r\n" });

      expect(decision).toMatchObject({ title: "Title", body: "Body line" });
    });

    it("keeps a multi-paragraph description whole", () => {
      const decision = decide({ commitMessage: "Title\n\nFirst.\n\nSecond.\n" });

      expect(decision).toMatchObject({ body: "First.\n\nSecond." });
    });

    it("skips when a pull request from the branch is already open, naming it", () => {
      const decision = decide({ openPullRequests: [{ number: 12 }] });

      expect(decision).toEqual({ kind: "skip", reason: "pull request #12 is already open" });
    });

    it.each(["", "   ", "\n\n"])("skips when the commit message is %p", message => {
      const decision = decide({ commitMessage: message });

      expect(decision).toEqual({
        kind: "skip",
        reason: "the head commit has no message to use as a title"
      });
    });
  });
});
