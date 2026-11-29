import { defineConfig, devices } from "@playwright/test";

// These tests drive the built site, served by `astro preview`. They need the site built first, which turbo does.
const port = 4173;

export default defineConfig({
  testDir: "e2e",
  fullyParallel: true,
  forbidOnly: Boolean(process.env["CI"]),
  retries: process.env["CI"] ? 1 : 0,
  reporter: process.env["CI"] ? "github" : "list",

  use: {
    baseURL: `http://localhost:${port}`,
    trace: "retain-on-failure"
  },

  projects: [{ name: "chromium", use: { ...devices["Desktop Chrome"] } }],

  webServer: {
    command: `bunx astro preview --port ${port}`,
    url: `http://localhost:${port}`,
    reuseExistingServer: !process.env["CI"]
  }
});
