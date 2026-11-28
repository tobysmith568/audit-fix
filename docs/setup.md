# Setting up your own audit-fix

audit-fix is meant to be run by whoever uses it: you create your own GitHub App, deploy your own copy of the Worker to your own Cloudflare account, and nothing the pipelines in your repos need is hosted by anyone else. Nothing in a generated pipeline refers to this repository or its author: a pipeline refers only to itself, your Worker's address and a few well-known actions pinned by commit.

This guide takes you from a fork to a working deployment, and then shows how to check each part against a throwaway repo.

## What you need

- A Cloudflare account (the free plan is enough) and Bun.
- A GitHub account or organisation that will own the app and the repos it serves.
- A fork or clone of this repository. You will commit your own settings to it, so your fork is the record of how your Worker is configured.

## 1. Deploy the Worker

The order matters. The GitHub App's webhook points at your Worker, whose address you only learn by deploying it. So the Worker goes first, and it answers 500 (and logs why) until the steps below finish.

Log in to Cloudflare once. This opens a browser, so it has to happen before any command that reads from stdin, because wrangler treats those as non-interactive and then asks for an API token instead:

```sh
bun install
bunx wrangler login
```

The Worker hands work to a queue (see "How the work is shared out" below), and a deploy fails if the queue named in [wrangler.jsonc](../wrangler.jsonc) does not exist, so create it first. Queues are included in Cloudflare's free plan.

```sh
bunx wrangler queues create audit-fix-sync
```

The `vars` in [wrangler.jsonc](../wrangler.jsonc) are filled in with the original author's values. Replace `ALLOWED_OWNERS` with the logins of the accounts and organisations whose repos may use your Worker (a run from any other owner is refused, even if the app is installed there), and commit the change. The other two wait for later steps. None of the three is a secret, which is why they are committed. Your private key and webhook secret are the only sensitive values, and they are set separately in step 3, never committed.

| Name             | Value                                                                                                                                                                |
| ---------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `ALLOWED_OWNERS` | Comma-separated logins of the accounts and organisations whose repos may use this Worker. A run from any other owner is refused, even if the app is installed there. |
| `PUBLIC_URL`     | Your Worker's URL. Set in this step, once you know it.                                                                                                               |
| `APP_ID`         | The App ID. Set in step 3, once the app exists.                                                                                                                      |

Deploy:

```sh
bunx wrangler deploy
```

Wrangler prints the Worker's URL, for example `https://audit-fix.your-subdomain.workers.dev`. Put it in `PUBLIC_URL` (no trailing slash) and commit. `PUBLIC_URL` matters twice: it is the audience the pipeline asks GitHub to put in its OIDC token, so a token minted for some other service is useless here, and it is the address written into every generated pipeline. It is deployed with the rest of the configuration in step 3.

## 2. Create the GitHub App

```sh
bun run create-app --url https://audit-fix.your-subdomain.workers.dev --name your-audit-fix
```

Add `--org your-organisation` to create the app under an organisation instead of your own account. The name must be unique across GitHub, and it becomes the app's slug: the bot shows up as `<slug>[bot]`.

The script starts a small server on your own machine and prints its address. Open it in a browser: it sends the app's manifest ([app-manifest.json](../app-manifest.json)) to GitHub, GitHub asks you to confirm the app's name, and then sends the browser back to the local server with a one-time code. The script exchanges the code for the app's ID, private key and webhook secret, and writes the key and the secret to `<slug>.private-key.pem` and `<slug>.webhook-secret` in the current directory (readable by you only, and ignored by git). Nothing is sent anywhere but GitHub.

The manifest sets everything the Worker needs, so nothing has to be ticked by hand. This matters because changing an app's permissions later makes every installation approve the change again.

- **Repository permissions**: Contents (read and write), Pull requests (read and write), Workflows (read and write), Checks (read-only), Commit statuses (read-only) and Metadata (read-only).
- **Events**: Push, Check suite, Check run and Status. The Worker uses Push to open a pull request for a branch the pipeline pushed (and to notice when a lockfile is added or removed), and the other three to merge it once everything is green. Any other event is acknowledged and ignored. The Installation and Installation repositories events are sent to every GitHub App whether or not it subscribes, and the Worker uses them to look at repos as soon as the app is installed on them.
- **Webhook**: active, at your Worker's address followed by `/webhook`.
- **Where it can be installed**: only on the account that owns it.

The permissions the token broker hands to a pipeline are narrower than the app's own: a pipeline only ever receives a token for its own repo with `contents: write`. The `workflows` permission is never included in a token a pipeline can obtain.

If you would rather create the app by hand, in your account's settings under Developer settings, then GitHub Apps, give it the permissions and events above, an active webhook at `<your Worker's address>/webhook` with a secret of your choosing (at least 16 characters), then generate a private key (GitHub downloads a `.pem` file in PKCS#1 format, "BEGIN RSA PRIVATE KEY", which the Worker accepts as it is, so there is no `openssl` conversion step). The manifest is the source of truth, and a test pins it.

## 3. Finish the configuration

1. Put the App ID the script printed in `APP_ID` in [wrangler.jsonc](../wrangler.jsonc) and commit.
2. Store the secrets in Cloudflare, then delete the two files:

   ```sh
   bunx wrangler secret put APP_PRIVATE_KEY < your-audit-fix.private-key.pem
   bunx wrangler secret put WEBHOOK_SECRET < your-audit-fix.webhook-secret
   ```

3. Deploy again, so that `PUBLIC_URL` and `APP_ID` take effect:

   ```sh
   bunx wrangler deploy
   ```

4. Install the app on your account (the script printed the link: the app's page on GitHub, then Install), on all repositories or only the ones you choose.

Check that the Worker is up and configured:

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

## 6. Tearing it down

To remove a deployment, or to start again from nothing, remove things in this order. The Worker cannot be deleted while it is the queue's consumer, and the queue cannot be deleted while the Worker is bound to it, so the consumer link has to be cut first.

```sh
bunx wrangler queues consumer remove audit-fix-sync audit-fix
bunx wrangler delete audit-fix
bunx wrangler queues delete audit-fix-sync
bunx wrangler queues list
```

1. Removing the consumer lets the Worker be deleted.
2. Deleting the Worker also removes its secrets, its daily cron trigger and its binding to the queue.
3. Deleting the queue discards any jobs still in it. The last command should no longer list it.

If the queue still reports a binding, wait a few seconds and run the delete again, because Cloudflare can be slow to release it. If you changed the names in [wrangler.jsonc](../wrangler.jsonc), use yours.

On GitHub, delete the app under your account's Developer settings, then GitHub Apps, then the app's Advanced section. That also removes its installations. Pull requests the app opened stay in your repos, and so does any `.github/workflows/audit-fix.yml` you merged. That file keeps running on its schedule, but its token requests now fail, so delete it from each repo you no longer want it in.

To start again, begin at step 1. A repo with no pipeline file that already had a pipeline pull request, closed without being merged, is treated as having opted out, so to see a repo onboarded from scratch you need one with no such history.
