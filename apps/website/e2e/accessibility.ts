import AxeBuilder from "@axe-core/playwright";
import { expect, type Page } from "@playwright/test";

/**
 * Checks the page against WCAG 2.2 A and AA with axe, in both colour schemes: the dark palette is a separate set of
 * colours, so contrast has to hold in each.
 */
export const expectToBeAccessible = async (page: Page) => {
  for (const colorScheme of ["light", "dark"] as const) {
    await page.emulateMedia({ colorScheme });

    const axe = new AxeBuilder({ page }).withTags([
      "wcag2a",
      "wcag2aa",
      "wcag21a",
      "wcag21aa",
      "wcag22aa"
    ]);
    const results = await axe.analyze();

    const violations = results.violations.map(
      violation => `${colorScheme}: ${violation.id}: ${violation.help}`
    );
    expect(violations).toEqual([]);
  }
};
