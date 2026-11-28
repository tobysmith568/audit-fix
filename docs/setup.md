# Setting up your own audit-fix

audit-fix is meant to be run by whoever uses it: you create your own GitHub App, deploy your own copy of the Worker to your own Cloudflare account, and nothing the pipelines in your repos need is hosted by anyone else. This guide covers the Worker and its token broker, which is everything a pipeline needs to push a branch.

## What you need

- A Cloudflare account (the free plan is enough) and Bun.
- A GitHub account or organisation that will own the app and the repos it serves.

## 1. Create the GitHub App

In your account or organisation settings, go to Developer settings, then GitHub Apps, then New GitHub App.

- **Name and homepage URL**: anything. The name becomes the app's slug, and the bot shows up as `<slug>[bot]`.
- **Webhook**: tick Active. The URL is your Worker's address followed by `/webhook`, for example `https://audit-fix.your-subdomain.workers.dev/webhook`. You will not know the address until the first deploy (step 3), so put a placeholder and come back and edit it. The secret is the `WEBHOOK_SECRET` you set in step 2, so you may want to generate it now. Leave SSL verification enabled.
- **Repository permissions**: set all of these now, because changing an app's permissions later makes every installation approve the change again.
  - Contents: Read and write
  - Pull requests: Read and write
  - Workflows: Read and write
  - Checks: Read-only
  - Commit statuses: Read-only
  - Metadata: Read-only (always on)
- **Subscribe to events**: Push, Check suite, Check run and Status. They only appear once the permissions above are set. The Worker uses Push to open a pull request for a branch the pipeline pushed (and to notice when a lockfile is added or removed), and the other three to merge it once everything is green. Any other event is acknowledged and ignored. The Installation and Installation repositories events are sent to every GitHub App whether or not it subscribes, and the Worker uses them to look at repos as soon as the app is installed on them.
- **Where can this app be installed**: Only on this account.

After creating it:

1. Note the **App ID** at the top of its settings page.
2. Under Private keys, **Generate a private key**. GitHub downloads a `.pem` file in PKCS#1 format ("BEGIN RSA PRIVATE KEY"). The Worker accepts that as it is, so there is no `openssl` conversion step.
3. **Install** the app on your account, on all repositories or only the ones you choose.

The permissions the token broker hands to a pipeline are narrower than the app's own: a pipeline only ever receives a token for its own repo with `contents: write`. The `workflows` permission is never included in a token a pipeline can obtain.

## 2. Configure the Worker

Do this in your own fork. The `vars` in [wrangler.jsonc](../wrangler.jsonc) are filled in with the original author's values, so replace all three with yours and commit the change to your fork. None of them is a secret, and deploying from a commit means your repo is the record of how your Worker is configured. Your private key and webhook secret are the only sensitive values, and they are set separately below, never committed.

| Name             | Value                                                                                                                                                                |
| ---------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `APP_ID`         | The App ID from step 1                                                                                                                                               |
| `ALLOWED_OWNERS` | Comma-separated logins of the accounts and organisations whose repos may use this Worker. A run from any other owner is refused, even if the app is installed there. |
| `PUBLIC_URL`     | Your Worker's URL. You will not know it until the first deploy, so leave it for now.                                                                                 |

Log in to Cloudflare once. This opens a browser, so it has to happen before any command that reads from stdin, because wrangler treats those as non-interactive and then asks for an API token instead:

```sh
bunx wrangler login
```

Then set the secrets:

```sh
bunx wrangler secret put APP_PRIVATE_KEY < path/to/your-app.private-key.pem
bunx wrangler secret put WEBHOOK_SECRET
```

`WEBHOOK_SECRET` is any random string of at least 16 characters. Enter the same value in the app's webhook settings when you configure the webhook.

## 3. Deploy

The Worker hands work to a queue (see "How the work is shared out" below), and a deploy fails if the queue named in [wrangler.jsonc](../wrangler.jsonc) does not exist, so create it first. This is included in Cloudflare's free plan.

```sh
bunx wrangler queues create audit-fix-sync
```

Then:

```sh
bun install
bunx wrangler deploy
```

Wrangler prints the Worker's URL, for example `https://audit-fix.your-subdomain.workers.dev`. Put it in `PUBLIC_URL` (no trailing slash) and deploy again:

```sh
bunx wrangler deploy
```

`PUBLIC_URL` matters twice: it is the audience the pipeline asks GitHub to put in its OIDC token, so a token minted for some other service is useless here, and it is the address written into every generated pipeline.

Check that it is up and configured:

```sh
curl https://audit-fix.your-subdomain.workers.dev/healthz
```

A response of `{"ok":true}` means the configuration parsed. Opening the address without a path shows a short welcome message. If the Worker is misconfigured it answers 500, and its logs (`bunx wrangler tail`) name each missing or invalid setting without printing any value.

## 4. Try the broker for real

The tests exercise everything against fakes, but only a real run shows what GitHub puts in its OIDC tokens. Use a throwaway repo owned by an account in `ALLOWED_OWNERS`, with the app installed on it and a `bun.lock` that has a known-vulnerable dependency.

### Read the real claims

The broker checks `event_name` and `job_workflow_ref`. Confirm what GitHub actually sends for a scheduled, non-reusable workflow by adding this to the repo's default branch as `.github/workflows/dump-oidc-claims.yml`:

```yaml
name: Dump OIDC claims
on:
  workflow_dispatch:
  schedule:
    - cron: "*/15 * * * *"
permissions:
  id-token: write
jobs:
  dump:
    runs-on: ubuntu-latest
    steps:
      - run: |
          jwt=$(curl --silent --fail --get \
            --header "Authorization: Bearer ${ACTIONS_ID_TOKEN_REQUEST_TOKEN}" \
            --data-urlencode "audience=claims-dump" \
            "${ACTIONS_ID_TOKEN_REQUEST_URL}" | jq --raw-output .value)
          echo "::add-mask::${jwt}"
          cut -d. -f2 <<< "${jwt}" | tr '_-' '/+' | base64 -d 2>/dev/null | jq '{event_name, repository, repository_owner, ref, job_workflow_ref, workflow_ref}'
```

Run it once with Run workflow (expect `event_name` of `workflow_dispatch`) and wait for a scheduled run (expect `schedule`). In both, `job_workflow_ref` should read `<owner>/<repo>/.github/workflows/dump-oidc-claims.yml@refs/heads/<default branch>`. The broker expects the same shape for `audit-fix.yml`. If either differs, the check in `src/broker/check-claims.ts` needs to follow. Delete the workflow afterwards.

### Run the generated pipeline

Render the pipeline for your Worker and commit it to the default branch as `.github/workflows/audit-fix.yml`:

```sh
bun run render --managers bun --repo your-account/your-repo --url https://audit-fix.your-subdomain.workers.dev > audit-fix.yml
```

Run it with Run workflow. The fix job should find the vulnerability and the propose job should push `chore/audit-fix/bun`. A refused exchange shows its reason in the Get token step's output, and the Worker's logs hold the same reason alongside the repository and run ID.

### Open and merge the pull request

Once the propose job has pushed `chore/audit-fix/bun`, the Worker should open a pull request for it, and merge it when its checks pass. Both depend on the app's webhook, so first check that it is delivering: in the app's settings, open Advanced and look under Recent deliveries. Each delivery should show a green tick, and the app should have sent a `ping` when you saved the webhook settings. A red delivery shows GitHub's view of the response, and the Worker's logs (`bunx wrangler tail`) name the delivery ID and the reason it was refused or not understood.

The merge needs at least one check run on the pull request's head commit, and the Worker never merges a pull request nothing has checked. So the repo needs some workflow that runs on pushes. Add this as `.github/workflows/ci.yml` on the default branch:

```yaml
name: CI
on:
  push:
    branches-ignore:
      - main
permissions:
  contents: read
jobs:
  ok:
    runs-on: ubuntu-latest
    steps:
      - run: echo "Nothing to check in this repo"
```

Because the branch is pushed with the app's token (not the workflow's own), GitHub runs this on it. Run the audit-fix pipeline again. Within a minute or so:

1. The branch is pushed and a pull request appears, titled `fix(deps): bun audit fix`, opened by `<your-app>[bot]`.
2. CI runs on the branch and goes green.
3. The pull request is merged and its branch deleted.

If a pull request is opened but never merged, `bunx wrangler tail` shows an entry for each event with `not merged` and the reason, for example that a check had not finished yet, or that the repo's branch protection refused it. Closing the pull request yourself is always allowed: the next run of the pipeline opens a fresh one.

## 5. Keeping every repo's pipeline up to date

The Worker also generates the pipeline file itself. When a repo has a lockfile that audit-fix supports and no `.github/workflows/audit-fix.yml`, it opens a pull request that adds one. When the file no longer matches what it would generate, it opens a pull request that restores it. When the last supported lockfile goes, it opens a pull request that removes it. **It never merges these.** Closing one declines it, and the same version is never proposed again.

If a newer proposal replaces an older one that is still open (the repo's lockfiles changed again), the older one is closed with a comment and its title is marked `[Superseded]`, so it is never mistaken for one you declined.

What counts as a change is what the pipeline does. Reformatting the file, adding or removing comments, reordering keys, and a dependency bot bumping the versions that actions are pinned to are all ignored. A command, a permission, the schedule, a job, or which lockfiles it covers are not.

It looks at a repo when:

- a push to the default branch adds or removes a lockfile at the repo root, or touches the pipeline file (a lockfile that is only modified does not count, because every merged audit-fix pull request does that);
- the app is installed on an account, or given more repos;
- once a day, for every repo of every installation. This is how a new version of the Worker reaches repos that no event has touched, and how repos that were already installed get onboarded.

### How the work is shared out

A Worker on Cloudflare's free plan may make 50 requests per invocation, and looking at a repo takes four or five, or around fifteen when it opens a pull request. So nothing looks at more than one repo at a time. The daily sweep queues one job per installation, that job queues one job per repo, and each repo's job runs in an invocation of its own. A failed job is retried up to three times, a minute apart.

The queue is `audit-fix-sync` (change the name in `wrangler.jsonc` if you like, in both places), and the daily time is the `triggers.crons` entry. A sweep of a few dozen repos uses a few hundred of the free plan's 10,000 daily queue operations.

### Try it

With the throwaway repo from step 4:

1. **Edit the pipeline by hand.** Change a command in `.github/workflows/audit-fix.yml` on the default branch and push. A pull request restoring it appears within a minute or so.
2. **Reformat it, or bump an action's pin.** Nothing happens, and the Worker's logs say `the pipeline is up to date`.
3. **Add a `package-lock.json`.** A pull request updates the pipeline to cover both.
4. **Close one of those pull requests.** It stays closed, however often the repo is looked at.

`bunx wrangler tail` shows each decision with its reason (`sync skipped`, `sync pull request opened`).
