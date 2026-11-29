import { expect, test } from "@playwright/test";
import { expectToBeAccessible } from "./accessibility";

test.describe("a page that does not exist", () => {
  test("is a 404 that says so, keeps out of search results, and leads back", async ({ page }) => {
    const response = await page.goto("/no-such-page");

    const heading = page.getByRole("heading", { level: 1 });
    const robots = page.locator('meta[name="robots"]');
    const home = page.getByRole("main").getByRole("link", { name: "home page" });
    expect(response?.status()).toBe(404);
    await expect(heading).toHaveText("There is no page at this address");
    await expect(robots).toHaveAttribute("content", "noindex");
    await expect(home).toHaveAttribute("href", "/");
  });

  test("is accessible", async ({ page }) => {
    await page.goto("/no-such-page");

    await expectToBeAccessible(page);
  });
});
