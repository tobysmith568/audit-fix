import { afterEach, describe, expect, it } from "bun:test";
import { readFile } from "node:fs/promises";
import { networkInterfaces } from "node:os";
import { join, resolve } from "node:path";
import { createGitHubApp, type GitHubApp } from "./github-app";

describe("creating the GitHub App", () => {
  const repoRoot = resolve(import.meta.dirname, "..");
  const workerUrl = "https://audit-fix.example.workers.dev";
  const stoppers: (() => Promise<void>)[] = [];
  /** This machine's address on the network, if it has one besides loopback. */
  const interfaces = networkInterfaces();
  const otherMachinesAddress = Object.values(interfaces)
    .flat()
    .find(entry => entry?.family === "IPv4" && !entry.internal)?.address;

  afterEach(async () => {
    for (const stop of stoppers.splice(0)) {
      await stop();
    }
  });

  const conversion = {
    id: 4242,
    slug: "audit-fix",
    html_url: "https://github.com/apps/audit-fix",
    owner: { login: "me" },
    pem: "-----BEGIN RSA PRIVATE KEY-----\nabc\n-----END RSA PRIVATE KEY-----\n",
    webhook_secret: "generated-webhook-secret-0123456789"
  };

  interface Scenario {
    /** GitHub's answer to the manifest code. */
    status?: number;
    /** Another request reaches the callback first, with a state that was never issued. */
    forgedCallbackFirst?: boolean;
    organisation?: string;
  }

  /** Stands in for GitHub's API and for the person with a browser, and records what the flow sent. */
  const run = async (scenario: Scenario = {}) => {
    const codes: string[] = [];
    const api = Bun.serve({
      port: 0,
      fetch: request => {
        const code = /\/app-manifests\/([^/]+)\/conversions$/.exec(
          new URL(request.url).pathname
        )?.[1];
        codes.push(code ?? "");
        const status = scenario.status ?? 201;
        return status === 201
          ? Response.json(conversion, { status })
          : new Response(null, { status });
      }
    });
    stoppers.push(async () => {
      await api.stop(true);
    });

    const browser: {
      address: string;
      action: string;
      manifest: Record<string, unknown>;
      /** Whether the server answered a request made through this machine's address on the network. */
      reachableFromTheNetwork?: boolean;
    } = { address: "", action: "", manifest: {} };
    const callbackStatuses: number[] = [];
    const browsing: Promise<void>[] = [];
    const browse = async (address: string) => {
      browser.address = address;
      if (otherMachinesAddress !== undefined) {
        const onTheNetwork = `http://${otherMachinesAddress}:${new URL(address).port}/`;
        browser.reachableFromTheNetwork = await fetch(onTheNetwork).then(
          () => true,
          () => false
        );
      }
      const page = await fetch(address);
      const html = await page.text();
      browser.action = unescapeHtml(/action="([^"]+)"/.exec(html)?.[1] ?? "");
      const manifestText = unescapeHtml(/name="manifest" value="([^"]+)"/.exec(html)?.[1] ?? "");
      browser.manifest = JSON.parse(manifestText) as Record<string, unknown>;

      const callback = new URL("callback", address);
      if (scenario.forgedCallbackFirst) {
        callback.searchParams.set("code", "stolen");
        callback.searchParams.set("state", "not-the-state-that-was-issued");
        const forged = await fetch(callback);
        callbackStatuses.push(forged.status);
      }
      callback.searchParams.set("code", "the-code");
      callback.searchParams.set("state", new URL(browser.action).searchParams.get("state") ?? "");
      const genuine = await fetch(callback);
      callbackStatuses.push(genuine.status);
    };

    const outcome = createGitHubApp({
      workerUrl,
      organisation: scenario.organisation,
      apiUrl: api.url.origin,
      open: address => {
        const browsed = browse(address);
        browsing.push(browsed);
      }
    });
    const settled: { app?: GitHubApp; error?: unknown } = await outcome.then(
      app => ({ app }),
      (error: unknown) => ({ error })
    );
    await Promise.all(browsing);
    return { ...settled, browser, codes, callbackStatuses };
  };

  const unescapeHtml = (text: string): string => {
    return text.replaceAll("&quot;", '"').replaceAll("&amp;", "&");
  };

  it("returns the app GitHub made, with the account that owns it", async () => {
    const result = await run();

    expect(result.app).toEqual({
      id: "4242",
      slug: "audit-fix",
      url: "https://github.com/apps/audit-fix",
      owner: "me",
      privateKey: conversion.pem,
      webhookSecret: conversion.webhook_secret
    });
    expect(result.codes).toEqual(["the-code"]);
  });

  it("sends GitHub the manifest, with the Worker's webhook address and a way back to this machine", async () => {
    const result = await run();

    const { action, manifest } = result.browser;
    expect(action).toStartWith("https://github.com/settings/apps/new?state=");
    expect(manifest["name"]).toBe("Audit Fix");
    expect(manifest["url"]).toBe(workerUrl);
    expect(manifest["hook_attributes"]).toEqual({ active: true, url: `${workerUrl}/webhook` });
    expect(manifest["redirect_url"]).toBe(`${result.browser.address}callback`);
  });

  it("creates the app under an organisation when given one", async () => {
    const result = await run({ organisation: "my org" });

    const action = result.browser.action;
    expect(action).toStartWith(
      "https://github.com/organizations/my%20org/settings/apps/new?state="
    );
  });

  it("ignores a callback that is not from the flow it started", async () => {
    const result = await run({ forgedCallbackFirst: true });

    expect(result.callbackStatuses).toEqual([400, 200]);
    expect(result.codes).toEqual(["the-code"]);
    expect(result.app?.id).toBe("4242");
  });

  it("fails when GitHub refuses the code", async () => {
    const result = await run({ status: 404 });

    const message = String(result.error);
    expect(message).toContain("GitHub refused the code (404)");
    expect(result.callbackStatuses).toEqual([502]);
  });

  it.skipIf(otherMachinesAddress === undefined)(
    "only listens on this machine, so nothing else on the network can reach it",
    async () => {
      const result = await run();

      expect(result.browser.reachableFromTheNetwork).toBe(false);
    }
  );

  it("stops listening as soon as it has the app", async () => {
    const result = await run();

    const again = fetch(result.browser.address);
    await expect(again).rejects.toThrow();
  });

  describe("the app's configuration", () => {
    it("asks for the permissions and events the Worker needs, and keeps the app private", async () => {
      const manifestPath = join(repoRoot, "app-manifest.json");
      const text = await readFile(manifestPath, "utf8");
      const manifest = JSON.parse(text) as Record<string, unknown>;

      expect(manifest["public"]).toBe(false);
      expect(manifest["default_permissions"]).toEqual({
        contents: "write",
        pull_requests: "write",
        workflows: "write",
        checks: "read",
        statuses: "read",
        metadata: "read"
      });
      expect(manifest["default_events"]).toEqual(["push", "check_suite", "check_run", "status"]);
    });
  });
});
