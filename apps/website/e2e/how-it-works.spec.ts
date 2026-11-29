import { expect, test } from "@playwright/test";
import { expectToBeAccessible } from "./accessibility";

test.describe("how it works", () => {
  test.beforeEach(async ({ page }) => {
    await page.goto("/docs/how-it-works");
  });

  test("marks itself in the list of docs", async ({ page }) => {
    const pages = page.getByRole("navigation", { name: "Docs" });
    const here = pages.getByRole("link", { name: "How audit-fix works" });

    await expect(here).toHaveAttribute("aria-current", "page");
  });

  test("marks the section being read, and moves the mark as the reader moves", async ({ page }) => {
    const sections = page.getByRole("navigation", { name: "On this page" });
    const broker = sections.getByRole("link", { name: "Tokens: the broker" });
    const settings = sections.getByRole("link", { name: "The Worker’s settings" });

    await broker.click();
    await expect(broker).toHaveAttribute("aria-current", "location");

    await settings.click();
    await expect(settings).toHaveAttribute("aria-current", "location");
    await expect(broker).not.toHaveAttribute("aria-current");
  });

  test("turns the links written for GitHub into links that work here", async ({ page }) => {
    const main = page.getByRole("main");
    const quickstart = main.getByRole("link", { name: "quickstart", exact: true }).first();
    const manifest = main.getByRole("link", { name: "app-manifest.json" });

    await expect(quickstart).toHaveAttribute("href", "/docs/quickstart");
    await expect(manifest).toHaveAttribute(
      "href",
      /^https:\/\/github\.com\/.+\/blob\/main\/apps\/github-app\/app-manifest\.json$/
    );
  });

  test("is accessible", async ({ page }) => {
    await expectToBeAccessible(page);
  });
});
