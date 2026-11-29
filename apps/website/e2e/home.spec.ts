import { expect, test } from "@playwright/test";
import { faq } from "../src/faq";
import { expectToBeAccessible } from "./accessibility";

test.describe("the home page", () => {
  test.beforeEach(async ({ page }) => {
    await page.goto("/");
  });

  test("says what audit-fix is, and shows the pull request it opens", async ({ page }) => {
    const heading = page.getByRole("heading", { level: 1 });
    const example = page.getByRole("figure");

    await expect(heading).toHaveText("Vulnerable dependencies, fixed by pull request.");
    await expect(example).toContainText("fix(deps): bun audit fix");
    await expect(example).toContainText("chore/audit-fix/bun");
  });

  test("sends people on to the quickstart", async ({ page }) => {
    const setUp = page.getByRole("link", { name: "Set it up" });

    await setUp.click();

    const heading = page.getByRole("heading", { level: 1 });
    await expect(page).toHaveURL(/\/docs\/quickstart$/);
    await expect(heading).toHaveText("Quickstart");
  });

  test("answers each of its questions", async ({ page }) => {
    const questions = page.getByRole("region", { name: "Questions" });
    const headings = questions.getByRole("heading", { level: 3 });

    await expect(headings).toHaveCount(faq.length);
  });

  test("is accessible", async ({ page }) => {
    await expectToBeAccessible(page);
  });
});
