/** What goes with the home page: it loads nothing but its own icon, and runs nothing. */
export const homePageHeaders = {
  "content-security-policy": "default-src 'none'; img-src 'self'"
};

/** The page at the Worker's address: a title and an icon for the tab, and a welcome in the browser's own monospace, as when it was plain text. */
export const homePageHtml = [
  "<!doctype html>",
  '<html lang="en">',
  "<head>",
  '<meta charset="utf-8">',
  '<meta name="viewport" content="width=device-width, initial-scale=1">',
  '<meta name="color-scheme" content="light dark">',
  "<title>audit-fix</title>",
  '<link rel="icon" href="/favicon.svg" type="image/svg+xml">',
  "</head>",
  "<body>",
  "<pre>Welcome to audit-fix!</pre>",
  "</body>",
  "</html>"
].join("\n");
