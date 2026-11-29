/** The questions on the home page. The page and its structured data are both made from this, so they cannot differ. */
export const faq = [
  {
    question: "How do I run npm audit fix automatically?",
    answer:
      "audit-fix generates a GitHub Actions workflow for each repo. It runs npm audit fix (or bun audit fix) on weekday mornings and pushes a branch when that changes your lockfile. audit-fix then opens a pull request for the branch and merges it once your checks pass."
  },
  {
    question: "Is it safe to merge these pull requests automatically?",
    answer:
      "It merges only when at least one check ran and every check has passed, on the pull request's current commit. It never merges a pull request that touches .github/workflows/ or any file outside the package manager's own, such as package.json and the lockfile. If a protected branch or a required review stops the merge, it leaves the pull request for you."
  },
  {
    question: "Which package managers does it support?",
    answer:
      "bun (bun.lock) and npm (package-lock.json), with the lockfile at the root of the repo. Other lockfiles are ignored."
  },
  {
    question: "What does it cost to run?",
    answer:
      "Cloudflare's free plan is enough for the Worker. The fixes themselves run on your repos' own GitHub Actions minutes."
  },
  {
    question: "How is it different from Dependabot or Renovate?",
    answer:
      "Those tools propose updates to individual dependencies, often as a pull request each. audit-fix does one narrower job: it runs the audit fix your package manager already has, so everything fixable lands in a single pull request, and merges it when your checks pass. It does not replace them."
  },
  {
    question: "Does anyone else host any of it?",
    answer:
      "No. You create your own GitHub App and deploy your own Worker, so the app's private key is stored only in your Cloudflare account, and nothing in your repos depends on a service that anyone else runs."
  }
];
