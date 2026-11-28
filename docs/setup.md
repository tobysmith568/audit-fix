# Setting up your own audit-fix

audit-fix is meant to be run by whoever uses it: you create your own GitHub App, deploy your own copy of the Worker to your own Cloudflare account, and nothing the pipelines in your repos need is hosted by anyone else. This guide covers the Worker and its token broker, which is everything a pipeline needs to push a branch.

## What you need

- A Cloudflare account (the free plan is enough) and Bun.
- A GitHub account or organisation that will own the app and the repos it serves.

## 1. Create the GitHub App

In your account or organisation settings, go to Developer settings, then GitHub Apps, then New GitHub App.

- **Name and homepage URL**: anything. The name becomes the app's slug, and the bot shows up as `<slug>[bot]`.
- **Webhook**: the Worker's webhook route arrives in a later phase. For now you can untick Active, or leave a placeholder URL and set the real one later.
- **Repository permissions**: set all of these now, because changing an app's permissions later makes every installation approve the change again.
  - Contents: Read and write
  - Pull requests: Read and write
  - Workflows: Read and write
  - Checks: Read-only
  - Commit statuses: Read-only
  - Metadata: Read-only (always on)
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

A response of `{"ok":true}` means the configuration parsed. If the Worker is misconfigured it answers 500, and its logs (`bunx wrangler tail`) name each missing or invalid setting without printing any value.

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
