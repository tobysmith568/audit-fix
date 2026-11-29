import { docPages, repoUrl } from "../consts";

interface HastNode {
  type: string;
  tagName?: string;
  properties?: Record<string, unknown>;
  children?: HastNode[];
}

/**
 * Where a link in a doc should go on the website. The docs are written to be read on GitHub, so they link to each
 * other as files (`quickstart.md`) and to the code as paths up from the docs directory (`../apps/setup`). On the
 * site the first are pages, and the second are the same files in the repository.
 */
export const rewriteHref = (href: string): string => {
  const hasScheme = /^[a-z][a-z0-9+.-]*:/i.test(href);
  if (hasScheme || href.startsWith("#") || href.startsWith("/")) {
    return href;
  }

  const [path = "", hash] = href.split("#");
  const suffix = hash === undefined ? "" : `#${hash}`;

  const slug = Object.entries(docPages).find(([, page]) => page.file === path)?.[0];
  if (slug !== undefined) {
    return `/docs/${slug}${suffix}`;
  }

  if (path.startsWith("../")) {
    const repoPath = path.replace(/^(\.\.\/)+/, "").replace(/\/$/, "");
    const isFile = /\.[a-z0-9]+$/i.test(repoPath);
    const kind = isFile ? "blob" : "tree";
    return `${repoUrl}/${kind}/main/${repoPath}${suffix}`;
  }

  return href;
};

/** A rehype plugin that applies `rewriteHref` to every link in a page. */
export const rewriteDocLinks = () => {
  const visit = (node: HastNode) => {
    const href = node.properties?.["href"];
    if (node.type === "element" && node.tagName === "a" && typeof href === "string") {
      node.properties = { ...node.properties, href: rewriteHref(href) };
    }
    node.children?.forEach(visit);
  };

  return visit;
};
