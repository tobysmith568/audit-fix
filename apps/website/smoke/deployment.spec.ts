import { expect, test } from "@playwright/test";

/*
 * Checks that a deployment worked, and not how the site behaves: the build that was deployed is the one being served.
 * Every page carries its build's number in a meta tag, so a page that still has an older number means the deployment
 * has not reached it. A new deployment can take a short while to reach everywhere, so each check waits for it.
 */

const buildNumber = process.env["BUILD_NUMBER"] ?? "";
const waitSeconds = Number(process.env["SMOKE_WAIT_SECONDS"] ?? 120);
const propagation = { timeout: waitSeconds * 1000, intervals: [2_000, 5_000, 10_000] };

const pages = [
  { path: "/", status: 200 },
  { path: "/docs", status: 200 },
  { path: "/docs/quickstart", status: 200 },
  { path: "/docs/how-it-works", status: 200 },
  { path: "/no-such-page", status: 404 }
];

test.describe("the deployed site", () => {
  test.beforeAll(() => {
    if (buildNumber === "") {
      throw new Error("Set BUILD_NUMBER to the number of the build that was deployed.");
    }
  });

  for (const { path, status } of pages) {
    test(`serves this build at ${path}`, async ({ page }) => {
      const served = async () => {
        const response = await page.goto(path);
        const build = await page.evaluate(() => {
          const meta = document.querySelector('meta[name="build-number"]');
          return meta?.getAttribute("content") ?? null;
        });
        return { status: response?.status(), build };
      };

      await expect.poll(served, propagation).toEqual({ status, build: buildNumber });
    });
  }

  test("applies its stylesheet and loads its fonts", async ({ page }) => {
    await page.goto("/");

    const hasFont = await page.evaluate(async () => {
      await document.fonts.ready;
      return document.fonts.check('16px "Schibsted Grotesk Variable"');
    });
    const background = await page.evaluate(() => getComputedStyle(document.body).backgroundColor);
    expect(hasFont).toBe(true);
    expect(background).not.toBe("rgba(0, 0, 0, 0)");
  });

  test("serves robots.txt and a sitemap", async ({ request }) => {
    const robots = await request.get("/robots.txt");
    const sitemap = await request.get("/sitemap-index.xml");

    const robotsText = await robots.text();
    const robotsOk = robots.ok();
    const sitemapOk = sitemap.ok();
    expect(robotsOk).toBe(true);
    expect(robotsText).toContain("Sitemap:");
    expect(sitemapOk).toBe(true);
  });

  test("serves the image link previews use", async ({ request }) => {
    const image = await request.get("/og.png");

    const headers = image.headers();
    const type = headers["content-type"];
    const imageOk = image.ok();
    expect(imageOk).toBe(true);
    expect(type).toBe("image/png");
  });
});
