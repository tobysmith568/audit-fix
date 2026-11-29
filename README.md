# audit-fix

A GitHub App, run as a Cloudflare Worker, that keeps your repos' lockfiles free of known vulnerabilities. It runs your package manager's own audit fix over the whole lockfile, so everything fixable lands in one pull request and not one per package. It supports bun (`bun.lock`) and npm (`package-lock.json`) lockfiles at any depth in a repo. There is a website, with the docs, at [audit-fix.tobythe.dev](https://audit-fix.tobythe.dev).

For each repo it serves, it:

1. **Generates a self-contained pipeline**, `.github/workflows/audit-fix.yml`, that runs the package manager's own audit fix on a schedule, in GitHub Actions. The fix never runs in the Worker.
2. **Brokers a short-lived token** to that pipeline (exchanged for the run's GitHub OIDC token, scoped to the one repo), so the pipeline can push a branch without any secret stored in the repo.
3. **Opens a pull request** for the branch the pipeline pushed, and **merges it** once every check on it is green.
4. **Keeps the pipeline file itself current**, and `.audit-fix.yml`, the repo's own list of the lockfiles to fix, by proposing pull requests that it never merges. Closing one declines that version for good.

Nothing a repo's pipeline needs is hosted by anyone but you: you create your own GitHub App and deploy your own copy of the Worker. The pipeline refers only to itself, your Worker's address, and a few actions pinned by commit.

## Setting it up

```sh
bun setup
```

That deploys the Worker, creates the GitHub App with the right permissions and events, stores its secrets in Cloudflare, and opens the page to install it. It needs bun and Node 22.12 or newer, both pinned in `mise.toml`. See the [quickstart](docs/quickstart.md), and [how it works](docs/how-it-works.md) for what it sets up and why.

## What is in here

A bun workspace, run with turborepo.

| Directory                          | What it is                                                                                    |
| ---------------------------------- | --------------------------------------------------------------------------------------------- |
| [apps/worker](apps/worker)         | The Cloudflare Worker.                                                                        |
| [apps/setup](apps/setup)           | The script behind `bun setup`.                                                                |
| [apps/github-app](apps/github-app) | Creates the GitHub App through GitHub's manifest flow. Used by setup, and can run on its own. |
| [apps/website](apps/website)       | The website: a splash page, and the [docs](docs) as pages.                                    |

## Working on it

| Command                    | What it does                                                                                 |
| -------------------------- | -------------------------------------------------------------------------------------------- |
| `bun run test`             | Every unit, handler, flow and contract test, in every app. No network, no secrets.           |
| `bun run check`            | Typecheck, lint, tests and build, then format check and workflow lint. CI also runs `smoke`. |
| `bun run e2e`              | Playwright tests of the website in a browser, with an accessibility check on every page.     |
| `bun run smoke`            | Boots the real Worker in workerd with `wrangler dev` and exercises it.                       |
| `bun run build`            | Bundles the Worker the way a deploy does, without deploying, and builds the website.         |
| `bun run dev`              | Serves the website with live reload.                                                         |
| `bun run test:integration` | Also runs the suites that need a network and the real package managers.                      |
| `bun run deploy`           | Deploys the Worker again, once it is set up.                                                 |
| `bun setup`                | Sets up your own audit-fix, or redeploys it: see the quickstart.                             |
| `bun run github-app`       | Creates just the GitHub App, for when you would rather store its settings yourself.          |

[CLAUDE.md](CLAUDE.md) describes how the code is organised and the rules it follows.

## License

The Worker, the setup script, the GitHub App creator and the docs are **[ISC](LICENSE)**. You are free to fork them, change them and deploy them yourself; the copyright notice and license text need to stay with any copy.

**The website is not.** [`apps/website`](apps/website) is _source open, not open source_: it is copyrighted and is not available for re-distribution or re-use. The code is in this repository to be read, not to be taken. See [its license](apps/website/LICENSE.md).

Copyright © 2026 Toby Smith.
