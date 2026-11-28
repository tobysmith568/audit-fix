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

/** The part of GitHub's answer to a manifest code that is used. */
interface ConversionResponse {
  id?: number;
  slug?: string;
  html_url: string;
  pem?: string;
  webhook_secret?: string;
  owner?: { login?: string };
}

/** Trades the code GitHub sent back for the app it made: its ID, private key and webhook secret. */
export const exchangeCode = async (apiUrl: string, code: string): Promise<GitHubApp> => {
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
