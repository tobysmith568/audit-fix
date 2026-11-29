# @audit-fix/github-app

Creates audit-fix's GitHub App through GitHub's manifest flow. A manifest is the app's whole configuration ([app-manifest.json](app-manifest.json) plus the Worker's address), and GitHub only accepts one from a form posted by a browser. So this runs a small [Hono](https://hono.dev) server on your own machine, bound to `127.0.0.1`, that posts the manifest to GitHub, catches the redirect back once you have confirmed the app's name, and exchanges the code in it for the app's ID, private key and webhook secret. The server stops as soon as that is done, and nothing is stored.

`bun setup` uses it as part of setting everything up. To use it on its own, for when you would rather give your Worker its settings yourself:

```sh
bun run github-app --worker-url https://audit-fix.you.workers.dev [--org <login>]
```

The last page shows the settings to give your Worker, and the way to install the app. GitHub shows the private key only once, so that page cannot be opened again.

## The logo

A manifest has no way to set an app's logo, so the app is created without one. [logo.png](logo.png) is audit-fix's logo, 512 by 512 pixels, for when you want to give your app one: upload it under "Display information" in the app's settings on GitHub. It is drawn by `bun run brand` in `apps/website`, along with the site's icons, so it is the same mark.
