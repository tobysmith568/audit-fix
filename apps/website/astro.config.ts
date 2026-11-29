import { unified } from "@astrojs/markdown-remark";
import sitemap from "@astrojs/sitemap";
import { defineConfig } from "astro/config";
import { rewriteDocLinks } from "./src/lib/rewrite-doc-links";

// A custom domain on GitHub Pages (see public/CNAME), so there is no `base`. Static output is plain files that
// Pages can serve, and `format: "file"` makes the page for /docs/quickstart the file docs/quickstart.html.
export default defineConfig({
  site: "https://audit-fix.tobythe.dev",
  output: "static",
  trailingSlash: "never",
  build: { format: "file" },

  integrations: [sitemap({ filter: page => new URL(page).pathname !== "/404" })],

  markdown: {
    processor: unified({ rehypePlugins: [rewriteDocLinks] }),
    // Shiki puts the light colours inline and a --shiki-dark value on each token, which global.css swaps in.
    shikiConfig: { themes: { light: "github-light", dark: "github-dark" } }
  },

  // The docs are read from the repository's own docs directory, which is outside this app.
  vite: { server: { fs: { allow: ["../.."] } } }
});
