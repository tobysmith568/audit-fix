# @audit-fix/setup

The script behind `bun setup`, which sets up audit-fix in your own Cloudflare and GitHub accounts. It is a short, linear list of the commands you could run yourself: install the dependencies, log in to Cloudflare, create the queue, deploy the Worker, create the GitHub App, store its settings as secrets, and open the page to install it. Running it again is safe, and only redeploys if the Worker is already set up.

Creating the GitHub App needs a browser, so that step is [apps/github-app](../github-app). Wrangler runs from [apps/worker](../worker), where `wrangler.jsonc` is, and in this terminal and not through Bun's `$` shell, which would pipe its output and stop it asking questions.

See the [quickstart](../../docs/quickstart.md) for what to expect.
