import { expect, test } from "@playwright/test";
import { repoUrl } from "../src/consts";
import { expectToBeAccessible } from "./accessibility";

test.describe("the quickstart", () => {
  test.beforeEach(async ({ page }) => {
    await page.goto("/docs/quickstart");
  });

  test("shows the command to run", async ({ page }) => {
    const command = page.locator("pre", { hasText: "bun setup" });

    await expect(command).toBeVisible();
  });

  test("links the clone it asks for to the repository", async ({ page }) => {
    const link = page.getByRole("link", { name: "audit-fix repository" });

    await expect(link).toHaveAttribute("href", repoUrl);
  });

  test("marks itself in the list of docs", async ({ page }) => {
    const pages = page.getByRole("navigation", { name: "Docs" });
    const here = pages.getByRole("link", { name: "Quickstart" });
    const other = pages.getByRole("link", { name: "How audit-fix works" });

    await expect(here).toHaveAttribute("aria-current", "page");
    await expect(other).not.toHaveAttribute("aria-current");
  });

  test("jumps to a section from the list beside the page, and marks it", async ({ page }) => {
    const sections = page.getByRole("navigation", { name: "On this page" });
    const link = sections.getByRole("link", { name: "Run it" });

    await link.click();

    await expect(page).toHaveURL(/#run-it$/);
    await expect(link).toHaveAttribute("aria-current", "location");
  });

  test("is accessible", async ({ page }) => {
    await expectToBeAccessible(page);
  });
});
