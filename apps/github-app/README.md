# @audit-fix/github-app

Creates audit-fix's GitHub App through GitHub's manifest flow. A manifest is the app's whole configuration ([app-manifest.json](app-manifest.json) plus the Worker's address), and GitHub only accepts one from a form posted by a browser. So this runs a small [Hono](https://hono.dev) server on your own machine, bound to `127.0.0.1`, that posts the manifest to GitHub, catches the redirect back once you have confirmed the app's name, and exchanges the code in it for the app's ID, private key and webhook secret. The server stops as soon as that is done, and nothing is stored.

`bun setup` uses it as part of setting everything up. To use it on its own, for when you would rather give your Worker its settings yourself:

```sh
bun run github-app --worker-url https://audit-fix.you.workers.dev [--org <login>]
```

The last page shows the settings to give your Worker, and the way to install the app. GitHub shows the private key only once, so that page cannot be opened again.
