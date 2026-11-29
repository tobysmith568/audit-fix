import { afterEach, describe, expect, it } from "bun:test";
import { createInstallationGitHub, type FetchLike } from "./client";
import { defineInstallationGitHubContract, fakeContractSeed } from "./contract";
import { FakeGitHub } from "./fake-github";
import { startFakeGitHubServer, type FakeGitHubServer } from "./fake-github-server";
import { GitHubError } from "./github";

describe("createInstallationGitHub", () => {
  const servers: FakeGitHubServer[] = [];

  afterEach(async () => {
    for (const server of servers.splice(0)) {
      await server.stop();
    }
  });

  const startWorld = (maxPageSize = 2) => {
    const fake = new FakeGitHub();
    const server = startFakeGitHubServer(fake, { maxPageSize });
    servers.push(server);
    const github = createInstallationGitHub({ baseUrl: server.url, token: server.token });
    return { fake, server, github };
  };

  describe("against the fake GitHub server", () => {
    defineInstallationGitHubContract(async () => {
      const { fake, server, github } = startWorld();
      return {
        github,
        seed: fakeContractSeed(fake),
        dispose: async () => {
          await server.stop();
        }
      };
    });

    it("sends authentication and the headers GitHub requires", async () => {
      const { fake, server, github } = startWorld();
      fake.repo("me/app");

      await github.getRepoSettings("me/app");

      const [request] = server.requests;
      expect(request?.headers.get("authorization")).toBe(`Bearer ${server.token}`);
      expect(request?.headers.get("accept")).toBe("application/vnd.github+json");
      expect(request?.headers.get("x-github-api-version")).toBe("2022-11-28");
      expect(request?.headers.get("user-agent")).toBe("audit-fix");
    });

    it("maps a rejected token to a GitHubError with status 401", async () => {
      const { fake, server } = startWorld();
      fake.repo("me/app");
      const wrongToken = createInstallationGitHub({ baseUrl: server.url, token: "wrong" });

      const attempt = wrongToken.getRepoSettings("me/app");

      await expect(attempt).rejects.toMatchObject({ status: 401, message: "Bad credentials" });
    });

    it("leaves a comment, then closes, when closing with a comment", async () => {
      const { fake, github } = startWorld();
      const handle = fake.repo("me/app").withPr({ branch: "feature" });
      const number = handle.lastPullRequest?.number ?? 0;

      await github.closePullRequest("me/app", number, "Superseded by a newer version");

      const comments = handle.comments(number);
      expect(comments).toEqual(["Superseded by a newer version"]);
    });

    it("tolerates a base URL with a trailing slash", async () => {
      const { fake, server } = startWorld();
      fake.repo("me/app");
      const github = createInstallationGitHub({ baseUrl: `${server.url}/`, token: server.token });

      const settings = await github.getRepoSettings("me/app");

      expect(settings.defaultBranch).toBe("main");
    });
  });

  describe("with a stubbed fetch", () => {
    const clientWith = (respond: (url: URL, init: RequestInit) => Response | Promise<Response>) => {
      const stub: FetchLike = async (url, init) => respond(url, init);
      return createInstallationGitHub({ baseUrl: "https://api.test", token: "t", fetch: stub });
    };

    const jsonResponse = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
      Response.json(body, { status, headers });

    describe("when GitHub's response is not what we expect", () => {
      it("rejects with 502 naming the field that was wrong", async () => {
        const github = clientWith(() =>
          jsonResponse({ default_branch: 5, archived: false, fork: false })
        );

        const attempt = github.getRepoSettings("me/app");

        await expect(attempt).rejects.toMatchObject({ status: 502 });
        await expect(attempt).rejects.toThrow("default_branch");
      });

      it("rejects with 502 when the body is not JSON", async () => {
        const github = clientWith(() => new Response("<html>oops</html>", { status: 200 }));

        const attempt = github.getRepoSettings("me/app");

        await expect(attempt).rejects.toMatchObject({ status: 502 });
      });
    });

    describe("when GitHub returns an error", () => {
      it("uses GitHub's message", async () => {
        const github = clientWith(() => jsonResponse({ message: "Validation Failed" }, 422));

        const attempt = github.getRepoSettings("me/app");

        await expect(attempt).rejects.toMatchObject({ status: 422, message: "Validation Failed" });
      });

      it("falls back to the status when the body is not JSON", async () => {
        const github = clientWith(() => new Response("gateway down", { status: 503 }));

        const attempt = github.getRepoSettings("me/app");

        await expect(attempt).rejects.toMatchObject({ status: 503 });
        await expect(attempt).rejects.toBeInstanceOf(GitHubError);
      });
    });

    describe("getRepoSettings", () => {
      it("assumes every merge method is allowed when GitHub does not say", async () => {
        const github = clientWith(() =>
          jsonResponse({ default_branch: "main", archived: false, fork: false })
        );

        const settings = await github.getRepoSettings("me/app");

        expect(settings.allowedMergeMethods).toEqual(["squash", "rebase", "merge"]);
      });

      it("excludes a method GitHub says is disallowed", async () => {
        const github = clientWith(() =>
          jsonResponse({
            default_branch: "main",
            archived: false,
            fork: false,
            allow_squash_merge: true,
            allow_rebase_merge: false,
            allow_merge_commit: false
          })
        );

        const settings = await github.getRepoSettings("me/app");

        expect(settings.allowedMergeMethods).toEqual(["squash"]);
      });
    });

    describe("listFiles", () => {
      it("asks for the whole tree of the branch in one request", async () => {
        const requests: string[] = [];
        const github = clientWith(url => {
          requests.push(url.pathname + url.search);
          return jsonResponse({ sha: "t", tree: [], truncated: false });
        });

        await github.listFiles("me/app", "main");

        expect(requests).toEqual(["/repos/me/app/git/trees/main?recursive=1"]);
      });

      it("keeps files, and drops directories and submodules", async () => {
        const github = clientWith(() =>
          jsonResponse({
            sha: "t",
            tree: [
              { path: "apps", type: "tree" },
              { path: "apps/web/bun.lock", type: "blob" },
              { path: "vendor/lib", type: "commit" },
              { path: "bun.lock", type: "blob" }
            ],
            truncated: false
          })
        );

        const listing = await github.listFiles("me/app", "main");

        expect(listing).toEqual({ paths: ["apps/web/bun.lock", "bun.lock"], truncated: false });
      });

      it("passes on that GitHub truncated the listing", async () => {
        const github = clientWith(() =>
          jsonResponse({ sha: "t", tree: [{ path: "a", type: "blob" }], truncated: true })
        );

        const listing = await github.listFiles("me/app", "main");

        expect(listing).toEqual({ paths: ["a"], truncated: true });
      });

      it("returns nothing when GitHub reports an empty repo with a 409", async () => {
        const github = clientWith(() => jsonResponse({ message: "Git Repository is empty." }, 409));

        const listing = await github.listFiles("me/app", "main");

        expect(listing).toEqual({ paths: [], truncated: false });
      });

      it.each([404, 500])("fails on a %s", async status => {
        const github = clientWith(() => jsonResponse({ message: "Nope" }, status));

        const attempt = github.listFiles("me/app", "main");

        await expect(attempt).rejects.toMatchObject({ status });
      });

      it("encodes a branch name with a slash", async () => {
        const requests: string[] = [];
        const github = clientWith(url => {
          requests.push(url.pathname);
          return jsonResponse({ sha: "t", tree: [], truncated: false });
        });

        await github.listFiles("me/app", "release/1");

        expect(requests).toEqual(["/repos/me/app/git/trees/release%2F1"]);
      });
    });

    describe("pull request mapping", () => {
      const pullRequest = (overrides: Record<string, unknown>) => ({
        number: 7,
        title: "T",
        body: null,
        state: "closed",
        head: { ref: "feature", sha: "abc" },
        base: { ref: "main" },
        user: { login: "someone" },
        ...overrides
      });

      it("treats a deleted author as ghost", async () => {
        const body = pullRequest({ user: null });
        const github = clientWith(() => jsonResponse(body));

        const pr = await github.getPullRequest("me/app", 7);

        expect(pr.authorLogin).toBe("ghost");
      });

      it("treats merged_at as merged, and a missing draft flag as not a draft", async () => {
        const body = pullRequest({ merged_at: "2026-01-01T00:00:00Z" });
        const github = clientWith(() => jsonResponse(body));

        const pr = await github.getPullRequest("me/app", 7);

        expect(pr.merged).toBe(true);
        expect(pr.draft).toBe(false);
        expect(pr.body).toBe("");
      });
    });

    describe("check runs and statuses", () => {
      it("treats a status other than completed or in_progress as queued", async () => {
        const github = clientWith(() =>
          jsonResponse({
            check_runs: [
              { name: "a", status: "waiting", conclusion: null },
              { name: "b", status: "completed", conclusion: "success" }
            ]
          })
        );

        const runs = await github.listCheckRuns("me/app", "abc");

        expect(runs).toEqual([
          { name: "a", status: "queued", conclusion: null },
          { name: "b", status: "completed", conclusion: "success" }
        ]);
      });

      it("reports a combined status of error as failure", async () => {
        const github = clientWith(() => jsonResponse({ state: "error", total_count: 1 }));

        const status = await github.getCombinedStatus("me/app", "abc");

        expect(status).toEqual({ state: "failure", totalCount: 1 });
      });
    });

    describe("pagination", () => {
      it("refuses to follow a Link to a different origin", async () => {
        const github = clientWith(() =>
          jsonResponse([{ filename: "a" }], 200, {
            link: '<https://evil.test/next>; rel="next"'
          })
        );

        const attempt = github.listPullRequestFiles("me/app", 1);

        await expect(attempt).rejects.toMatchObject({ status: 502 });
        await expect(attempt).rejects.toThrow("different origin");
      });

      it("stops scanning pull requests after the configured number of pages", async () => {
        let requests = 0;
        const stub: FetchLike = async () => {
          requests += 1;
          return jsonResponse([], 200, {
            link: '<https://api.test/repos/me/app/pulls?page=2>; rel="next"'
          });
        };
        const github = createInstallationGitHub({
          baseUrl: "https://api.test",
          token: "t",
          fetch: stub,
          maxPullRequestPages: 3
        });

        await github.findPullRequests("me/app", { state: "all", headPrefix: "chore/" });

        expect(requests).toBe(3);
      });

      it("fetches a single page when looking for an exact head", async () => {
        let requests = 0;
        const stub: FetchLike = async () => {
          requests += 1;
          return jsonResponse([], 200, {
            link: '<https://api.test/repos/me/app/pulls?page=2>; rel="next"'
          });
        };
        const github = createInstallationGitHub({
          baseUrl: "https://api.test",
          token: "t",
          fetch: stub
        });

        await github.findPullRequests("me/app", { state: "all", head: "chore/audit-fix/bun" });

        expect(requests).toBe(1);
      });
    });

    describe("deleteBranch", () => {
      it("treats a 404 as already gone", async () => {
        const github = clientWith(() => jsonResponse({ message: "Not Found" }, 404));

        await github.deleteBranch("me/app", "gone");
      });

      it("treats a 422 saying the reference does not exist as already gone", async () => {
        const github = clientWith(() => jsonResponse({ message: "Reference does not exist" }, 422));

        await github.deleteBranch("me/app", "gone");
      });

      it("rethrows any other failure", async () => {
        const github = clientWith(() => jsonResponse({ message: "Server error" }, 500));

        const attempt = github.deleteBranch("me/app", "branch");

        await expect(attempt).rejects.toMatchObject({ status: 500 });
      });

      it("rethrows a 422 about something else", async () => {
        const github = clientWith(() => jsonResponse({ message: "Branch is protected" }, 422));

        const attempt = github.deleteBranch("me/app", "branch");

        await expect(attempt).rejects.toMatchObject({ status: 422 });
      });
    });
  });
});
