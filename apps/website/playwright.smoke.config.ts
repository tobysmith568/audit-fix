import { defineConfig, devices } from "@playwright/test";

// These tests check a deployment, not the site's behaviour: that the build that was deployed is the one being served.
// They run against SITE_URL, and expect the build that was deployed to have been given BUILD_NUMBER.
const siteUrl = process.env["SITE_URL"];
if (!siteUrl) {
  throw new Error("Set SITE_URL to the address of the deployed site.");
}

export default defineConfig({
  testDir: "smoke",

  // A new deployment can take a while to reach everywhere, and the tests wait for it (see SMOKE_WAIT_SECONDS).
  timeout: 5 * 60_000,
  fullyParallel: true,
  forbidOnly: Boolean(process.env["CI"]),
  reporter: process.env["CI"] ? "github" : "list",

  use: { baseURL: siteUrl },

  projects: [{ name: "chromium", use: { ...devices["Desktop Chrome"] } }]
});
