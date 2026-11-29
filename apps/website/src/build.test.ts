import { Glob } from "bun";
import { describe, expect, it } from "bun:test";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { siteUrl } from "./consts";
import { servedPathname } from "./lib/seo";

/*
 * Reads the built site and checks what search engines and link previews depend on, page by page. It needs the site
 * to have been built first, which turbo does before running tests.
 */

describe("the built site", () => {
  const dist = join(import.meta.dir, "..", "dist");

  /** Every page that was built, with its HTML and the address it is served at. */
  const readPages = async () => {
    const pages: { file: string; html: string; path: string }[] = [];
    for await (const file of new Glob("**/*.html").scan(dist)) {
      const path = join(dist, file);
      const html = await readFile(path, "utf8");
      pages.push({ file, html, path: servedPathname(`/${file}`) });
    }
    return pages;
  };

  const tag = (html: string, pattern: RegExp) => pattern.exec(html)?.[1];

  const indexable = async () => {
    const pages = await readPages();
    return pages.filter(page => !page.html.includes('name="robots" content="noindex"'));
  };

  it("has the pages that are expected", async () => {
    const pages = await readPages();

    const paths = pages.map(page => page.path).sort();
    expect(paths).toEqual(["/", "/404", "/docs", "/docs/how-it-works", "/docs/quickstart"]);
  });

  it("gives every page one h1, a title and a description of a useful length", async () => {
    const problems: string[] = [];

    for (const page of await readPages()) {
      const headings = page.html.match(/<h1[\s>]/g) ?? [];
      const title = tag(page.html, /<title>([^<]*)<\/title>/) ?? "";
      const description = tag(page.html, /<meta name="description" content="([^"]*)"/) ?? "";

      if (headings.length !== 1) {
        problems.push(`${page.path}: ${headings.length} h1 elements`);
      }
      if (title.length < 10 || title.length > 70) {
        problems.push(`${page.path}: title is ${title.length} characters: ${title}`);
      }
      if (description.length < 50 || description.length > 300) {
        problems.push(`${page.path}: description is ${description.length} characters`);
      }
    }

    expect(problems).toEqual([]);
  });

  it("gives every indexable page a different title and description", async () => {
    const pages = await indexable();

    const titles = pages.map(page => tag(page.html, /<title>([^<]*)<\/title>/));
    const descriptions = pages.map(page =>
      tag(page.html, /<meta name="description" content="([^"]*)"/)
    );
    expect(new Set(titles).size).toBe(pages.length);
    expect(new Set(descriptions).size).toBe(pages.length);
  });

  it("gives every page a canonical address that is the one it is served at", async () => {
    const problems: string[] = [];

    for (const page of await readPages()) {
      const canonical = tag(page.html, /<link rel="canonical" href="([^"]*)"/);
      if (canonical !== new URL(page.path, siteUrl).href) {
        problems.push(`${page.path}: canonical is ${canonical}`);
      }
    }

    expect(problems).toEqual([]);
  });

  it("gives every page the tags a link preview needs", async () => {
    const problems: string[] = [];

    for (const page of await readPages()) {
      for (const property of ["og:title", "og:description", "og:url", "og:image"]) {
        if (!page.html.includes(`property="${property}"`)) {
          problems.push(`${page.path}: no ${property}`);
        }
      }
      if (!page.html.includes('name="twitter:card"')) {
        problems.push(`${page.path}: no twitter:card`);
      }
    }

    expect(problems).toEqual([]);
  });

  it("puts the same build number on every page", async () => {
    const pages = await readPages();

    const builds = pages.map(page => tag(page.html, /<meta name="build-number" content="([^"]*)"/));
    expect(builds[0]).toBeTruthy();
    expect(new Set(builds).size).toBe(1);
  });

  it("keeps only the 404 out of search results", async () => {
    const pages = await readPages();

    const hidden = pages.filter(page => page.html.includes('name="robots" content="noindex"'));
    const paths = hidden.map(page => page.path);
    expect(paths).toEqual(["/404"]);
  });

  it("has structured data that parses, and says what each page is", async () => {
    const types: Record<string, string[]> = {};

    for (const page of await readPages()) {
      const scripts = page.html.matchAll(/<script type="application\/ld\+json">([^<]*)<\/script>/g);
      types[page.path] = [...scripts].map(match => JSON.parse(match[1] ?? "")["@type"]);
    }

    expect(types["/"]).toEqual(["SoftwareApplication", "FAQPage"]);
    expect(types["/docs/quickstart"]).toEqual(["TechArticle", "BreadcrumbList"]);
    expect(types["/docs/how-it-works"]).toEqual(["TechArticle", "BreadcrumbList"]);
  });

  it("links only to pages and files that exist", async () => {
    const pages = await readPages();
    const paths = pages.map(page => page.path);
    const served = new Set(paths);
    const files = new Set<string>();
    for await (const file of new Glob("**/*").scan(dist)) {
      files.add(`/${file}`);
    }
    const problems: string[] = [];

    for (const page of pages) {
      for (const match of page.html.matchAll(/<a [^>]*href="(\/[^"#]*)(#[^"]*)?"/g)) {
        const target = servedPathname(match[1] ?? "");
        if (!served.has(target) && !files.has(match[1] ?? "")) {
          problems.push(`${page.path} links to ${match[1]}`);
        }
      }
      // A link from a doc to the code must have become a link to GitHub, and not stayed a path nobody can follow.
      if (/href="(\.\.\/|[a-z-]+\.md)/.test(page.html)) {
        problems.push(`${page.path} has a link that was written for GitHub`);
      }
    }

    expect(problems).toEqual([]);
  });

  it("lists exactly the indexable pages in the sitemap", async () => {
    const sitemapPath = join(dist, "sitemap-0.xml");
    const sitemap = await readFile(sitemapPath, "utf8");

    const listed = [...sitemap.matchAll(/<loc>([^<]*)<\/loc>/g)].map(match => match[1]);
    const pages = await indexable();
    const expected = pages.map(page => new URL(page.path, siteUrl).href);
    const listedSorted = listed.sort();
    const expectedSorted = expected.sort();
    expect(listedSorted).toEqual(expectedSorted);
  });

  it("points robots.txt at the sitemap", async () => {
    const robotsPath = join(dist, "robots.txt");
    const robots = await readFile(robotsPath, "utf8");

    expect(robots).toContain(`Sitemap: ${siteUrl}/sitemap-index.xml`);
  });

  it("has the files the pages refer to", async () => {
    const problems: string[] = [];

    for (const file of [
      "favicon.svg",
      "apple-touch-icon.png",
      "og.png",
      "CNAME",
      "llms.txt",
      "schemas/audit-fix.json"
    ]) {
      const path = join(dist, file);
      const exists = await Bun.file(path).exists();
      if (!exists) {
        problems.push(file);
      }
    }

    expect(problems).toEqual([]);
  });

  it("serves the config schema at the address it names for itself", async () => {
    const path = join(dist, "schemas/audit-fix.json");
    const text = await readFile(path, "utf8");

    const schema = JSON.parse(text) as { $id: string };
    expect(schema.$id).toBe(`${siteUrl}/schemas/audit-fix.json`);
  });
});
