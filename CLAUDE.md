# audit-fix

A GitHub App that runs on a Cloudflare Worker (Hono, TypeScript), in a bun workspace driven by turborepo. It keeps repos' lockfiles free of known vulnerabilities by generating a self-contained audit-fix pipeline for each repo, brokering short-lived tokens to it, opening and merging the resulting PRs, and keeping the pipeline file itself up to date through PRs that are never auto-merged. The fix itself always runs in GitHub Actions, never in the Worker.

## Commands

Scripts at the root run through turbo, across every app that has them. Run a single app's scripts from its directory (`cd apps/worker && bun test` is the quick loop for the Worker).

| Command                           | What it does                                                                                                                                                                                                                                                  |
| --------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `bun run test`                    | Every unit, handler, flow and contract test in every app. No network, no secrets. The website's tests read its built pages, so turbo builds it first.                                                                                                         |
| `bun run typecheck`               | `tsc --noEmit` in the apps, `astro check` in the website                                                                                                                                                                                                      |
| `bun run lint`                    | ESLint in every app, with warnings treated as failures                                                                                                                                                                                                        |
| `bun run lint:workflows`          | actionlint over the workflow files and the generated-pipeline goldens, run through `mise exec`                                                                                                                                                                |
| `bun run format` / `format:check` | Prettier, over the whole repo                                                                                                                                                                                                                                 |
| `bun run test:integration`        | `INTEGRATION=1 bun test` in the Worker: also runs the suites that need a network and the real tools                                                                                                                                                           |
| `bun run smoke`                   | `SMOKE=1 bun test src/smoke` in the Worker: boots the real Worker in workerd through `wrangler dev` with fakes on localhost and exercises it. A few seconds.                                                                                                  |
| `bun run build`                   | `wrangler deploy --dry-run` for the Worker, which bundles it as a deploy would and prints its size, and the static build of the website                                                                                                                       |
| `bun run e2e`                     | Playwright tests of the built website, in a real browser, with an axe accessibility check on every page in both colour schemes. Needs the browser once: `bunx playwright install chromium` in `apps/website`. CI runs it as its own job, so `check` does not. |
| `bun run dev`                     | Serves the website with live reload                                                                                                                                                                                                                           |
| `bun setup`                       | Sets up an audit-fix deployment, or redeploys it: Cloudflare queue and Worker, GitHub App, secrets (see `docs/quickstart.md`). Not run through turbo, so wrangler can ask questions.                                                                          |
| `bun run github-app`              | Creates the GitHub App on its own, for people who would rather store its settings themselves (see `apps/github-app`)                                                                                                                                          |
| `bun run check`                   | typecheck, lint, test and build through turbo, then format check and workflow lint. CI runs these too, as separate jobs, with `smoke` as well.                                                                                                                |

Run scripts with `bun run <name>`: bun has built-in commands called `check`, `build` and `test` that are not these scripts. `bun setup` and `bun smoke` also work bare. A bare `bun test` at the root is not `bun run test`: it skips turbo, so the website's tests have no build to read.

Tools are pinned with mise (`mise.toml`, `mise.lock`). CI installs bun, Node and the dependencies with the composite action in `.github/actions/setup`, and uses mise only to install actionlint. Packages use bun's isolated linker (`bunfig.toml`), with Prettier's plugins hoisted to the root so Prettier can find them.

## How the repo is organised

A bun workspace, with each app under `apps/` and `turbo.json` describing the tasks. `tsconfig.base.json` holds the shared compiler options, and each app has its own `tsconfig.json` and its own `eslint.config.js`; the root has no ESLint config.

- `apps/worker`: the Worker. Everything under "How the Worker is organised" below lives in `apps/worker/src/`, and its `wrangler.jsonc` is beside it.
- `apps/setup`: `src/setup.ts` is the whole setup as a short, linear script of commands (install, Cloudflare login, queue, deploy, GitHub App, secrets, install link). It is run by bun, and runs wrangler in the terminal from `apps/worker` (not through Bun's `$` shell, which pipes stdout and so stops wrangler asking questions). Keep it readable top to bottom: any logic belongs in a module beside it, or in `apps/github-app`. Its one test checks that the queue it creates is the one `wrangler.jsonc` declares.
- `apps/github-app`: creates the GitHub App through GitHub's manifest flow, from `app-manifest.json`. A Hono server on `127.0.0.1` serves the pages (Hono JSX, in `pages.tsx`, styled by `styles.css`) and catches GitHub's redirect; `exchange-code.ts` trades the code for the app's settings. `setup` imports it with the Worker's address, and it can also run on its own (`bun run github-app --worker-url <address>`), ending on a page that shows the settings to give the Worker. It runs on Bun, so Node and Bun APIs are fine here. Every `.tsx` file starts with `/* @jsxImportSource hono/jsx */`, because Bun does not read that setting from `tsconfig.json` for files that are imported from another app.
- `apps/website`: an Astro site with static output, deployed to GitHub Pages by its own workflow. It is a splash page plus the files in `docs/` rendered as pages. `docs/` stays the source of truth and has no frontmatter, so each page's title and description are in `src/consts.ts`, and a rehype plugin rewrites the links that are written for GitHub (to other docs, and to files in the repo). Search visibility is a goal, so `src/build.test.ts` reads the built pages and checks titles, descriptions, canonicals, preview tags, structured data, links and the sitemap. `bun run e2e` drives the built site in a browser (`e2e/`, one spec per page, each with an axe check in light and dark). After each deployment the workflow runs `smoke/deployment.spec.ts` against the live site: every page carries its build's number in a `build-number` meta tag (set from `BUILD_NUMBER`, which the build is given and turbo is told about in `turbo.json`), and the smoke test passes only when the deployed pages have the number of the build that was deployed. `bun run brand` redraws the icons and social card in `public/`. Its README lists what to do after the first deploy.
- `docs/quickstart.md` is for someone setting this up for themselves: one command, `bun setup`. `docs/how-it-works.md` explains the project. Keep them separate: the quickstart says what to run and what to expect, and explanation goes in how-it-works. Both are read on GitHub and on the website, so link between them as files (`quickstart.md`) and to code as paths up from `docs/` (`../apps/setup`), and give them no frontmatter.

## How the Worker is organised

Code is grouped by the task it solves, not by file type. Each directory under `apps/worker/src/` holds its own logic, its own ports (interfaces), its own fakes and its own tests.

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
- `smoke/`: the workerd smoke test (gated on `SMOKE=1`). `testing/wrangler-dev.ts` boots the Worker's own `wrangler.jsonc` under `wrangler dev`; the Worker is given fakes on localhost for GitHub's API and the OIDC key set. It is the only test that runs the Worker outside Bun, so it covers what only workerd can show (WebCrypto key import, `yaml`, jose's remote key sets, the queue binding, the scheduled entry point).
- `testing/app-harness.ts`: wires every fake into a real app. The front door for integration tests. `testing/runner-services.ts` is a local server standing in for the Actions OIDC endpoint, fronting the app, so generated propose-job steps run for real.
- `app.ts` builds the Hono app from injected dependencies. `worker.ts` only wires real adapters and must stay trivial.

## Architecture rules

These are the Worker's. The other apps are small and follow the code style below.

- **Gather, decide, act.** Handlers read the world through ports into plain data, pass it to a pure `decide-*` function that returns an action (or a `skip` with a reason), then act through ports. Put the exhaustive tests on the decide step.
- **Ports are REST-shaped**, one method per thing asked of GitHub, so real logic lives in handlers and not in an adapter that a fake would bypass.
- **Nothing looks at more than one repo per invocation.** The free plan allows 50 requests per invocation, so fan-out goes through the `WorkQueue` (one job per repo) and `sync-handler.ts` has a test that holds a repo to a request budget.
- **Pipeline changes are proposed, never merged.** Closing a sync pull request declines that version for good, and the branch name (a hash of the normalised pipeline) is how that is remembered without a database.
- **Everything under `apps/worker/src/` runs on workerd.** No `node:*` imports, no `Bun`, `process` or `Buffer` in production code (lint enforces it). Test support files (`*.test.ts`, `fake-*.ts`, `contract.ts`, `testing/`) are exempt.
- **Pure decision modules** (`decide-*.ts`, `check-claims.ts`, `choose-merge-method.ts`, the workflow renderer and normaliser) may import types from ports but never values (lint enforces it).
- **The pipeline is generated, never hand-written per repo.** All per-manager decisions happen in the generator, so the YAML is linear. Changing generated output means updating `workflow/goldens/` (from `apps/worker`: `UPDATE_GOLDENS=1 bun test src/workflow/render-workflow.test.ts`) and reading the diff, because that diff is what every repo's sync PR will contain. The job that can request a token (`*-propose`) must never run repo code; a test enforces it.
- **`package-managers/` imports nothing outside its own directory** and uses no packages (lint enforces it). Package manager ids and lockfile names appear as string literals only inside that directory.
- **Validate at every boundary with zod**: config, webhook payloads, GitHub responses, OIDC claims.
- **Never log tokens.** Loggers redact sensitive-looking keys, but do not rely on it.

## Testing

- Every `*.test.ts` has exactly one top-level `describe` wrapping everything, including hooks and shared `let`s. Module level holds only imports and plain helpers. `apps/worker/src/conventions.test.ts` enforces it, for every app.
- The `InstallationGitHub` contract suite (`github/contract.ts`) runs against the fake directly and against the real client over the fake server. When you change GitHub behaviour, change the contract first, then make the fake and the client satisfy it.
- Assert on outcomes (state in `FakeGitHub`, `skip` reasons, log entries), not on call counts, unless call order is the behaviour.
- Every handler gets a redelivery test: the same delivery twice leaves the same end state as once.
- No sleeping, no wall clock (`FakeClock`), no real randomness.
- The website's Playwright specs (`e2e/`, `smoke/`) follow the same one-top-level-`describe` rule. Assign locators to variables before `expect`, like everything else. The smoke test checks a deployment and not behaviour, so keep it small.
- The website's `src/build.test.ts` reads the built pages, so run `bun run test` from the root, or build the site first, and keep what it checks (titles, descriptions, canonicals, preview tags, structured data, links, the sitemap) true when changing pages.

## Code style

- Arrow functions bound to a `const`, never `function` declarations (lint enforces it).
- Do not nest a call inside another call's arguments; assign it to a well-named variable first. This applies to `await` too, and to `expect(...)` (lint enforces it).
- Braces on every `if`/`else` (lint enforces it).
- camelCase for constants, never SHOUTY_SNAKE_CASE (lint enforces it).
- Order top-level declarations: exported types and consts, non-exported consts, exported functions, then private helpers.
- Never use em dashes, in code comments or anywhere else.
