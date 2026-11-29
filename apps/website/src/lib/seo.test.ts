import { describe, expect, it } from "bun:test";
import { siteTitle } from "../consts";
import { decorateTitle, servedPathname } from "./seo";

describe("seo", () => {
  describe("decorateTitle", () => {
    it("puts the site's name after a page's own title", () => {
      const title = decorateTitle("Quickstart");
      expect(title).toBe("Quickstart - audit-fix");
    });

    it("gives the home page the site's title", () => {
      const title = decorateTitle(undefined);
      expect(title).toBe(siteTitle);
    });
  });

  describe("servedPathname", () => {
    it.each([
      ["/index.html", "/"],
      ["/docs/quickstart.html", "/docs/quickstart"],
      ["/docs/index.html", "/docs"],
      ["/docs/quickstart", "/docs/quickstart"]
    ])("turns %p into %p", (built, served) => {
      const pathname = servedPathname(built);
      expect(pathname).toBe(served);
    });
  });
});
