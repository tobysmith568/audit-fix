import { describe, expect, it } from "bun:test";
import { createAppHarness, type AppHarness } from "../testing/app-harness";
import { pushEvent, type PushOptions } from "../webhooks/event-builders";

describe("opening a pull request for a pushed audit-fix branch", () => {
  const commitMessage =
    "fix(deps): bun audit fix\n\nOpened by https://github.com/me/app/actions/runs/1";

  const setUp = async (options: { defaultBranch?: string } = {}) => {
    const harness = await createAppHarness();
    harness.github.repo("me/app", {
      files: { "bun.lock": "lock v1", "package.json": "{}" },
      ...options
    });
    harness.github.install("me");
    return harness;
  };

  /** What the pipeline does: push a branch with a fix on it. Returns the commit it points at. */
  const pushFix = (harness: AppHarness, branch = "chore/audit-fix/bun", content = "lock v2") => {
    const exists = harness.github.headShaOf("me/app", branch) !== undefined;
    if (!exists) {
      harness.github.seedBranch("me/app", branch);
    }
    return harness.github.pushTo("me/app", branch, { "bun.lock": content }, commitMessage);
  };

  const deliverPush = async (harness: AppHarness, options: PushOptions, deliveryId?: string) => {
    const payload = pushEvent(options);
    const response = await harness.deliver("push", payload, deliveryId);
    await harness.drain();
    return response;
  };

  const pullRequests = (harness: AppHarness) => harness.github.pullRequestsOf("me/app");

  describe("when the app pushes an audit-fix branch", () => {
    it("opens a pull request into the default branch, titled and described by the commit", async () => {
      const harness = await setUp();
      const sha = pushFix(harness);

      await deliverPush(harness, { sha });

      const [pr] = pullRequests(harness);
      const all = pullRequests(harness);
      expect(all).toHaveLength(1);
      expect(pr).toMatchObject({
        title: "fix(deps): bun audit fix",
        body: "Opened by https://github.com/me/app/actions/runs/1",
        headRef: "chore/audit-fix/bun",
        baseRef: "main",
        state: "open",
        authorLogin: harness.github.botLogin
      });
    });

    it("targets the repo's own default branch, whatever it is called", async () => {
      const harness = await setUp({ defaultBranch: "trunk" });
      const sha = pushFix(harness);

      await deliverPush(harness, { sha });

      const [pr] = pullRequests(harness);
      expect(pr?.baseRef).toBe("trunk");
    });

    it("does the same for another supported manager's branch", async () => {
      const harness = await setUp();
      const sha = pushFix(harness, "chore/audit-fix/npm");

      await deliverPush(harness, { ref: "chore/audit-fix/npm", sha });

      const [pr] = pullRequests(harness);
      expect(pr?.headRef).toBe("chore/audit-fix/npm");
    });

    it("does the same for the branch of a lockfile in a subdirectory", async () => {
      const harness = await setUp();
      const branch = "chore/audit-fix/apps-web-bun-lock";
      harness.github.seedBranch("me/app", branch);
      const sha = harness.github.pushTo(
        "me/app",
        branch,
        { "apps/web/bun.lock": "lock v2" },
        "fix(deps): bun audit fix in apps/web\n\nOpened by https://github.com/me/app/actions/runs/1"
      );

      await deliverPush(harness, { ref: branch, sha });

      const [pr] = pullRequests(harness);
      expect(pr).toMatchObject({
        title: "fix(deps): bun audit fix in apps/web",
        headRef: branch,
        baseRef: "main"
      });
    });

    it("reads and writes with a token for that repo alone, that can do only what this needs", async () => {
      const harness = await setUp();
      harness.github.repo("me/other");
      const sha = pushFix(harness);

      await deliverPush(harness, { sha });

      const [issued] = harness.github.issuedTokens;
      expect(harness.github.issuedTokens).toHaveLength(1);
      expect(issued?.repositories).toEqual(["app"]);
      expect(issued?.permissions).toEqual({ contents: "read", pull_requests: "write" });
    });

    it("logs the pull request it opened", async () => {
      const harness = await setUp();
      const sha = pushFix(harness);

      await deliverPush(harness, { sha });

      const [entry] = harness.logger.find("info", "pull request opened");
      expect(entry?.fields["number"]).toBe(1);
      expect(entry?.fields["repository"]).toBe("me/app");
    });
  });

  describe("when the same push is handled more than once", () => {
    it("leaves one pull request when the delivery is redelivered", async () => {
      const harness = await setUp();
      const sha = pushFix(harness);

      await deliverPush(harness, { sha }, "delivery-1");
      await deliverPush(harness, { sha }, "delivery-1");

      const created = harness.github.callsTo("createPullRequest");
      const all = pullRequests(harness);
      expect(all).toHaveLength(1);
      expect(created).toHaveLength(1);
    });

    it("says why the second delivery did nothing", async () => {
      const harness = await setUp();
      const sha = pushFix(harness);

      await deliverPush(harness, { sha });
      await deliverPush(harness, { sha });

      const skips = harness.logger.find("info", "no pull request opened");
      const reasons = skips.map(entry => entry.fields["reason"]);
      expect(reasons).toEqual(["pull request #1 is already open"]);
    });

    it("leaves one pull request when two deliveries are handled at the same time", async () => {
      const harness = await setUp();
      const sha = pushFix(harness);
      const payload = pushEvent({ sha });

      await Promise.all([
        harness.deliver("push", payload, "delivery-a"),
        harness.deliver("push", payload, "delivery-b")
      ]);
      await harness.drain();

      const all = pullRequests(harness);
      expect(all).toHaveLength(1);
    });

    it("does not open a second pull request when the next run force-pushes over the branch", async () => {
      const harness = await setUp();
      const first = pushFix(harness);
      await deliverPush(harness, { sha: first });

      const second = pushFix(harness, "chore/audit-fix/bun", "lock v3");
      await deliverPush(harness, { sha: second });

      const created = harness.github.callsTo("createPullRequest");
      const all = pullRequests(harness);
      expect(all).toHaveLength(1);
      expect(created).toHaveLength(1);
    });

    it("opens a new pull request when the earlier one has been merged and the pipeline pushes again", async () => {
      const harness = await setUp();
      const first = pushFix(harness);
      await deliverPush(harness, { sha: first });
      await harness.github.mergePullRequest("me/app", 1, { sha: first, method: "squash" });
      await harness.github.deleteBranch("me/app", "chore/audit-fix/bun");

      const second = pushFix(harness, "chore/audit-fix/bun", "lock v3");
      await deliverPush(harness, { sha: second });

      const open = pullRequests(harness).filter(pr => pr.state === "open");
      const all = pullRequests(harness);
      expect(all).toHaveLength(2);
      expect(open).toHaveLength(1);
    });

    it("opens a new pull request when the earlier one was closed by a person", async () => {
      const harness = await setUp();
      const first = pushFix(harness);
      await deliverPush(harness, { sha: first });
      await harness.github.closePullRequest("me/app", 1);

      const second = pushFix(harness, "chore/audit-fix/bun", "lock v3");
      await deliverPush(harness, { sha: second });

      const all = pullRequests(harness);
      expect(all).toHaveLength(2);
    });
  });

  describe("dismisses without asking GitHub anything", () => {
    it.each<[string, PushOptions]>([
      ["a push to the default branch", { ref: "main" }],
      ["a push to an unrelated branch", { ref: "feature/x" }],
      [
        "a push to a branch that only starts like an audit-fix one",
        { ref: "chore/audit-fixes/bun" }
      ],
      ["a push to a sync branch", { ref: "chore/audit-fix-sync/abcd1234" }],
      ["a tag", { ref: "refs/tags/chore/audit-fix/bun" }],
      ["a deletion of the branch", { deleted: true }],
      ["a delivery with no installation", { installationId: null }]
    ])("%s", async (_name, options) => {
      const harness = await setUp();

      await deliverPush(harness, options);

      expect(harness.github.calls).toEqual([]);
      const all = pullRequests(harness);
      expect(all).toEqual([]);
    });

    it("a push in a repo whose owner is not allowed, even though the app is installed there", async () => {
      const harness = await setUp();
      harness.github.repo("stranger/app");
      harness.github.install("stranger");

      await deliverPush(harness, { repo: "stranger/app" });

      const [entry] = harness.logger.find("warn", "push ignored");
      expect(harness.github.calls).toEqual([]);
      expect(entry?.fields["reason"]).toBe("the repository's owner is not allowed");
    });
  });

  describe("does not open a pull request for a push by someone else", () => {
    it.each<[string, PushOptions]>([
      ["a person", { sender: "mallory", senderType: "User" }],
      ["another app", { sender: "renovate[bot]", senderType: "Bot" }],
      ["a person who has our bot's login", { senderType: "User" }]
    ])("%s", async (_name, options) => {
      const harness = await setUp();
      const sha = pushFix(harness);

      await deliverPush(harness, { sha, ...options });

      const [entry] = harness.logger.find("warn", "push ignored");
      const all = pullRequests(harness);
      expect(all).toEqual([]);
      expect(entry?.fields["reason"]).toContain("not audit-fix-test[bot]");
    });

    it("without even minting a token", async () => {
      const harness = await setUp();
      const sha = pushFix(harness);

      await deliverPush(harness, { sha, sender: "mallory", senderType: "User" });

      expect(harness.github.issuedTokens).toEqual([]);
    });
  });

  describe("when GitHub refuses or fails", () => {
    it("leaves it be when GitHub refuses to create the pull request (422), and says so", async () => {
      const harness = await setUp();
      const sha = pushFix(harness);
      harness.github.failNext("createPullRequest", 422, "No commits between main and the branch");

      await deliverPush(harness, { sha });

      const [entry] = harness.logger.find("info", "no pull request opened");
      const all = pullRequests(harness);
      expect(all).toEqual([]);
      expect(entry?.fields["reason"]).toBe(
        "GitHub refused: No commits between main and the branch"
      );
    });

    it("fails, and logs it, when GitHub has a problem (500)", async () => {
      const harness = await setUp();
      const sha = pushFix(harness);
      harness.github.failNext("createPullRequest", 500, "Server Error");
      const payload = pushEvent({ sha });

      await harness.deliver("push", payload, "delivery-9");

      const drained = harness.drain();
      await expect(drained).rejects.toMatchObject({ status: 500 });
      const [entry] = harness.logger.find("error", "webhook handler failed");
      expect(entry?.fields["delivery"]).toBe("delivery-9");
    });

    it("fails, and logs it, when the head commit cannot be found", async () => {
      const harness = await setUp();
      pushFix(harness);
      const payload = pushEvent({ sha: "f".repeat(40) });

      await harness.deliver("push", payload);

      const drained = harness.drain();
      await expect(drained).rejects.toMatchObject({ status: 404 });
    });
  });
});
