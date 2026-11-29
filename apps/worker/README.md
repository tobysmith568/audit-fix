# @audit-fix/worker

The audit-fix GitHub App, run as a Cloudflare Worker (Hono, TypeScript). It generates each repo's audit-fix pipeline, brokers short-lived tokens to it, opens and merges the resulting pull requests, and keeps the pipeline file itself up to date. See [how it works](../../docs/how-it-works.md) for what it does and why, and [CLAUDE.md](../../CLAUDE.md) for how the code is organised.

Everything under `src/` runs on workerd, so it uses no `node:*` imports, `Bun`, `process` or `Buffer`. Lint enforces it.

## Commands

Run these from this directory, or from the repo root, where turbo runs them across every app.

| Command                    | What it does                                                                      |
| -------------------------- | --------------------------------------------------------------------------------- |
| `bun run test`             | Every unit, handler, flow and contract test. No network, no secrets.              |
| `bun run test:integration` | Also runs the suites that need a network and the real package managers.           |
| `bun run smoke`            | Boots the real Worker in workerd through `wrangler dev` with fakes on localhost.  |
| `bun run build`            | Bundles the Worker the way a deploy does, without deploying, and prints its size. |
| `bun run deploy`           | `wrangler deploy`, to redeploy the Worker once it is set up.                      |
| `bun run typecheck`        | `tsc --noEmit`                                                                    |
| `bun run lint`             | ESLint, with warnings treated as failures.                                        |

The first deploy is done by `bun setup` from the repo root, which also creates the GitHub App and the secrets. See the [quickstart](../../docs/quickstart.md).
