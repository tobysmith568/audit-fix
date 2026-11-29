# @audit-fix/website

The project's website: a splash page, and the repository's [docs](../../docs) dressed as pages. It is [Astro](https://astro.build) with static output, deployed to GitHub Pages on a custom domain (`public/CNAME`).

The markdown in `docs/` is the source of truth and is read from there, so editing it updates GitHub and the site together. The files have no frontmatter, so each page's title and description are in `src/consts.ts`. A plugin turns the links written for GitHub into links that work here: between docs, to pages, and into the code, to the same files on GitHub.

## Commands

| Command             | What it does                                                                                   |
| ------------------- | ---------------------------------------------------------------------------------------------- |
| `bun run dev`       | Serves the site with live reload.                                                              |
| `bun run build`     | Builds the site into `dist/`.                                                                  |
| `bun run preview`   | Serves the built site.                                                                         |
| `bun run typecheck` | `astro check`                                                                                  |
| `bun run lint`      | ESLint, with warnings treated as failures.                                                     |
| `bun run test`      | Unit tests, and checks of the built pages that search engines depend on (needs a build first). |
| `bun run brand`     | Redraws the icons and social card in `public/` from the site's colours and fonts.              |

## What the tests check

`src/build.test.ts` reads every built page and checks one `h1`, a title and description of a useful length, a canonical address equal to the address the page is served at (and the sitemap lists), Open Graph and Twitter tags, structured data that parses, `noindex` on the 404 only, links that point at pages that exist, and the sitemap and `robots.txt`.

## After the first deploy

- Add the domain to Google Search Console and Bing Webmaster Tools, and submit `sitemap-index.xml`.
- Check the structured data with Google's Rich Results Test.
- Set the repository's homepage and topics on GitHub.
