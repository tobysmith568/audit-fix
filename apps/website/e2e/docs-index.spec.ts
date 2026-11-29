import { expect, test } from "@playwright/test";
import { docPages } from "../src/consts";
import { expectToBeAccessible } from "./accessibility";

test.describe("the docs index", () => {
  test.beforeEach(async ({ page }) => {
    await page.goto("/docs");
  });

  test("links to every doc", async ({ page }) => {
    const main = page.getByRole("main");

    for (const [slug, doc] of Object.entries(docPages)) {
      // The list of docs on the page is headings with links in them. The menu beside it has the same links.
      const heading = main.getByRole("heading", { level: 2, name: doc.title });
      const link = heading.getByRole("link");
      await expect(link).toHaveAttribute("href", `/docs/${slug}`);
    }
  });

  test("is accessible", async ({ page }) => {
    await expectToBeAccessible(page);
  });
});
