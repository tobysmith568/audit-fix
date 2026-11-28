import { describe, expect, it } from "bun:test";
import {
  checkRunEvent,
  checkSuiteEvent,
  installationEvent,
  installationRepositoriesEvent,
  pushEvent,
  statusEvent,
  type CheckRunOptions,
  type CheckSuiteOptions,
  type InstallationOptions,
  type InstallationRepositoriesOptions,
  type PushOptions,
  type StatusOptions
} from "./event-builders";
import { parseWebhook } from "./events";

describe("parseWebhook", () => {
  const sha = "0123456789abcdef0123456789abcdef01234567";
  const push = (options?: PushOptions) => {
    const payload = pushEvent(options);
    return parseWebhook("push", payload);
  };
  const suite = (options?: CheckSuiteOptions) => {
    const payload = checkSuiteEvent(options);
    return parseWebhook("check_suite", payload);
  };
  const run = (options?: CheckRunOptions) => {
    const payload = checkRunEvent(options);
    return parseWebhook("check_run", payload);
  };
  const status = (options?: StatusOptions) => {
    const payload = statusEvent(options);
    return parseWebhook("status", payload);
  };

  describe("push", () => {
    it("reduces a branch push to what handlers need", () => {
      const parsed = push({ ref: "chore/audit-fix/bun", sha });

      expect(parsed).toEqual({
        kind: "push",
        repo: "me/app",
        branch: "chore/audit-fix/bun",
        deleted: false,
        sha,
        defaultBranch: "main",
        changes: { added: [], removed: [], modified: [], incomplete: false },
        senderLogin: "audit-fix-test[bot]",
        senderIsBot: true,
        installationId: 1001
      });
    });

    it("reports the repo's default branch", () => {
      const parsed = push({ defaultBranch: "trunk" });

      expect(parsed).toMatchObject({ defaultBranch: "trunk" });
    });

    it("gathers the files touched across every pushed commit", () => {
      const parsed = push({
        commits: [
          { added: ["a.txt"], modified: ["b.txt"] },
          { removed: ["c.txt"], modified: ["d.txt"] }
        ]
      });

      expect(parsed).toMatchObject({
        changes: {
          added: ["a.txt"],
          removed: ["c.txt"],
          modified: ["b.txt", "d.txt"],
          incomplete: false
        }
      });
    });

    it("says the changes may be incomplete when the commit list is as long as GitHub lists", () => {
      const commits = Array.from({ length: 20 }, () => ({ modified: ["x"] }));

      const parsed = push({ commits });

      expect(parsed).toMatchObject({ kind: "push", changes: { incomplete: true } });
    });

    it("keeps the slashes in a branch name", () => {
      const parsed = push({ ref: "chore/audit-fix/bun" });

      expect(parsed).toMatchObject({ branch: "chore/audit-fix/bun" });
    });

    it("has no branch for a tag", () => {
      const parsed = push({ ref: "refs/tags/v1.0.0" });

      expect(parsed).toMatchObject({ kind: "push", branch: null });
    });

    it("reports a deletion", () => {
      const parsed = push({ deleted: true });

      expect(parsed).toMatchObject({ kind: "push", deleted: true });
    });

    it("tells a person from a bot by the sender's type, not by the look of the login", () => {
      const person = push({ sender: "mallory", senderType: "User" });
      const lookalike = push({ sender: "audit-fix-test[bot]", senderType: "User" });

      expect(person).toMatchObject({ senderLogin: "mallory", senderIsBot: false });
      expect(lookalike).toMatchObject({ senderIsBot: false });
    });

    it("has no installation when the delivery did not come through one", () => {
      const parsed = push({ installationId: null });

      expect(parsed).toMatchObject({ kind: "push", installationId: null });
    });

    it("keeps the repo's name as GitHub spelled it", () => {
      const parsed = push({ repo: "My-Org/Some.Repo_1" });

      expect(parsed).toMatchObject({ repo: "My-Org/Some.Repo_1" });
    });

    it.each([
      ["ref", "ref"],
      ["after", "after"],
      ["deleted", "deleted"],
      ["repository", "repository"],
      ["sender", "sender"]
    ])("is invalid without %s, and says which field", (field, path) => {
      const payload = { ...pushEvent() };
      delete payload[field];

      const parsed = parseWebhook("push", payload);

      expect(parsed).toMatchObject({ kind: "invalid" });
      const described = JSON.stringify(parsed);
      expect(described).toContain(path);
    });

    it.each(["not-a-repo", "a/b/c", "", "me/"])("is invalid for the repository name %p", name => {
      const payload = { ...pushEvent(), repository: { full_name: name } };

      const parsed = parseWebhook("push", payload);

      expect(parsed).toMatchObject({ kind: "invalid" });
    });
  });

  describe("check_suite", () => {
    it("reduces a passing completed suite to its commit and branch", () => {
      const parsed = suite({ sha });

      expect(parsed).toEqual({
        kind: "checks",
        source: "check_suite",
        repo: "me/app",
        sha,
        branches: ["chore/audit-fix/bun"],
        installationId: 1001
      });
    });

    it.each(["success", "neutral", "skipped"])("acts on a suite that concluded %s", conclusion => {
      const parsed = suite({ conclusion });

      expect(parsed.kind).toBe("checks");
    });

    it.each(["failure", "cancelled", "timed_out", "action_required", "stale", null])(
      "ignores a suite that concluded %p",
      conclusion => {
        const parsed = suite({ conclusion });

        expect(parsed).toEqual({ kind: "ignored", reason: "the check suite did not pass" });
      }
    );

    it.each(["requested", "rerequested"])("ignores a suite that was only %s", action => {
      const parsed = suite({ action });

      expect(parsed).toEqual({
        kind: "ignored",
        reason: `the check suite was ${action}, not completed`
      });
    });

    it("has no branches when the suite has none (a commit that is not a branch head)", () => {
      const parsed = suite({ branch: null });

      expect(parsed).toMatchObject({ kind: "checks", branches: [] });
    });
  });

  describe("check_run", () => {
    it("reduces a passing completed run to its commit and branch", () => {
      const parsed = run({ sha });

      expect(parsed).toEqual({
        kind: "checks",
        source: "check_run",
        repo: "me/app",
        sha,
        branches: ["chore/audit-fix/bun"],
        installationId: 1001
      });
    });

    it.each(["failure", "cancelled", null])("ignores a run that concluded %p", conclusion => {
      const parsed = run({ conclusion });

      expect(parsed).toEqual({ kind: "ignored", reason: "the check run did not pass" });
    });

    it.each(["created", "rerequested", "requested_action"])("ignores a run that was %s", action => {
      const parsed = run({ action });

      expect(parsed.kind).toBe("ignored");
    });
  });

  describe("status", () => {
    it("reduces a successful status to its commit and the branches it heads", () => {
      const parsed = status({ sha, branches: ["a", "chore/audit-fix/bun"] });

      expect(parsed).toEqual({
        kind: "checks",
        source: "status",
        repo: "me/app",
        sha,
        branches: ["a", "chore/audit-fix/bun"],
        installationId: 1001
      });
    });

    it.each(["pending", "failure", "error"])("ignores a status that is %s", state => {
      const parsed = status({ state });

      expect(parsed).toEqual({ kind: "ignored", reason: `the status is ${state}, not success` });
    });

    it("has no branches when the commit heads none", () => {
      const parsed = status({ branches: [] });

      expect(parsed).toMatchObject({ kind: "checks", branches: [] });
    });
  });

  describe("installation", () => {
    const installation = (options?: InstallationOptions) => {
      const payload = installationEvent(options);
      return parseWebhook("installation", payload);
    };
    const repositories = (options?: InstallationRepositoriesOptions) => {
      const payload = installationRepositoriesEvent(options);
      return parseWebhook("installation_repositories", payload);
    };

    it("names the repos a new installation covers", () => {
      const parsed = installation({ repositories: ["me/a", "me/b"] });

      expect(parsed).toEqual({
        kind: "installation",
        installationId: 1001,
        repos: ["me/a", "me/b"],
        wholeInstallation: false
      });
    });

    it("covers the whole installation when the event names no repos", () => {
      const parsed = installation({});

      expect(parsed).toEqual({
        kind: "installation",
        installationId: 1001,
        repos: [],
        wholeInstallation: true
      });
    });

    it.each(["unsuspend", "new_permissions_accepted"])("looks at everything on %s", action => {
      const parsed = installation({ action, repositories: ["me/a"] });

      expect(parsed).toMatchObject({ kind: "installation", wholeInstallation: false });
    });

    it.each(["deleted", "suspend"])("ignores an installation that was %s", action => {
      const parsed = installation({ action });

      expect(parsed).toEqual({ kind: "ignored", reason: `the installation was ${action}` });
    });

    it("names the repos that were added to an installation", () => {
      const parsed = repositories({ added: ["me/new"], installationId: 7 });

      expect(parsed).toEqual({
        kind: "installation",
        installationId: 7,
        repos: ["me/new"],
        wholeInstallation: false
      });
    });

    it.each([
      ["repositories were removed", { action: "removed", added: [] }],
      ["added with nothing listed", { action: "added", added: [] }]
    ])("ignores an update where %s", (_name, options) => {
      const parsed = repositories(options);

      expect(parsed.kind).toBe("ignored");
    });

    it("is invalid without the installation's ID", () => {
      const payload = { ...installationEvent({}), installation: {} };

      const parsed = parseWebhook("installation", payload);

      expect(parsed.kind).toBe("invalid");
    });
  });

  describe("anything else", () => {
    it.each(["ping", "pull_request", "issues", ""])("ignores the %p event", eventName => {
      const payload = pushEvent();
      const parsed = parseWebhook(eventName, payload);

      expect(parsed).toEqual({
        kind: "ignored",
        reason: `the ${eventName} event is not one we act on`
      });
    });

    it.each([[null], [undefined], ["text"], [5], [[]], [{}]])(
      "is invalid, and does not throw, for the payload %p",
      payload => {
        for (const eventName of ["push", "check_suite", "check_run", "status"]) {
          const parsed = parseWebhook(eventName, payload);

          expect(parsed.kind).toBe("invalid");
        }
      }
    );
  });
});
