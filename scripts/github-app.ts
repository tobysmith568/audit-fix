/**
 * Creates audit-fix's GitHub App with GitHub's manifest flow. A manifest is the app's whole configuration
 * (app-manifest.json plus the Worker's address), and GitHub only accepts one from a form posted by a browser:
 *
 *   1. A server on your own machine serves a page that posts the manifest to GitHub.
 *   2. You confirm the app's name on GitHub, and GitHub redirects the browser back to this server with a code.
 *   3. The code is exchanged for the app's ID, private key and webhook secret.
 *
 * The server listens on 127.0.0.1 only, and stops as soon as the code has been exchanged.
 */

export interface GitHubApp {
  id: string;
  slug: string;
  /** The app's page on GitHub, which is where it is installed from. */
  url: string;
  /** The account that owns the app. */
  owner: string;
  privateKey: string;
  webhookSecret: string;
}

export interface CreateGitHubAppOptions {
  /** The Worker's address, which GitHub sends webhooks to. */
  workerUrl: string;
  /** Creates the app under this organisation instead of your own account. */
  organisation?: string | undefined;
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
    const server = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch: async request => {
        const url = new URL(request.url);

        if (url.pathname === "/") {
          const hook = { ...template.hook_attributes, url: `${workerUrl}/webhook` };
          const redirect = `${url.origin}/callback`;
          const manifest = {
            ...template,
            url: workerUrl,
            redirect_url: redirect,
            hook_attributes: hook
          };
          const manifestJson = JSON.stringify(manifest);
          const page = formPage(formAction, manifestJson);
          return html(page);
        }
        if (url.pathname !== "/callback" || url.searchParams.get("state") !== state) {
          return new Response("This request is not part of creating the app.", { status: 400 });
        }

        // Stops accepting connections, and lets this response finish.
        void server.stop();
        try {
          const app = await exchangeCode(apiUrl, url.searchParams.get("code") ?? "");
          resolve(app);
          return html(
            "The GitHub App was created. You can close this tab and return to the terminal."
          );
        } catch (error) {
          reject(error);
          return new Response("GitHub did not create the app. See the terminal.", { status: 502 });
        }
      }
    });

    const address = `http://127.0.0.1:${server.port}/`;
    console.log(`If a browser does not open, go to ${address}`);
    open(address);
  });
};

export const openInBrowser = (url: string): void => {
  const opener =
    process.platform === "darwin"
      ? ["open", url]
      : process.platform === "win32"
        ? ["cmd", "/c", "start", "", url]
        : ["xdg-open", url];
  try {
    Bun.spawn(opener, { stdio: ["ignore", "ignore", "ignore"] }).unref();
  } catch {
    // With no browser to open, the address printed alongside is enough.
  }
};

/** The part of GitHub's answer to a manifest code that is used. */
interface ConversionResponse {
  id?: number;
  slug?: string;
  html_url: string;
  pem?: string;
  webhook_secret?: string;
  owner?: { login?: string };
}

const exchangeCode = async (apiUrl: string, code: string): Promise<GitHubApp> => {
  const response = await fetch(`${apiUrl}/app-manifests/${encodeURIComponent(code)}/conversions`, {
    method: "POST",
    headers: { accept: "application/vnd.github+json", "user-agent": "audit-fix-setup" }
  });
  if (!response.ok) {
    throw new Error(
      `GitHub refused the code (${response.status}). Run the script again for a fresh one.`
    );
  }
  const app = (await response.json()) as ConversionResponse;
  if (!app.id || !app.slug || !app.pem || !app.webhook_secret || !app.owner?.login) {
    throw new Error("GitHub's answer is missing something the app needs.");
  }
  return {
    id: String(app.id),
    slug: app.slug,
    url: app.html_url,
    owner: app.owner.login,
    privateKey: app.pem,
    webhookSecret: app.webhook_secret
  };
};

const html = (body: string): Response => {
  return new Response(body, { headers: { "content-type": "text/html; charset=utf-8" } });
};

/** The page that posts the manifest to GitHub. It submits itself, and has a button for when scripts are off. */
const formPage = (action: string, manifest: string): string => {
  const attribute = (text: string) => text.replaceAll("&", "&amp;").replaceAll('"', "&quot;");
  return `<!doctype html>
<meta charset="utf-8">
<title>Create the audit-fix GitHub App</title>
<p>Sending the app's manifest to GitHub. If nothing happens, press the button.</p>
<form id="create" method="post" action="${attribute(action)}">
  <input type="hidden" name="manifest" value="${attribute(manifest)}">
  <button type="submit">Create the GitHub App</button>
</form>
<script>document.getElementById("create").submit();</script>
`;
};
