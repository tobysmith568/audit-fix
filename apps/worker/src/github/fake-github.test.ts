import { describe, expect, it } from "bun:test";
import { defineAppGitHubContract, fakeAppContractSeed } from "./app-contract";
import { defineInstallationGitHubContract, fakeContractSeed } from "./contract";
import { FakeGitHub } from "./fake-github";

describe("FakeGitHub", () => {
  defineInstallationGitHubContract(async () => {
    const fake = new FakeGitHub();
    return { github: fake, seed: fakeContractSeed(fake) };
  });

  describe("scenario builder", () => {
    it("creates repos with files, and reads them back", () => {
      const fake = new FakeGitHub();

      const handle = fake
        .repo("me/app")
        .withFile("bun.lock", "lock")
        .withFile("package.json", "{}");

      const lock = handle.file("bun.lock");
      const missing = handle.file("missing");
      expect(lock).toBe("lock");
      expect(missing).toBeUndefined();
    });

    it("withPr creates a branch, a pull request authored by the bot, and its checks", async () => {
      const fake = new FakeGitHub();
      const handle = fake.repo("me/app").withPr({
        branch: "chore/audit-fix/bun",
        files: { "bun.lock": "new" },
        checks: ["success", "pending"]
      });

      const number = handle.lastPullRequest?.number ?? 0;
      const headSha = handle.lastPullRequest?.headSha ?? "";
      const pr = await fake.getPullRequest("me/app", number);
      const runs = await fake.listCheckRuns("me/app", headSha);

      expect(pr.authorLogin).toBe("audit-fix-test[bot]");
      expect(pr.headSha).toBe(headSha);
      const lockOnBranch = handle.file("bun.lock", "chore/audit-fix/bun");
      expect(lockOnBranch).toBe("new");
      expect(runs).toHaveLength(2);
    });

    it("refuses to re-create an existing repo with options", () => {
      const fake = new FakeGitHub();
      fake.repo("me/app");

      const recreate = () => fake.repo("me/app", { archived: true });

      expect(recreate).toThrow("already exists");
    });

    it("pushTo moves the branch head, which makes a PR's head SHA follow", async () => {
      const fake = new FakeGitHub();
      const handle = fake.repo("me/app").withPr({ branch: "feature" });
      const number = handle.lastPullRequest?.number ?? 0;

      const newSha = handle.pushTo("feature", { "x.txt": "x" });

      const pr = await fake.getPullRequest("me/app", number);
      expect(pr.headSha).toBe(newSha);
      expect(newSha).not.toBe(handle.lastPullRequest?.headSha);
    });

    it("keeps a merged pull request's head SHA after its branch is deleted", async () => {
      const fake = new FakeGitHub();
      const handle = fake.repo("me/app").withPr({ branch: "feature" });
      const { number, headSha } = handle.lastPullRequest ?? { number: 0, headSha: "" };
      await fake.mergePullRequest("me/app", number, { sha: headSha, method: "squash" });

      await fake.deleteBranch("me/app", "feature");

      const pr = await fake.getPullRequest("me/app", number);
      expect(pr.headSha).toBe(headSha);
    });

    it("records comments left when closing", async () => {
      const fake = new FakeGitHub();
      const handle = fake.repo("me/app").withPr({ branch: "feature" });
      const number = handle.lastPullRequest?.number ?? 0;

      await fake.closePullRequest("me/app", number, "Superseded");

      const comments = handle.comments(number);
      expect(comments).toEqual(["Superseded"]);
    });
  });

  describe("call recording and failure injection", () => {
    it("records port calls in order, but not setup", async () => {
      const fake = new FakeGitHub();
      fake.repo("me/app").withFile("a.txt", "x");

      await fake.getRepoSettings("me/app");
      await fake.getFile("me/app", "a.txt");

      const methods = fake.calls.map(call => call.method);
      expect(methods).toEqual(["getRepoSettings", "getFile"]);
    });

    it("failNext makes only the next call to that method fail", async () => {
      const fake = new FakeGitHub();
      fake.repo("me/app");
      fake.failNext("getRepoSettings", 500, "boom");

      const first = fake.getRepoSettings("me/app");
      await expect(first).rejects.toMatchObject({ status: 500, message: "boom" });
      const second = await fake.getRepoSettings("me/app");

      expect(second.defaultBranch).toBe("main");
    });

    it("failNext leaves other methods alone", async () => {
      const fake = new FakeGitHub();
      fake.repo("me/app");
      fake.failNext("mergePullRequest", 405);

      const settings = await fake.getRepoSettings("me/app");

      expect(settings.defaultBranch).toBe("main");
    });

    it("failures queue and are consumed in order", async () => {
      const fake = new FakeGitHub();
      fake.repo("me/app");
      fake.failNext("getRepoSettings", 500);
      fake.failNext("getRepoSettings", 502);

      const first = fake.getRepoSettings("me/app");
      const second = fake.getRepoSettings("me/app");

      await expect(first).rejects.toMatchObject({ status: 500 });
      await expect(second).rejects.toMatchObject({ status: 502 });
    });

    it("can be made to truncate file listings, as GitHub does for a huge repo", async () => {
      const fake = new FakeGitHub();
      fake.repo("me/app", { files: { a: "1", b: "2", c: "3" } });
      fake.limitFileListings(2);

      const listing = await fake.listFiles("me/app", "main");

      expect(listing).toEqual({ paths: ["a", "b"], truncated: true });
    });

    it("callsTo filters by method", async () => {
      const fake = new FakeGitHub();
      fake.repo("me/app");
      await fake.getRepoSettings("me/app");
      await fake.listFiles("me/app", "main");

      const calls = fake.callsTo("listFiles");

      expect(calls).toHaveLength(1);
    });
  });

  describe("AppGitHub", () => {
    defineAppGitHubContract(async () => {
      const fake = new FakeGitHub();
      return { github: fake, seed: fakeAppContractSeed(fake), now: () => Date.now() };
    });

    it("finds the installation covering a repo, case-insensitively on the owner", async () => {
      const fake = new FakeGitHub();
      fake.repo("Me/app");
      const id = fake.install("me");

      const found = await fake.getInstallationForRepo("Me/app");

      expect(found).toEqual({ installationId: id });
    });

    it("mints a token scoped to the requested repos and permissions, and records it", async () => {
      const fake = new FakeGitHub({ now: () => Date.UTC(2026, 0, 1) });
      fake.repo("me/app");
      const id = fake.install("me");

      const issued = await fake.createInstallationToken(id, {
        repositories: ["app"],
        permissions: { contents: "write" }
      });

      expect(issued.expiresAt).toBe("2026-01-01T01:00:00.000Z");
      expect(fake.issuedTokens).toEqual([
        {
          installationId: id,
          token: issued.token,
          repositories: ["app"],
          permissions: { contents: "write" },
          expiresAt: issued.expiresAt
        }
      ]);
    });
  });
});
