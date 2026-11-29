import { siteName, siteTitle } from "../consts";

/** The page's own title with the site's name after it. The home page has none, and gets the site's title. */
export const decorateTitle = (pageTitle: string | undefined): string => {
  return pageTitle ? `${pageTitle} - ${siteName}` : siteTitle;
};

/**
 * With `build.format: "file"` the pathname Astro reports is the file that is written (`/docs/quickstart.html`), but
 * the page is served, linked and listed in the sitemap without the extension. The canonical address must match.
 */
export const servedPathname = (pathname: string): string => {
  const served = pathname.replace(/index\.html$/, "").replace(/\.html$/, "");
  return served.length > 1 ? served.replace(/\/$/, "") : served;
};
