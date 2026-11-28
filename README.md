# audit-fix

A GitHub App, run as a Cloudflare Worker, that keeps your repos' lockfiles free of known vulnerabilities. It supports bun (`bun.lock`) and npm (`package-lock.json`) lockfiles at the root of a repo.

For each repo it serves, it:

1. **Generates a self-contained pipeline**, `.github/workflows/audit-fix.yml`, that runs the package manager's own audit fix on a schedule, in GitHub Actions. The fix never runs in the Worker.
2. **Brokers a short-lived token** to that pipeline (exchanged for the run's GitHub OIDC token, scoped to the one repo), so the pipeline can push a branch without any secret stored in the repo.
3. **Opens a pull request** for the branch the pipeline pushed, and **merges it** once every check on it is green.
4. **Keeps the pipeline file itself current** by proposing pull requests that it never merges. Closing one declines that version for good.

Nothing a repo's pipeline needs is hosted by anyone but you: you create your own GitHub App and deploy your own copy of the Worker. The pipeline refers only to itself, your Worker's address, and a few actions pinned by commit.

## Setting it up

```sh
bun setup
```

That deploys the Worker, creates the GitHub App with the right permissions and events, stores its secrets in Cloudflare, and opens the page to install it. It needs bun and Node 22.12 or newer, both pinned in `mise.toml`. See the [quickstart](docs/quickstart.md), and [how it works](docs/how-it-works.md) for what it sets up and why.

## Working on it

| Command                    | What it does                                                                              |
| -------------------------- | ----------------------------------------------------------------------------------------- |
| `bun test`                 | Every unit, handler, flow and contract test. No network, no secrets.                      |
| `bun setup`                | Sets up your own audit-fix, or redeploys it: see the quickstart.                          |
| `bun run check`            | Typecheck, lint, workflow lint, format check and tests. CI also runs `build` and `smoke`. |
| `bun run smoke`            | Boots the real Worker in workerd with `wrangler dev` and exercises it.                    |
| `bun run build`            | Bundles the Worker the way a deploy does, without deploying.                              |
| `bun run test:integration` | Also runs the suites that need a network and the real package managers.                   |

[CLAUDE.md](CLAUDE.md) describes how the code is organised and the rules it follows.
