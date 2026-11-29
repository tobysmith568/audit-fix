export const siteName = "audit-fix";
export const siteUrl = "https://audit-fix.tobythe.dev";
export const repoUrl = "https://github.com/tobysmith568/audit-fix";

// Which build of the site this is. The deployment passes its own build number, and every page carries it in a
// meta tag, so that a check after deploying can tell that what is served is the build that was deployed.
export const buildNumber = process.env["BUILD_NUMBER"] ?? "dev";

// What search results and social cards show for the site as a whole.
export const siteTitle = "audit-fix: automatic npm and bun audit fix pull requests";
export const siteDescription =
  "audit-fix fixes every vulnerable dependency in one pull request, not one per package, by running your package manager's own audit fix. It runs as a GitHub App and Cloudflare Worker that you own, so nothing goes through anyone else's service.";

/**
 * The pages made from the markdown files in the repository's docs directory, which stay the source of truth. The
 * files have no frontmatter (it would show as a table on GitHub), so what each page needs besides its content is here.
 */
export const docPages = {
  quickstart: {
    file: "quickstart.md",
    title: "Quickstart",
    description:
      "Set up your own audit-fix with one command: it deploys a Cloudflare Worker, creates a GitHub App, and opens the page to install it."
  },
  "how-it-works": {
    file: "how-it-works.md",
    title: "How audit-fix works",
    description:
      "How audit-fix fixes vulnerable lockfiles by pull request: the generated pipeline, which lockfiles it fixes, the token broker, when it merges, and how it keeps the pipeline and the list of lockfiles current."
  }
};

export type DocSlug = keyof typeof docPages;
