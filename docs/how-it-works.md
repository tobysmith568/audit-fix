# How audit-fix works

audit-fix keeps repos that have a lockfile free of known-vulnerable dependencies, with nothing to look after in each repo. It runs your package manager's own audit fix over the whole lockfile, so everything that can be fixed is fixed together, in one pull request per lockfile and not one pull request per package. And all of it runs in accounts you own: a GitHub App and a Cloudflare Worker that you deploy yourself, and your repos' own GitHub Actions. Nothing goes through a service that anyone else runs. To set one up, see the [quickstart](quickstart.md). This page explains what you get and why it is built the way it is.

## The loop

For each repo it serves:

1. **A pipeline in the repo runs the package manager's own audit fix on a schedule**, in GitHub Actions, and pushes a branch if that changed anything. The package manager fixes everything it can in one go, so that one branch, and the pull request for it, cover every vulnerable dependency.
2. **The Worker opens a pull request** for that branch.
3. **The Worker merges it** once every check on it is green, and deletes the branch.
4. **The Worker keeps the pipeline file itself current**, by proposing pull requests that it never merges.

Supported today: bun (`bun.lock`) and npm (`package-lock.json`), at any depth in a repo, so a monorepo can have one in each package. Other lockfiles are ignored: nothing is generated for them and nothing mentions them.

```
                            GitHub
   push / check events / installation          OIDC token (id-token: write)
          |                                              |
          v                                              v
 +---------------------- Cloudflare Worker (Hono) ----------------------+
 |  POST /webhook  verify signature, route by event                      |
 |      push to an audit-fix branch  -> open a pull request              |
 |      check_suite / check_run / status -> merge when green             |
 |      push / installation -> bring the repo's pipeline up to date      |
 |  POST /token    exchange a GitHub OIDC token for a repo-scoped token  |
 |  scheduled      once a day, look at every installed repo              |
 +-----------------------------------------------------------------------+

 In each repo: .audit-fix.yml  (which lockfiles; yours to edit)
               .github/workflows/audit-fix.yml  (generated, self-contained)
   plan     reads .audit-fix.yml and lists the lockfiles.
   fix      one run for each lockfile. Read-only. Installs, runs the audit fix, emits a patch.
   propose  one run for each lockfile. Applies the patch, gets a token from the Worker, pushes a branch.
```

## The pipeline in each repo

The Worker generates `.github/workflows/audit-fix.yml` for each repo, so it is never written by hand. It is plain, linear YAML with no reusable workflow and nothing fetched from anywhere but a few actions pinned by commit. All the per-manager decisions are made by the generator, in TypeScript with tests, and not in the YAML.

The pipeline is the same whatever lockfiles a repo has, apart from its schedule and the Worker's address. It runs on a weekday schedule (a time derived from the repo's name, so repos do not all run at once) and can be started by hand. It has a `plan` job, and a `fix` job and a `propose` job for each package manager, whose jobs are skipped when the repo has none of its lockfiles:

- **`plan`** reads [`.audit-fix.yml`](#choosing-the-lockfiles) and makes a list of lockfiles for each package manager, filtering the config by file name. Each entry also carries the commit message for its fix, chosen by [`conventionalCommits`](#commit-messages-and-pull-request-titles). It only parses the file, and runs none of the repo's code. It checks very little: a file that is missing, is not YAML, or has no list of `lockfiles` fails the job, and so the run, and an entry that is not a lockfile of a manager audit-fix supports is left out.
- **`fix`** is a job for each package manager, and runs once for each of that manager's lockfiles, as a matrix, in the lockfile's own directory. One lockfile failing does not stop the others. Each run installs, runs the package manager's audit fix, and uploads a patch of that lockfile's own files.
- **`propose`** is the same shape: a job for each manager, and a run for each of its lockfiles. When the lockfile's patch has something in it, it applies the patch, gets a token from the Worker, and pushes a branch. The branch is named after the lockfile's path, with every run of punctuation turned into a dash: `chore/audit-fix/bun-lock` for `bun.lock` at the root, and `chore/audit-fix/apps-web-bun-lock` for `apps/web/bun.lock`. It is flat because git cannot hold both `chore/audit-fix/a` and `chore/audit-fix/a/b`.

**Separate jobs for fixing and proposing, because of one GitHub rule.** `id-token: write` applies to a whole job, so any step in that job, including the install scripts of a dependency, could ask GitHub for an OIDC token and present it to the Worker. So the job that runs repo code (`fix`) has no `id-token` permission, and the job that has it (`propose`) runs no repo code: it only applies a patch, asks the Worker for a token, and pushes. It also takes its lockfiles from `plan` and never from `fix`, because anything that `fix` produces came from a job that ran repo code.

**The patch is untrusted input to `propose`.** Each fix run limits its patch to the files that manager may change in that directory (for example `apps/web/package.json` and `apps/web/bun.lock`), and `propose` applies it with `git apply --include` for exactly those files. A patch that carries anything else has that part ignored. The merge step checks the same thing again.

**The audit fix is allowed to exit non-zero.** `bun audit fix` exits 1 when advisories remain after fixing, which is a normal outcome. Whether anything changed is decided by the diff.

**Each lockfile installs in its own directory,** so the package manager reads the configuration it finds there (`bunfig.toml`, `.npmrc`). A setting that lives only at the root of the repo is not necessarily seen by an install in a subdirectory, so a lockfile in a subdirectory may need its own.

## Choosing the lockfiles

`.audit-fix.yml` is at the root of the repo, and lists the lockfiles to fix:

```yaml
lockfiles:
  - ./bun.lock
  - ./apps/web/bun.lock
ignore:
  - ./fixtures/bun.lock
```

Each entry is the path to a lockfile from the root of the repo. The file name says which package manager it is, and the directory is where the fix runs. The pipeline does not check a path beyond finding which package manager it is: it passes each one to commands only as a quoted value, never as part of a command, and a path that does not work fails its own run. The Worker is stricter about what it writes into the file, and only proposes paths made of letters, digits and `. _ @ + - /`. `ignore` lists lockfiles that audit-fix must never propose. The file is yours: audit-fix only edits the `lockfiles` list (and writes `conventionalCommits` once, when it first creates the file), and keeps your comments and any other keys as they were.

[`schemas/audit-fix.json`](https://audit-fix.tobythe.dev/schemas/audit-fix.json) is a JSON Schema for the file. The first line of a file the Worker creates is `# yaml-language-server: $schema=...` pointing at it, which editors that use the YAML language server (such as VS Code with the YAML extension) read to offer completion and descriptions. It is only a hint for editors: nothing checks the file against it, and a file you wrote yourself can add the same line.

### Commit messages and pull request titles

```yaml
conventionalCommits: false
```

With `conventionalCommits: true`, the commit and pull request title of each fix is written as a conventional commit, such as `fix(deps): audit fix bun.lock`. With `false`, or with no setting at all, it is plain: `Audit fix bun.lock`. The commits of the pull requests that change the pipeline and this file follow the same setting. Branch names do not: they are the same either way.

When the Worker writes this file for the first time, it reads the last 10 commits on the default branch and chooses the value. Merge commits, reverts that git wrote and commits by bots (audit-fix's own among them) are not counted. The setting is `true` only when at least half of the rest are conventional and there are at least 3 of them to go on, so with too little history it is `false`. After that the value is yours: the Worker never changes it, and the pipeline reads it on every run, so a change takes effect at once, with no pull request. Only a value of exactly `true` turns it on.

The Worker proposes changes to this file when lockfiles come and go (see below), and it never merges them. A person decides which lockfiles are fixed by merging, editing or closing those pull requests.

## Tokens: the broker

The pipeline needs to push a branch, and the repo should not hold a secret to do it. So the Worker has a token broker, `POST /token`. The pipeline asks GitHub for an OIDC token for the Worker's address, and the Worker exchanges it for an installation token that is scoped to the one repo it came from, with `contents: write` and nothing else, and short-lived. The `workflows` permission is never included in a token a pipeline can obtain.

The Worker gives a token only if all of these hold:

- the OIDC token's signature is valid (checked against GitHub's published keys), and its issuer, audience and expiry are right;
- the repo's owner is the one the Worker was set up for;
- the run was started by a schedule or by hand;
- the workflow is the pipeline file, as it exists on the repo's default branch. A workflow on a pull request or any other branch gets nothing.

Because the branch is pushed with an app token and not the workflow's own `GITHUB_TOKEN`, GitHub runs the repo's own CI on it.

## Pull requests and merging

When the pipeline pushes a `chore/audit-fix/` branch, GitHub tells the Worker, which opens a pull request if the push came from its own bot. A person creating a branch with that name does not get one opened for them. Which lockfile a branch is for is worked out from the files it changes, not from its name, so a branch from an older version of the pipeline, such as `chore/audit-fix/bun`, is handled the same way.

The Worker merges a pull request only if all of these hold:

- it is open, not a draft, from a `chore/audit-fix/` branch, opened by the app's bot, and into the default branch;
- every changed file is one the manager is allowed to change, all of them one package manager's, and in one directory, and none is under `.github/workflows/`;
- at least one check ran, and every check run is successful, neutral or skipped, and the combined status is successful;
- the commit the check ran on is the pull request's current head.

So **a repo needs a workflow that runs on pushes to other branches**. The Worker never merges a pull request that nothing has checked.

It merges with the first method the repo allows, from squash, then rebase, then merge commit, so there is nothing to configure. The merge names the head commit, so a branch that moved fails to merge instead of merging unreviewed code. If GitHub refuses (a required review, a protected branch), the Worker logs why and leaves the pull request for a person. Closing a pull request yourself is always fine: the next run opens a fresh one.

## Keeping every repo's pipeline and config up to date

The Worker also generates the pipeline file itself, and keeps `.audit-fix.yml` listing the right lockfiles. It compares what a repo has with what it should have, and proposes a pull request with whatever differs:

- When a repo has a supported lockfile and no pipeline, the pull request adds the pipeline, and the config if that is missing or does not list the lockfiles.
- When a lockfile is added or removed, the pull request edits the `lockfiles` list in the config, and nothing else. A lockfile that is listed and still exists is kept wherever it is, and one that has gone is taken out.
- When the pipeline no longer matches what would be generated, the pull request restores it. The same pull request carries a config change if there is one.
- When the last supported lockfile goes, the pull request removes the pipeline.

Lockfiles are found by looking at every file in the repo, at any depth, except in places that are not the repo's own to fix: a directory called `node_modules`, `vendor`, `fixtures`, `__fixtures__` or `testdata`, and any directory that starts with `.`. A lockfile also needs its `package.json` beside it. A lockfile you list yourself is kept even in one of those places. A repo with more than 100 lockfiles, or so many files that GitHub cannot list them all, is left alone rather than proposed a partial list, and so is one whose `.audit-fix.yml` cannot be read.

**It never merges these.** Closing one declines it, and the same version is never proposed again. That is remembered without a database: the branch name, `chore/audit-fix-sync/<hash>`, is a hash of the pipeline and the lockfiles it proposes, so a closed pull request for that branch is the record. A repo that deletes the pipeline, or declines the proposal, stays off. To decline one lockfile for good without closing anything, list it under `ignore` in `.audit-fix.yml`. If a newer proposal replaces an older one that is still open, the older one is closed with a comment and retitled `[Superseded]`, so it is never mistaken for a decline.

What counts as a change to the pipeline is what it does. Reformatting the file, adding or removing comments, reordering keys, and a dependency bot bumping the commits that actions are pinned to are all ignored. A command, a permission, the schedule, a job, or the Worker's address are not. When a proposal is raised, its content is the generator's structure and pins together, as one tested pair, even if that visibly downgrades a pin a bot had bumped. For the config, what counts is the set of lockfiles listed, and not how the file is laid out.

It looks at a repo when:

- a push to the default branch adds or removes a lockfile at any depth, or touches the config or the pipeline file (a lockfile that is only modified does not count, because every merged audit-fix pull request does that);
- the app is installed on an account, or given more repos;
- once a day, for every repo of every installation. This is how a new version of the Worker reaches repos that no event has touched, and how repos that were already installed get onboarded.

Archived repos and forks are skipped.

## How the work is shared out

A Worker on Cloudflare's free plan may make 50 requests per invocation, and looking at a repo takes four or five, whatever number of lockfiles it has, or around fifteen when it opens a pull request. So nothing looks at more than one repo at a time. The daily sweep queues one job per installation, that job queues one per repo, and each repo's job runs in an invocation of its own. A failed job is retried up to three times, a minute apart.

The queue is `audit-fix-sync`, and a sweep of a few dozen repos uses a few hundred of the free plan's 10,000 daily queue operations. The daily time is the `triggers.crons` entry in [wrangler.jsonc](../apps/worker/wrangler.jsonc).

## The GitHub App

The app's permissions and events are in [app-manifest.json](../apps/github-app/app-manifest.json), which the setup script uses to create it. Permissions are set all at once because changing them later makes every installation approve the change again.

| Permission                | Why                                                                                     |
| ------------------------- | --------------------------------------------------------------------------------------- |
| Contents: read and write  | To open and merge pull requests, and to write the pipeline file                         |
| Pull requests: read/write | To open and merge pull requests                                                         |
| Workflows: read and write | To propose changes to `.github/workflows/audit-fix.yml`. Never part of a pipeline token |
| Checks, Commit statuses   | To see whether a pull request is green                                                  |
| Metadata                  | Required by GitHub                                                                      |

It subscribes to Push (to open pull requests and notice lockfile changes) and to Check suite, Check run and Status (to merge). The installation events are sent to every GitHub App whether or not it subscribes. Any other event is acknowledged and ignored.

## The Worker's settings

The setup script stores these in Cloudflare as secrets, so they survive every deploy and are never in any repository.

| Name              | What it is                                                                                               |
| ----------------- | -------------------------------------------------------------------------------------------------------- |
| `APP_ID`          | The GitHub App's ID                                                                                      |
| `APP_PRIVATE_KEY` | The app's private key, as GitHub gives it (PKCS#1) or converted (PKCS#8)                                 |
| `WEBHOOK_SECRET`  | The secret GitHub signs webhooks with. Every webhook is verified against it before anything is parsed    |
| `ALLOWED_OWNERS`  | The account that owns the app. A run from any other owner is refused, even if the app is installed there |
| `PUBLIC_URL`      | The Worker's own address. It is the audience of the OIDC tokens, and the address written into pipelines  |

Nothing in a generated pipeline refers to the [audit-fix repository](https://github.com/tobysmith568/audit-fix) or its author: a pipeline refers only to itself, your Worker's address, and a few well-known actions pinned by commit. Your private key is the most sensitive thing in the system. It lives only in Cloudflare, tokens are never logged, and no token handed to a pipeline can do more than push a branch to its own repo.
