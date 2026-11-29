import type { APIRoute } from "astro";
import { docPages, repoUrl, siteDescription, siteName } from "../consts";

// A short plain-text map of the site, for tools that read it rather than browse it.
export const GET: APIRoute = ({ site }) => {
  const links = Object.entries(docPages).map(([slug, page]) => {
    const url = new URL(`/docs/${slug}`, site);
    return `- [${page.title}](${url}): ${page.description}`;
  });
  const body = [
    `# ${siteName}`,
    "",
    `> ${siteDescription}`,
    "",
    "## Docs",
    "",
    ...links,
    "",
    `Source: ${repoUrl}`,
    ""
  ].join("\n");

  return new Response(body, { headers: { "Content-Type": "text/plain; charset=utf-8" } });
};
