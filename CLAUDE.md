# audit-fix

A GitHub App that runs on a Cloudflare Worker (Hono, TypeScript). It keeps repos' lockfiles free of known vulnerabilities by generating a self-contained audit-fix pipeline for each repo, brokering short-lived tokens to it, opening and merging the resulting PRs, and keeping the pipeline file itself up to date through PRs that are never auto-merged. The fix itself always runs in GitHub Actions, never in the Worker.

## Commands

| Command                           | What it does                                                                                                                                   |
| --------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| `bun test`                        | Every unit, handler, flow and contract test. No network, no secrets. Run this constantly.                                                      |
| `bun run typecheck`               | `tsc --noEmit`                                                                                                                                 |
| `bun run lint`                    | ESLint, with warnings treated as failures                                                                                                      |
| `bun run lint:workflows`          | actionlint over the workflow files, run through `mise exec`                                                                                    |
| `bun run format` / `format:check` | Prettier                                                                                                                                       |
| `bun run test:integration`        | `INTEGRATION=1 bun test`: also runs the suites that need a network and the real tools                                                          |
| `bun run smoke`                   | `SMOKE=1 bun test src/smoke`: boots the real Worker in workerd through `wrangler dev` with fakes on localhost and exercises it. A few seconds. |
| `bun run build`                   | `wrangler deploy --dry-run`: bundles the Worker as a deploy would, prints its size.                                                            |
| `bun setup`                       | Sets up an audit-fix deployment, or redeploys it: Cloudflare queue and Worker, GitHub App, secrets (see `docs/quickstart.md`).                 |
| `bun run check`                   | typecheck, lint, workflow lint, format check, tests. CI runs these too, with `build` and `smoke` as separate jobs.                             |

Run scripts with `bun run <name>`: bun has built-in commands called `check` and `build` (and `test`) that are not these scripts. `bun setup` and `bun smoke` also work bare.

Tools are pinned with mise (`mise.toml`, `mise.lock`). CI sets up bun with `oven-sh/setup-bun` and uses mise only to install actionlint.

## How the code is organised

Code is grouped by the task it solves, not by file type. Each directory under `src/` holds its own logic, its own ports (interfaces), its own fakes and its own tests.

- `config/`: zod schema for the Worker's env bindings.
- `platform/`: injectable basics every task needs (`Clock`, `Logger`, `Scheduler`, `WorkQueue`) with a real implementation and a test double each.
- `github/`: the `AppGitHub` and `InstallationGitHub` ports, the real `fetch` clients (`app-client.ts` signs a fresh app JWT per request via `app-auth.ts`, which also converts GitHub's PKCS#1 keys to PKCS#8), `FakeGitHub` (a stateful in-memory GitHub), a fake HTTP server over it (which verifies app JWTs and scopes issued tokens to their repos), and the contract suites (`contract.ts`, `app-contract.ts`) that keep the fake honest.
- `package-managers/`: the `PackageManager` interface, the registry (the only list of supported managers) and one file per manager (bun, npm). Dependency-free.
- `workflow/`: generates a repo's pipeline (`render-workflow.ts`, built on `emit-yaml.ts`), pins third-party actions (`pins.ts`), staggers schedules (`cron.ts`), decides what counts as drift (`normalise-workflow.ts`), and has a harness that runs a generated job's steps for real (`run-workflow-steps.ts`). `goldens/` holds the expected output.
- `webhooks/`: `POST /webhook`. `verify-signature.ts` checks the HMAC over the raw body, `events.ts` parses only the fields we read into plain activity types, and `route.ts` acknowledges fast and defers the work through the `Scheduler`. `signed-webhook.ts` and `event-builders.ts` are test support.
- `open-pr/`: turns a push of an audit-fix branch by our bot into a pull request (`decide-open-pr.ts` is the pure decision, `open-pr-handler.ts` gathers and acts).
- `sync/`: keeps each repo's pipeline current by proposing pull requests, never merging them. `decide-sync.ts` (pure: `planSync` says what the pipeline should be, `decideSync` weighs the repo's history of proposals), `sync-triggers.ts` (which pushes matter), `sync-handler.ts` (gather and act for one repo), `sync-jobs.ts` (the queue consumer and fan-out), `sweep.ts` (the daily cron), `sync-webhooks.ts` (what webhooks queue), `jobs.ts` (the zod-validated job messages).
- `merge/`: merges green audit-fix pull requests (`decide-merge.ts`, `choose-merge-method.ts` pure; `merge-handler.ts` gathers and acts). Never merges anything touching `.github/workflows/` or a file outside the manager's own.
- `broker/`: the token broker behind `POST /token`. `oidc.ts` verifies GitHub OIDC tokens (port plus jose implementation), `check-claims.ts` is the pure decision on who may have a token, `token-handler.ts` gathers, decides and mints a token scoped to the one repo with `contents: write`. `mint-oidc.ts` is the OIDC test issuer.
- `smoke/`: the workerd smoke test (gated on `SMOKE=1`). `testing/wrangler-dev.ts` boots the repo's own `wrangler.jsonc` under `wrangler dev`; the Worker is given fakes on localhost for GitHub's API and the OIDC key set. It is the only test that runs the Worker outside Bun, so it covers what only workerd can show (WebCrypto key import, `yaml`, jose's remote key sets, the queue binding, the scheduled entry point).
- `testing/app-harness.ts`: wires every fake into a real app. The front door for integration tests. `testing/runner-services.ts` is a local server standing in for the Actions OIDC endpoint, fronting the app, so generated propose-job steps run for real.
- `docs/quickstart.md` is for someone setting this up for themselves: one command, `bun setup`. `docs/how-it-works.md` explains the project. Keep them separate: the quickstart says what to run and what to expect, and explanation goes in how-it-works.
- `scripts/setup.ts` is the whole setup as a short, linear script of commands (install, Cloudflare login, queue, deploy, GitHub App, secrets, install link). It is run by bun, has no tests of its own, and runs wrangler in the terminal (not through Bun's `$` shell, which pipes stdout and so stops wrangler asking questions). Keep it readable top to bottom: any logic belongs in a module beside it, like `scripts/github-app.ts`, which creates the app through GitHub's manifest flow from `app-manifest.json` (a local server catches GitHub's redirect). That module is the tested part.
- `app.ts` builds the Hono app from injected dependencies. `worker.ts` only wires real adapters and must stay trivial.

## Architecture rules

- **Gather, decide, act.** Handlers read the world through ports into plain data, pass it to a pure `decide-*` function that returns an action (or a `skip` with a reason), then act through ports. Put the exhaustive tests on the decide step.
- **Ports are REST-shaped**, one method per thing asked of GitHub, so real logic lives in handlers and not in an adapter that a fake would bypass.
- **Nothing looks at more than one repo per invocation.** The free plan allows 50 requests per invocation, so fan-out goes through the `WorkQueue` (one job per repo) and `sync-handler.ts` has a test that holds a repo to a request budget.
- **Pipeline changes are proposed, never merged.** Closing a sync pull request declines that version for good, and the branch name (a hash of the normalised pipeline) is how that is remembered without a database.
- **Everything under `src/` runs on workerd.** No `node:*` imports, no `Bun`, `process` or `Buffer` in production code (lint enforces it). Test support files (`*.test.ts`, `fake-*.ts`, `contract.ts`, `testing/`) are exempt.
- **Pure decision modules** (`decide-*.ts`, `check-claims.ts`, `choose-merge-method.ts`, the workflow renderer and normaliser) may import types from ports but never values (lint enforces it).
- **The pipeline is generated, never hand-written per repo.** All per-manager decisions happen in the generator, so the YAML is linear. Changing generated output means updating `workflow/goldens/` (`UPDATE_GOLDENS=1 bun test src/workflow/render-workflow.test.ts`) and reading the diff, because that diff is what every repo's sync PR will contain. The job that can request a token (`*-propose`) must never run repo code; a test enforces it.
- **`package-managers/` imports nothing outside its own directory** and uses no packages (lint enforces it). Package manager ids and lockfile names appear as string literals only inside that directory.
- **Validate at every boundary with zod**: config, webhook payloads, GitHub responses, OIDC claims.
- **Never log tokens.** Loggers redact sensitive-looking keys, but do not rely on it.

## Testing

- Every `*.test.ts` has exactly one top-level `describe` wrapping everything, including hooks and shared `let`s. Module level holds only imports and plain helpers. `src/conventions.test.ts` enforces it.
- The `InstallationGitHub` contract suite (`github/contract.ts`) runs against the fake directly and against the real client over the fake server. When you change GitHub behaviour, change the contract first, then make the fake and the client satisfy it.
- Assert on outcomes (state in `FakeGitHub`, `skip` reasons, log entries), not on call counts, unless call order is the behaviour.
- Every handler gets a redelivery test: the same delivery twice leaves the same end state as once.
- No sleeping, no wall clock (`FakeClock`), no real randomness.

## Code style

- Arrow functions bound to a `const`, never `function` declarations (lint enforces it).
- Do not nest a call inside another call's arguments; assign it to a well-named variable first. This applies to `await` too, and to `expect(...)` (lint enforces it).
- Braces on every `if`/`else` (lint enforces it).
- camelCase for constants, never SHOUTY_SNAKE_CASE (lint enforces it).
- Order top-level declarations: exported types and consts, non-exported consts, exported functions, then private helpers.
- Never use em dashes, in code comments or anywhere else.
