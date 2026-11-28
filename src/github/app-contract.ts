import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import type { FakeGitHub } from "./fake-github";
import type { AppGitHub, RepoRef } from "./github";

/**
 * One suite of behaviour that every AppGitHub must have, run against FakeGitHub directly and against the real
 * client talking to the fake HTTP server (see contract.ts for why). The suite registers its tests inside
 * whatever `describe` calls it, so each test file keeps its single top-level `describe`.
 */

/** Sets up state in the system under test, which the port itself cannot (and should not) do. */
export interface AppContractSeed {
  /** The slug the app was created with. */
  readonly slug: string;
  repo(name: RepoRef): Promise<void>;
  /** Installs the app on an account, on every repo or only the selected ones. Returns the installation ID. */
  install(account: string, options?: { repos?: RepoRef[] }): Promise<number>;
}

export interface AppContractWorld {
  github: AppGitHub;
  seed: AppContractSeed;
  /** The time the world's GitHub believes it is, in milliseconds since the epoch. */
  now(): number;
  dispose?: () => Promise<void>;
}

export const fakeAppContractSeed = (fake: FakeGitHub): AppContractSeed => ({
  slug: fake.appSlug,
  repo: async name => {
    fake.repo(name);
  },
  install: async (account, options) => fake.install(account, options)
});

export const defineAppGitHubContract = (makeWorld: () => Promise<AppContractWorld>): void => {
  describe("AppGitHub contract", () => {
    let world: AppContractWorld;
    let github: AppGitHub;
    let seed: AppContractSeed;

    beforeEach(async () => {
      world = await makeWorld();
      github = world.github;
      seed = world.seed;
    });

    afterEach(async () => {
      await world.dispose?.();
    });

    describe("getApp", () => {
      it("identifies the app and the login its actions are attributed to", async () => {
        const app = await github.getApp();

        expect(app).toEqual({ slug: seed.slug, botLogin: `${seed.slug}[bot]` });
      });
    });

    describe("getInstallationForRepo", () => {
      it("finds the installation covering a repo", async () => {
        await seed.repo("me/app");
        const id = await seed.install("me");

        const found = await github.getInstallationForRepo("me/app");

        expect(found).toEqual({ installationId: id });
      });

      it("returns null when the app is not installed on the repo's owner", async () => {
        await seed.repo("someone/else");
        await seed.install("me");

        const found = await github.getInstallationForRepo("someone/else");

        expect(found).toBeNull();
      });

      it("returns null for a repo outside an installation limited to selected repos", async () => {
        await seed.repo("me/included");
        await seed.repo("me/excluded");
        await seed.install("me", { repos: ["me/included"] });

        const included = await github.getInstallationForRepo("me/included");
        const excluded = await github.getInstallationForRepo("me/excluded");

        expect(included).not.toBeNull();
        expect(excluded).toBeNull();
      });

      it("returns null for a repo that does not exist", async () => {
        await seed.install("me");

        const found = await github.getInstallationForRepo("me/missing");

        expect(found).toBeNull();
      });
    });

    describe("listInstallations", () => {
      it("is empty when the app is not installed anywhere", async () => {
        const installations = await github.listInstallations();

        expect(installations).toEqual([]);
      });

      it("lists every account the app is installed on", async () => {
        const first = await seed.install("me");
        const second = await seed.install("my-org");

        const installations = await github.listInstallations();

        const sorted = [...installations].sort((a, b) => a.installationId - b.installationId);
        expect(sorted).toEqual([
          { installationId: first, account: "me" },
          { installationId: second, account: "my-org" }
        ]);
      });

      it("lists them all, however many pages that takes", async () => {
        const ids: number[] = [];
        for (const account of ["a", "b", "c", "d", "e"]) {
          const id = await seed.install(account);
          ids.push(id);
        }

        const installations = await github.listInstallations();

        const listed = installations.map(installation => installation.installationId).sort();
        const expected = [...ids].sort();
        expect(listed).toEqual(expected);
      });
    });

    describe("listInstallationRepos", () => {
      it("lists every repo of the account when the installation covers them all", async () => {
        await seed.repo("me/a");
        await seed.repo("me/b");
        await seed.repo("someone/else");
        const id = await seed.install("me");

        const repos = await github.listInstallationRepos(id);

        const sorted = [...repos].sort();
        expect(sorted).toEqual(["me/a", "me/b"]);
      });

      it("lists only the selected repos when the installation is limited", async () => {
        await seed.repo("me/included");
        await seed.repo("me/excluded");
        const id = await seed.install("me", { repos: ["me/included"] });

        const repos = await github.listInstallationRepos(id);

        expect(repos).toEqual(["me/included"]);
      });

      it("lists them all, however many pages that takes", async () => {
        const names: RepoRef[] = ["me/a", "me/b", "me/c", "me/d", "me/e"];
        for (const name of names) {
          await seed.repo(name);
        }
        const id = await seed.install("me");

        const repos = await github.listInstallationRepos(id);

        const sorted = [...repos].sort();
        expect(sorted).toEqual(names);
      });

      it("is empty for an account with no repos", async () => {
        const id = await seed.install("me");

        const repos = await github.listInstallationRepos(id);

        expect(repos).toEqual([]);
      });

      it("refuses an unknown installation", async () => {
        const attempt = github.listInstallationRepos(999_999);

        await expect(attempt).rejects.toMatchObject({ name: "GitHubError", status: 404 });
      });
    });

    describe("createInstallationToken", () => {
      it("mints a token that expires in the future", async () => {
        await seed.repo("me/app");
        const id = await seed.install("me");

        const issued = await github.createInstallationToken(id, {
          repositories: ["app"],
          permissions: { contents: "write" }
        });

        const expiry = Date.parse(issued.expiresAt);
        expect(issued.token).not.toBe("");
        const currentTime = world.now();
        expect(expiry).toBeGreaterThan(currentTime);
      });

      it("mints a different token each time", async () => {
        await seed.repo("me/app");
        const id = await seed.install("me");
        const input = { repositories: ["app"], permissions: { contents: "read" as const } };

        const first = await github.createInstallationToken(id, input);
        const second = await github.createInstallationToken(id, input);

        expect(first.token).not.toBe(second.token);
      });

      it("mints a token for the whole installation when no repos are named", async () => {
        await seed.repo("me/app");
        const id = await seed.install("me");

        const issued = await github.createInstallationToken(id, {
          permissions: { metadata: "read" }
        });

        expect(issued.token).not.toBe("");
      });

      it("refuses a repo the installation cannot reach", async () => {
        await seed.repo("me/app");
        const id = await seed.install("me");

        const attempt = github.createInstallationToken(id, {
          repositories: ["missing"],
          permissions: { contents: "write" }
        });

        await expect(attempt).rejects.toMatchObject({ name: "GitHubError", status: 422 });
      });

      it("refuses a repo outside an installation limited to selected repos", async () => {
        await seed.repo("me/included");
        await seed.repo("me/excluded");
        const id = await seed.install("me", { repos: ["me/included"] });

        const attempt = github.createInstallationToken(id, {
          repositories: ["excluded"],
          permissions: { contents: "write" }
        });

        await expect(attempt).rejects.toMatchObject({ name: "GitHubError", status: 422 });
      });

      it("refuses an unknown installation", async () => {
        const attempt = github.createInstallationToken(999_999, {
          repositories: [],
          permissions: {}
        });

        await expect(attempt).rejects.toMatchObject({ name: "GitHubError", status: 404 });
      });
    });
  });
};
