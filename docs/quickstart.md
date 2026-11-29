# Quickstart

This sets up your own audit-fix: a GitHub App and a Cloudflare Worker that you own, so nothing goes through a service that anyone else runs. The pipelines it puts in your repos depend on nothing hosted by anyone else either. To understand what is being set up, read [how it works](how-it-works.md).

## Before you start

- **bun** and **Node 22.12 or newer**. If you use [mise](https://mise.jdx.dev), `mise install` sets up both.
- A **Cloudflare account**. The free plan is enough.
- A **GitHub account or organisation** that will own the app and the repos it serves.
- A clone of the [audit-fix repository](https://github.com/tobysmith568/audit-fix).

## Run it

From the root of your clone:

```sh
bun setup
```

To create the app under an organisation instead of your own account, add `--org your-organisation`.

It takes a few minutes, and you do three things in a browser:

1. **Log in to Cloudflare**, if you are not already.
2. **Confirm the app on GitHub.** A page opens with the app's name and a green button.
3. **Install the app**, on all of your repositories or only the ones you choose.

## What it does

The script is [apps/setup/src/setup.ts](../apps/setup/src/setup.ts), and each step is a command you could run yourself. Creating the GitHub App needs a browser, so that part is in [apps/github-app](../apps/github-app). In order, it:

1. Installs the dependencies with `bun install --frozen-lockfile`.
2. Checks you are logged in to Cloudflare, and runs `wrangler login` if you are not.
3. Creates the queue `audit-fix-sync`, if it does not exist.
4. Deploys the Worker, `audit-fix`, and reads its address.
5. Creates the GitHub App from [app-manifest.json](../apps/github-app/app-manifest.json). GitHub's manifest flow sends the app's ID, private key and webhook secret back to a small server that the script runs on your own machine, only until it has them.
6. Stores those, together with the owner and the Worker's address, as the Worker's secrets. They go straight from GitHub to Cloudflare, so the private key is never written to disk.
7. Opens the app's install page.

If you would rather give the Worker its settings yourself, `bun run github-app --worker-url https://audit-fix.your-name.workers.dev` creates just the GitHub App. It ends on a page that shows the settings and the command that stores them, and GitHub shows the private key only once, so that page cannot be opened again.

It talks only to Cloudflare, GitHub, and your own Worker.

App names are unique across GitHub. If "Audit Fix" is taken, GitHub asks you to pick another name on the confirmation page.

## After it finishes

Within a minute of installing the app, each repo it can see that has a `bun.lock` or `package-lock.json` gets a pull request, "Add the audit-fix pipeline". It adds the pipeline, and `.audit-fix.yml` with the lockfiles it found, wherever in the repo they are. **Merge it** to switch audit-fix on for that repo. It is never merged for you, and closing it declines it for good. If there is a lockfile you do not want fixed, list it under `ignore:` in `.audit-fix.yml` (see [choosing the lockfiles](how-it-works.md#choosing-the-lockfiles)).

Once it is merged, the pipeline runs on weekday mornings. To see it work straight away, run it by hand: Actions, Audit fix, Run workflow. When it fixes something, the app opens a pull request, and merges it when the repo's checks pass. The repo needs a workflow that runs on pushes, because the app never merges a pull request that nothing has checked.

## If something goes wrong

If the script stops with an error, run it again. It creates the queue only if it is missing, redeploys the Worker, and creates the app only if the Worker has not been given its settings.

The exception is an error while storing the settings, after the app was created. GitHub does not show the app's private key a second time, so delete the app (your account's settings, then Developer settings, then GitHub Apps, then the app's Advanced section) and run the script again.

- **wrangler does not start.** It needs Node 22.12 or newer: install it, or run `mise install`.
- **The Worker answers 500.** It has not been given its settings. Its logs say which one is missing: `bunx wrangler tail`.
- **No pull request appears.** In the app's settings on GitHub, open Advanced and look under Recent deliveries. A red delivery shows GitHub's view of the response, and `bunx wrangler tail` shows why the Worker refused it.
- **A pull request is opened but never merged.** `bunx wrangler tail` shows `not merged` and the reason: for example a check that is still running, or branch protection.

## Updating

Pull the latest code and run the script again. The Worker already has its settings, so it only redeploys. The daily sweep then proposes any change to the generated pipelines, as pull requests you merge or close.

## Removing it

Remove things in this order. The Worker cannot be deleted while it is the queue's consumer, and the queue cannot be deleted while the Worker is bound to it, so the consumer link has to be cut first.

```sh
bunx wrangler queues consumer remove audit-fix-sync audit-fix
bunx wrangler delete audit-fix
bunx wrangler queues delete audit-fix-sync
bunx wrangler queues list
```

Deleting the Worker also removes its secrets and its daily cron trigger, and deleting the queue discards any jobs still in it. The last command should not list the queue. If it still reports a binding, wait a few seconds and run the delete again, because Cloudflare can be slow to release it.

On GitHub, delete the app in the same place as above. That also removes its installations. Pull requests the app opened stay in your repos, and so does any `.github/workflows/audit-fix.yml` you merged. That file keeps running on its schedule, but its token requests now fail, so delete it from each repo you no longer want it in.
