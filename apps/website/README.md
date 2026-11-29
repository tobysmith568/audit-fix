# @audit-fix/website

The project's website: a splash page, and the repository's [docs](../../docs) dressed as pages. It is [Astro](https://astro.build) with static output, deployed to GitHub Pages on a custom domain (`public/CNAME`).

The markdown in `docs/` is the source of truth and is read from there, so editing it updates GitHub and the site together. The files have no frontmatter, so each page's title and description are in `src/consts.ts`. A plugin turns the links written for GitHub into links that work here: between docs, to pages, and into the code, to the same files on GitHub.

## Commands

| Command                    | What it does                                                                                    |
| -------------------------- | ----------------------------------------------------------------------------------------------- |
| `bun run dev`              | Serves the site with live reload.                                                               |
| `bun run build`            | Builds the site into `dist/`.                                                                   |
| `bun run preview`          | Serves the built site.                                                                          |
| `bun run typecheck`        | `astro check`                                                                                   |
| `bun run lint`             | ESLint, with warnings treated as failures.                                                      |
| `bun run test`             | Unit tests, and checks of the built pages that search engines depend on (needs a build first).  |
| `bun run e2e`              | Playwright tests of the built site, in a browser, with an axe accessibility check on each page. |
| `bun run smoke:deployment` | Checks a deployed site (`SITE_URL`) is serving the build that was deployed (`BUILD_NUMBER`).    |
| `bun run brand`            | Redraws the icons and social card, and the Worker's favicon and the GitHub App's logo.          |

## What the tests check

`src/build.test.ts` reads every built page and checks one `h1`, a title and description of a useful length, a canonical address equal to the address the page is served at (and the sitemap lists), Open Graph and Twitter tags, structured data that parses, `noindex` on the 404 only, links that point at pages that exist, and the sitemap and `robots.txt`.

## End-to-end tests

`e2e/` has one spec per page, and checks what a reader would notice: the headline and the example pull request, the links between pages, which page and section the menus mark, and that links written for GitHub work here. Each page also has an accessibility test, which runs [axe](https://github.com/dequelabs/axe-core-npm/tree/develop/packages/playwright) against WCAG 2.2 A and AA in both the light and the dark colour scheme. They run `astro preview` over the built site, so build first (`bun run e2e` at the root does). The browser is a one-off install: `bunx playwright install chromium`.

## Checking a deployment

Every page has a `<meta name="build-number">` with the number the build was given in `BUILD_NUMBER` (`dev` when it was not). The deployment workflow gives the build its run number, and afterwards runs `smoke/deployment.spec.ts` against the live site. It passes only when every page answers with that number, so it fails if the deploy did not reach the site or if an older build is still being served. A new deployment can take a short while to spread, so each check keeps trying for two minutes (`SMOKE_WAIT_SECONDS`). It also checks that the stylesheet and fonts load, and that `robots.txt`, the sitemap and the social image are served.

To try it on your own machine, build with a number, serve the build, and point the test at it:

```sh
BUILD_NUMBER=7 bun run build
bunx astro preview --port 4173 &
BUILD_NUMBER=7 SITE_URL=http://localhost:4173 bun run smoke:deployment
```

## After the first deploy

- Add the domain to Google Search Console and Bing Webmaster Tools, and submit `sitemap-index.xml`.
- Check the structured data with Google's Rich Results Test.
- Set the repository's homepage and topics on GitHub.
