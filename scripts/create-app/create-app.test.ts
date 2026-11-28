import { afterEach, describe, expect, it } from "bun:test";
import { mkdtemp, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildManifest, createApp, type ManifestTemplate } from "./create-app";

describe("creating the GitHub App through the manifest flow", () => {
  const directories: string[] = [];

  afterEach(async () => {
    for (const directory of directories.splice(0)) {
      await rm(directory, { recursive: true, force: true });
    }
  });

  const template: ManifestTemplate = {
    description: "Test app",
    public: false,
    hook_attributes: { active: true },
    default_permissions: { contents: "write" },
    default_events: ["push"]
  };

  const conversion = {
    id: 4242,
    slug: "my-audit-fix",
    html_url: "https://github.com/apps/my-audit-fix",
    pem: "-----BEGIN RSA PRIVATE KEY-----\nabc\n-----END RSA PRIVATE KEY-----\n",
    webhook_secret: "generated-secret-0123456789"
  };

  const makeOutputDirectory = async () => {
    const temporaryRoot = tmpdir();
    const prefix = join(temporaryRoot, "audit-fix-create-app-");
    const directory = await mkdtemp(prefix);
    directories.push(directory);
    return directory;
  };

  /** Starts the flow with a stand-in for GitHub's API, and resolves once the local server is listening. */
  const start = async (answer: (url: string) => Response = () => Response.json(conversion)) => {
    const outputDirectory = await makeOutputDirectory();
    const conversions: string[] = [];
    const fakeGitHubApi = (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input);
      conversions.push(`${init?.method ?? "GET"} ${url}`);
      const response = answer(url);
      return Promise.resolve(response);
    };

    let address = "";
    const finished = createApp({
      template,
      workerUrl: "https://audit-fix.example.workers.dev/",
      name: "my-audit-fix",
      outputDirectory,
      fetch: fakeGitHubApi as typeof fetch,
      githubApiUrl: "https://api.github.test",
      onReady: ready => {
        address = ready;
      }
    });
    // Avoids an unhandled rejection while a test is still making its requests.
    finished.catch(() => undefined);
    return { finished, address, outputDirectory, conversions };
  };

  /** The form's action and manifest, as the browser would read them from the page the flow serves. */
  const readForm = async (address: string) => {
    const response = await fetch(address);
    const page = await response.text();
    const action = /action="([^"]+)"/.exec(page)?.[1] ?? "";
    const encoded = /name="manifest" value="([^"]+)"/.exec(page)?.[1] ?? "";
    const json = encoded
      .replaceAll("&quot;", '"')
      .replaceAll("&lt;", "<")
      .replaceAll("&gt;", ">")
      .replaceAll("&amp;", "&");
    const manifest = JSON.parse(json) as Record<string, unknown>;
    return { action: action.replaceAll("&amp;", "&"), manifest };
  };

  describe("the manifest", () => {
    it("adds the worker's address to what is the same for everyone, without a trailing slash", () => {
      const manifest = buildManifest(template, {
        name: "my-audit-fix",
        workerUrl: "https://audit-fix.example.workers.dev/",
        redirectUrl: "http://127.0.0.1:5000/callback"
      });

      expect(manifest).toEqual({
        ...template,
        name: "my-audit-fix",
        url: "https://audit-fix.example.workers.dev",
        redirect_url: "http://127.0.0.1:5000/callback",
        hook_attributes: { active: true, url: "https://audit-fix.example.workers.dev/webhook" }
      });
    });

    it("asks for the permissions and events the Worker needs, and nothing it does not", async () => {
      const text = await readFile(new URL("../../app-manifest.json", import.meta.url), "utf8");
      const committed = JSON.parse(text) as ManifestTemplate;

      expect(committed.default_permissions).toEqual({
        contents: "write",
        pull_requests: "write",
        workflows: "write",
        checks: "read",
        statuses: "read",
        metadata: "read"
      });
      expect(committed.default_events).toEqual(["push", "check_suite", "check_run", "status"]);
      expect(committed.public).toBe(false);
    });
  });

  describe("the page the browser is sent to", () => {
    it("posts the manifest to GitHub, with a redirect back to the local server", async () => {
      const { address } = await start();

      const { action, manifest } = await readForm(address);

      expect(action).toStartWith("https://github.com/settings/apps/new?state=");
      expect(manifest["redirect_url"]).toBe(`${address}callback`);
      expect(manifest["name"]).toBe("my-audit-fix");
    });

    it("targets the organisation when one is given", async () => {
      const outputDirectory = await makeOutputDirectory();
      let address = "";
      const finished = createApp({
        template,
        workerUrl: "https://audit-fix.example.workers.dev",
        name: "my-audit-fix",
        organisation: "my org",
        outputDirectory,
        onReady: ready => {
          address = ready;
        }
      });
      finished.catch(() => undefined);

      const { action } = await readForm(address);

      expect(action).toStartWith("https://github.com/organizations/my%20org/settings/apps/new?");
    });
  });

  describe("the callback from GitHub", () => {
    const callback = async (address: string, query: Record<string, string>) => {
      const url = new URL("callback", address);
      for (const [name, value] of Object.entries(query)) {
        url.searchParams.set(name, value);
      }
      return fetch(url);
    };

    const stateOf = async (address: string) => {
      const { action } = await readForm(address);
      return new URL(action).searchParams.get("state") ?? "";
    };

    it("exchanges the code and writes the key and the webhook secret for the owner only", async () => {
      const { finished, address, outputDirectory, conversions } = await start();
      const state = await stateOf(address);

      const response = await callback(address, { code: "the-code", state });
      const created = await finished;

      expect(response.status).toBe(200);
      expect(conversions).toEqual([
        "POST https://api.github.test/app-manifests/the-code/conversions"
      ]);
      expect(created.appId).toBe("4242");
      expect(created.appUrl).toBe("https://github.com/apps/my-audit-fix");
      const expectedKeyPath = join(outputDirectory, "my-audit-fix.private-key.pem");
      expect(created.privateKeyPath).toBe(expectedKeyPath);
      const key = await readFile(created.privateKeyPath, "utf8");
      const secret = await readFile(created.webhookSecretPath, "utf8");
      expect(key).toBe(conversion.pem);
      expect(secret).toBe(conversion.webhook_secret);
      for (const path of [created.privateKeyPath, created.webhookSecretPath]) {
        const info = await stat(path);
        expect(info.mode & 0o777).toBe(0o600);
      }
    });

    it("ignores a callback whose state is not the one it started with", async () => {
      const { finished, address, conversions } = await start();
      const state = await stateOf(address);

      const forged = await callback(address, { code: "stolen", state: "somebody-elses" });
      const genuine = await callback(address, { code: "the-code", state });
      await finished;

      expect(forged.status).toBe(400);
      expect(genuine.status).toBe(200);
      expect(conversions).toEqual([
        "POST https://api.github.test/app-manifests/the-code/conversions"
      ]);
    });

    it("fails, writing nothing, when GitHub refuses the code", async () => {
      const { finished, address, outputDirectory } = await start(
        () => new Response("", { status: 404 })
      );
      const state = await stateOf(address);

      const response = await callback(address, { code: "old-code", state });

      await expect(finished).rejects.toThrow("GitHub refused the code (404)");
      expect(response.status).toBe(502);
      const glob = new Bun.Glob("*");
      const scanned = glob.scan(outputDirectory);
      const written = await Array.fromAsync(scanned);
      expect(written).toEqual([]);
    });

    it("fails when GitHub's answer is not the shape it documents", async () => {
      const { finished, address } = await start(() => Response.json({ id: 1 }));
      const state = await stateOf(address);

      await callback(address, { code: "the-code", state });

      await expect(finished).rejects.toThrow("not what was expected");
    });
  });
});
