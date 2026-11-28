import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";

/**
 * Creates a GitHub App through GitHub's manifest flow, so the permissions and events the Worker needs are set
 * exactly, and the private key and webhook secret land in files instead of being copied out of a web page.
 *
 *   1. A local server shows a page that posts the manifest to GitHub.
 *   2. You confirm the app's name on GitHub. GitHub redirects the browser back to the local server with a code.
 *   3. The code is exchanged for the app's ID, private key and webhook secret, which are written to files.
 *
 * Nothing here talks to the Worker, and nothing is sent anywhere except GitHub.
 */

/** The parts of the manifest that are the same for every deployment (app-manifest.json). */
export interface ManifestTemplate {
  description: string;
  public: boolean;
  hook_attributes: { active: boolean };
  default_permissions: Record<string, string>;
  default_events: string[];
}

export interface CreateAppOptions {
  template: ManifestTemplate;
  /** The Worker's address, for example https://audit-fix.your-subdomain.workers.dev. */
  workerUrl: string;
  /** The app's name, which GitHub requires to be unique. */
  name: string;
  /** Creates the app under this organisation instead of the signed-in account. */
  organisation?: string;
  /** Where the private key and webhook secret are written. */
  outputDirectory: string;
  /** Talks to GitHub's API. Replaced in tests. */
  fetch?: typeof fetch;
  /** Where GitHub is. Replaced in tests. */
  githubUrl?: string;
  githubApiUrl?: string;
  /** Called with the address to open in a browser once the local server is listening. */
  onReady(address: string): void;
  /** The port for the local server. Defaults to any free one. */
  port?: number;
}

export interface CreatedApp {
  appId: string;
  slug: string;
  /** The app's public page on GitHub, which is where it is installed from. */
  appUrl: string;
  privateKeyPath: string;
  webhookSecretPath: string;
}

export interface Manifest extends ManifestTemplate {
  name: string;
  url: string;
  redirect_url: string;
  hook_attributes: { active: boolean; url: string };
}

const conversionSchema = z.object({
  id: z.number().int(),
  slug: z.string().regex(/^[A-Za-z0-9-]+$/, "is not a plain slug"),
  html_url: z.string(),
  pem: z.string(),
  webhook_secret: z.string()
});

export const buildManifest = (
  template: ManifestTemplate,
  details: { name: string; workerUrl: string; redirectUrl: string }
): Manifest => {
  const workerUrl = details.workerUrl.replace(/\/+$/, "");
  return {
    ...template,
    name: details.name,
    url: workerUrl,
    redirect_url: details.redirectUrl,
    hook_attributes: { ...template.hook_attributes, url: `${workerUrl}/webhook` }
  };
};

/** The page that posts the manifest to GitHub. It submits itself, and has a button for when scripts are off. */
export const formPage = (manifest: Manifest, action: string): string => {
  const json = JSON.stringify(manifest);
  return `<!doctype html>
<html lang="en">
  <head><meta charset="utf-8"><title>Create the audit-fix GitHub App</title></head>
  <body>
    <p>Sending the app's manifest to GitHub. If nothing happens, press the button.</p>
    <form id="create" method="post" action="${escapeHtml(action)}">
      <input type="hidden" name="manifest" value="${escapeHtml(json)}">
      <button type="submit">Create the GitHub App</button>
    </form>
    <script>document.getElementById("create").submit();</script>
  </body>
</html>
`;
};

/**
 * Runs the flow to the end: resolves once the app exists and its secrets are on disk, rejects if GitHub refuses
 * the exchange. A callback with the wrong state is ignored, so a stray request cannot end the flow.
 */
export const createApp = (options: CreateAppOptions): Promise<CreatedApp> => {
  const githubUrl = options.githubUrl ?? "https://github.com";
  const githubApiUrl = options.githubApiUrl ?? "https://api.github.com";
  const send = options.fetch ?? fetch;
  const state = crypto.randomUUID();
  const settingsPath = options.organisation
    ? `/organizations/${encodeURIComponent(options.organisation)}/settings/apps/new`
    : "/settings/apps/new";
  const action = `${githubUrl}${settingsPath}?state=${state}`;

  return new Promise<CreatedApp>((resolve, reject) => {
    const server = Bun.serve({
      hostname: "127.0.0.1",
      port: options.port ?? 0,
      fetch: async request => {
        const url = new URL(request.url);
        if (url.pathname === "/") {
          const manifest = buildManifest(options.template, {
            name: options.name,
            workerUrl: options.workerUrl,
            redirectUrl: `${url.origin}/callback`
          });
          const page = formPage(manifest, action);
          return html(page);
        }
        if (url.pathname !== "/callback") {
          return new Response("Not found", { status: 404 });
        }
        if (url.searchParams.get("state") !== state) {
          return new Response("This request did not come from the flow that was started.", {
            status: 400
          });
        }
        const code = url.searchParams.get("code") ?? "";
        try {
          const converted = await exchangeCode(send, githubApiUrl, code);
          const created = await saveApp(converted, options.outputDirectory);
          resolve(created);
          const page = donePage(created);
          return html(page);
        } catch (error) {
          reject(error);
          return new Response("GitHub did not create the app. See the terminal.", { status: 502 });
        } finally {
          // Let the response reach the browser before the server goes away.
          setTimeout(() => void server.stop(), 100);
        }
      }
    });
    options.onReady(`http://127.0.0.1:${server.port}/`);
  });
};

const exchangeCode = async (send: typeof fetch, apiUrl: string, code: string) => {
  const url = `${apiUrl}/app-manifests/${encodeURIComponent(code)}/conversions`;
  const response = await send(url, {
    method: "POST",
    headers: { accept: "application/vnd.github+json", "x-github-api-version": "2022-11-28" }
  });
  if (!response.ok) {
    throw new Error(`GitHub refused the code (${response.status}). Start again for a fresh one.`);
  }
  const body: unknown = await response.json();
  const parsed = conversionSchema.safeParse(body);
  if (!parsed.success) {
    throw new Error(`GitHub's answer was not what was expected: ${parsed.error.message}`);
  }
  return parsed.data;
};

const saveApp = async (
  converted: z.output<typeof conversionSchema>,
  directory: string
): Promise<CreatedApp> => {
  await mkdir(directory, { recursive: true });
  const privateKeyPath = join(directory, `${converted.slug}.private-key.pem`);
  const webhookSecretPath = join(directory, `${converted.slug}.webhook-secret`);
  // Secrets are readable by their owner only. The webhook secret has no trailing newline, because
  // `wrangler secret put` would keep it as part of the value.
  await writeFile(privateKeyPath, converted.pem, { mode: 0o600 });
  await writeFile(webhookSecretPath, converted.webhook_secret, { mode: 0o600 });
  return {
    appId: String(converted.id),
    slug: converted.slug,
    appUrl: converted.html_url,
    privateKeyPath,
    webhookSecretPath
  };
};

const donePage = (created: CreatedApp): string => {
  const name = escapeHtml(created.slug);
  return `<!doctype html>
<html lang="en">
  <head><meta charset="utf-8"><title>GitHub App created</title></head>
  <body><p>The GitHub App ${name} was created. Return to the terminal for what to do next.</p></body>
</html>
`;
};

const html = (body: string): Response => {
  return new Response(body, { headers: { "content-type": "text/html; charset=utf-8" } });
};

const escapeHtml = (text: string): string => {
  return text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
};
