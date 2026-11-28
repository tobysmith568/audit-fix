import { afterEach, describe, expect, it } from "bun:test";
import { FakeClock } from "../platform/fake-clock";
import { createAppGitHub } from "./app-client";
import { defineAppGitHubContract, fakeAppContractSeed } from "./app-contract";
import { fakeAppKey } from "./fake-app-key";
import { FakeGitHub } from "./fake-github";
import { startFakeGitHubServer, type FakeGitHubServer } from "./fake-github-server";
import type { FetchLike } from "./http";

describe("createAppGitHub", () => {
  const servers: FakeGitHubServer[] = [];

  afterEach(async () => {
    for (const server of servers.splice(0)) {
      await server.stop();
    }
  });

  const startWorld = async (appId = "12345") => {
    const key = await fakeAppKey();
    const clock = new FakeClock();
    const fake = new FakeGitHub({ now: () => clock.now() });
    const app = { id: appId, publicKey: key.publicKey, now: () => clock.now() };
    const server = startFakeGitHubServer(fake, { app });
    servers.push(server);
    const github = createAppGitHub({
      baseUrl: server.url,
      appId,
      privateKey: key.pkcs1Pem,
      clock
    });
    return { fake, server, github, key, clock };
  };

  describe("against the fake GitHub server", () => {
    defineAppGitHubContract(async () => {
      const { fake, server, github, clock } = await startWorld();
      return {
        github,
        seed: fakeAppContractSeed(fake),
        now: () => clock.now(),
        dispose: async () => {
          await server.stop();
        }
      };
    });

    it("authenticates every request with a JWT for the app, signed by its key", async () => {
      const { fake, server, github } = await startWorld();
      fake.repo("me/app");
      fake.install("me");

      await github.getApp();
      await github.getInstallationForRepo("me/app");

      const authorizations = server.requests.map(request => request.headers.get("authorization"));
      expect(authorizations).toHaveLength(2);
      for (const authorization of authorizations) {
        expect(authorization).toMatch(/^Bearer [\w-]+\.[\w-]+\.[\w-]+$/);
      }
    });

    it("asks for the installation of exactly the repo it is given", async () => {
      const { fake, server, github } = await startWorld();
      fake.repo("me/app");
      fake.install("me");

      await github.getInstallationForRepo("me/app");

      const [request] = server.requests;
      expect(request?.method).toBe("GET");
      expect(request?.path).toBe("/repos/me/app/installation");
    });

    it("asks for a token scoped to the given repos and permissions, and nothing wider", async () => {
      const { fake, github } = await startWorld();
      fake.repo("me/app");
      const id = fake.install("me");

      await github.createInstallationToken(id, {
        repositories: ["app"],
        permissions: { contents: "write" }
      });

      expect(fake.issuedTokens).toHaveLength(1);
      expect(fake.issuedTokens[0]?.repositories).toEqual(["app"]);
      expect(fake.issuedTokens[0]?.permissions).toEqual({ contents: "write" });
    });

    it("is refused when the JWT was signed by a different key", async () => {
      const { fake, server } = await startWorld();
      fake.repo("me/app");
      const strangerKey = await generateOtherKey();
      const stranger = createAppGitHub({
        baseUrl: server.url,
        appId: "12345",
        privateKey: strangerKey,
        clock: new FakeClock()
      });

      const attempt = stranger.getApp();

      await expect(attempt).rejects.toMatchObject({ name: "GitHubError", status: 401 });
    });

    it("is refused when the JWT names a different app", async () => {
      const { server, key } = await startWorld();
      const impostor = createAppGitHub({
        baseUrl: server.url,
        appId: "99999",
        privateKey: key.pkcs8Pem,
        clock: new FakeClock()
      });

      const attempt = impostor.getApp();

      await expect(attempt).rejects.toMatchObject({ status: 401 });
    });

    it("is refused when the clock is far enough off that the JWT has expired", async () => {
      const { server, key, clock } = await startWorld();
      const stale = new FakeClock(clock.now() - 60 * 60 * 1000);
      const github = createAppGitHub({
        baseUrl: server.url,
        appId: "12345",
        privateKey: key.pkcs8Pem,
        clock: stale
      });

      const attempt = github.getApp();

      await expect(attempt).rejects.toMatchObject({ status: 401 });
    });

    it("does not accept the installation token where an app JWT is needed", async () => {
      const { server } = await startWorld();

      const response = await fetch(`${server.url}/app`, {
        headers: { authorization: `Bearer ${server.token}` }
      });

      expect(response.status).toBe(401);
    });
  });

  describe("with a stubbed fetch", () => {
    const clientWith = async (respond: (url: URL, init: RequestInit) => Response) => {
      const key = await fakeAppKey();
      const stub: FetchLike = async (url, init) => respond(url, init);
      return createAppGitHub({
        baseUrl: "https://api.test",
        appId: "1",
        privateKey: key.pkcs8Pem,
        clock: new FakeClock(),
        fetch: stub
      });
    };

    it("rejects with 502 when the token response is missing the token", async () => {
      const github = await clientWith(() => Response.json({ expires_at: "2026-01-01T00:00:00Z" }));

      const attempt = github.createInstallationToken(1, { repositories: [], permissions: {} });

      await expect(attempt).rejects.toMatchObject({ status: 502 });
      await expect(attempt).rejects.toThrow("token");
    });

    it("rejects with 502 when the app response has no slug", async () => {
      const github = await clientWith(() => Response.json({ name: "x" }));

      const attempt = github.getApp();

      await expect(attempt).rejects.toMatchObject({ status: 502 });
    });

    it("reports a 404 for the installation as not installed, but any other failure as an error", async () => {
      const missing = await clientWith(() =>
        Response.json({ message: "Not Found" }, { status: 404 })
      );
      const broken = await clientWith(() => Response.json({ message: "boom" }, { status: 500 }));

      const found = await missing.getInstallationForRepo("me/app");
      const attempt = broken.getInstallationForRepo("me/app");

      expect(found).toBeNull();
      await expect(attempt).rejects.toMatchObject({ status: 500 });
    });

    it("never puts the token it received into an error", async () => {
      const github = await clientWith(() => Response.json({ token: "ghs_secret" }));

      const attempt = github.createInstallationToken(1, { repositories: [], permissions: {} });

      await expect(attempt).rejects.not.toThrow("ghs_secret");
    });
  });
});

const generateOtherKey = async (): Promise<string> => {
  const { exportPKCS8, generateKeyPair } = await import("jose");
  const { privateKey } = await generateKeyPair("RS256", { extractable: true });
  return exportPKCS8(privateKey);
};
