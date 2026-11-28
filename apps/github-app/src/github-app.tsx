/* @jsxImportSource hono/jsx */
/*
 * Creates audit-fix's GitHub App with GitHub's manifest flow. A manifest is the app's whole configuration
 * (app-manifest.json plus the Worker's address), and GitHub only accepts one from a form posted by a browser:
 *
 *   1. A server on your own machine serves a page that posts the manifest to GitHub.
 *   2. You confirm the app's name on GitHub, and GitHub redirects the browser back to this server with a code.
 *   3. The code is exchanged for the app's ID, private key and webhook secret.
 *
 * The server listens on 127.0.0.1 only, and stops as soon as the code has been exchanged.
 */

import { Hono } from "hono";
import { exchangeCode, type GitHubApp } from "./exchange-code";
import { openInBrowser } from "./open-in-browser";
import { FormPage, MessagePage, render, SettingsPage } from "./pages";

export interface CreateGitHubAppOptions {
  /** The Worker's address, which GitHub sends webhooks to. */
  workerUrl: string;
  /** Creates the app under this organisation instead of your own account. */
  organisation?: string | undefined;
  /** Ends on a page that shows the app's settings, for when nothing else is going to take them. */
  showSettings?: boolean;
  /** Opens a page in a browser. Replaced in tests. */
  open?: (url: string) => void;
  /** Where GitHub's API is. Replaced in tests. */
  apiUrl?: string;
}

export const createGitHubApp = async (options: CreateGitHubAppOptions): Promise<GitHubApp> => {
  const { workerUrl, organisation } = options;
  const open = options.open ?? openInBrowser;
  const apiUrl = options.apiUrl ?? "https://api.github.com";
  const state = crypto.randomUUID();
  const newAppPath = organisation
    ? `/organizations/${encodeURIComponent(organisation)}/settings/apps/new`
    : "/settings/apps/new";
  const formAction = `https://github.com${newAppPath}?state=${state}`;
  const template = await Bun.file(new URL("../app-manifest.json", import.meta.url)).json();

  return new Promise((resolve, reject) => {
    const app = new Hono();

    app.get("/", c => {
      const origin = new URL(c.req.url).origin;
      const hook = { ...template.hook_attributes, url: `${workerUrl}/webhook` };
      const manifest = {
        ...template,
        url: workerUrl,
        redirect_url: `${origin}/callback`,
        hook_attributes: hook
      };
      const manifestJson = JSON.stringify(manifest);
      const form = render(<FormPage action={formAction} manifest={manifestJson} />);
      return c.html(form);
    });

    app.get("/callback", async c => {
      const params = new URL(c.req.url).searchParams;
      if (params.get("state") !== state) {
        const refused = render(<MessagePage title={notPartOfTheFlow} text={notPartOfTheFlow} />);
        return c.html(refused, 400);
      }

      // Stops accepting connections, and lets this response finish.
      void server.stop();
      try {
        const created = await exchangeCode(apiUrl, params.get("code") ?? "");
        resolve(created);

        if (options.showSettings) {
          const settings = workerSettings(created, workerUrl);
          const settingsJson = JSON.stringify(settings, null, 2);
          const installUrl = `${created.url}/installations/new`;
          const shown = render(<SettingsPage settings={settingsJson} installUrl={installUrl} />);
          return c.html(shown);
        }
        const done = render(
          <MessagePage
            title="The GitHub App was created"
            text="You can close this tab and return to the terminal."
          />
        );
        return c.html(done);
      } catch (error) {
        reject(error);
        const failed = render(
          <MessagePage title="GitHub did not create the app" text="See the terminal." />
        );
        return c.html(failed, 502);
      }
    });

    app.notFound(c => {
      const refused = render(<MessagePage title={notPartOfTheFlow} text={notPartOfTheFlow} />);
      return c.html(refused, 400);
    });

    const server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: app.fetch });

    const address = `http://127.0.0.1:${server.port}/`;
    console.log(`If a browser does not open, go to ${address}`);
    open(address);
  });
};

/** What the Worker needs to be told, named as its bindings are. */
export const workerSettings = (app: GitHubApp, workerUrl: string): Record<string, string> => {
  return {
    APP_ID: app.id,
    APP_PRIVATE_KEY: app.privateKey,
    WEBHOOK_SECRET: app.webhookSecret,
    ALLOWED_OWNERS: app.owner,
    PUBLIC_URL: workerUrl
  };
};

const notPartOfTheFlow = "This request is not part of creating the app.";
