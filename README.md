# audit-fix

A GitHub App, run as a Cloudflare Worker, that keeps your repos' lockfiles free of known vulnerabilities. It supports bun (`bun.lock`) and npm (`package-lock.json`) lockfiles at the root of a repo.

For each repo it serves, it:

1. **Generates a self-contained pipeline**, `.github/workflows/audit-fix.yml`, that runs the package manager's own audit fix on a schedule, in GitHub Actions. The fix never runs in the Worker.
2. **Brokers a short-lived token** to that pipeline (exchanged for the run's GitHub OIDC token, scoped to the one repo), so the pipeline can push a branch without any secret stored in the repo.
3. **Opens a pull request** for the branch the pipeline pushed, and **merges it** once every check on it is green.
4. **Keeps the pipeline file itself current** by proposing pull requests that it never merges. Closing one declines that version for good.

Nothing a repo's pipeline needs is hosted by anyone but you: you create your own GitHub App and deploy your own copy of the Worker. The pipeline refers only to itself, your Worker's address, and a few actions pinned by commit.

## Setting it up

See [docs/setup.md](docs/setup.md). In short: deploy the Worker, run `bun run create-app` to create the GitHub App with the right permissions and events, store the app's key and secret in Cloudflare, redeploy, and install the app on your repos.

## Working on it

| Command                    | What it does                                                            |
| -------------------------- | ----------------------------------------------------------------------- |
| `bun test`                 | Every unit, handler, flow and contract test. No network, no secrets.    |
| `bun run check`            | Typecheck, lint, workflow lint, format check and tests: what CI runs.   |
| `bun run smoke`            | Boots the real Worker in workerd with `wrangler dev` and exercises it.  |
| `bun run build`            | Bundles the Worker the way a deploy does, without deploying.            |
| `bun run test:integration` | Also runs the suites that need a network and the real package managers. |
| `bun run render`           | Prints the pipeline the Worker would generate for a repo.               |
| `bun run create-app`       | Creates the GitHub App through GitHub's manifest flow.                  |

[CLAUDE.md](CLAUDE.md) describes how the code is organised and the rules it follows.
