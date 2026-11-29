import { describe, expect, it } from "bun:test";
import { faviconSvg } from "./favicon";
import { homePageHeaders, homePageHtml } from "./home-page";

describe("home", () => {
  describe("the page", () => {
    it("is an HTML document in English, with the text for the tab", () => {
      expect(homePageHtml).toMatch(/^<!doctype html>/);
      expect(homePageHtml).toContain('<html lang="en">');
      expect(homePageHtml).toContain("<title>audit-fix</title>");
    });

    it("links the icon that the Worker serves", () => {
      expect(homePageHtml).toContain('<link rel="icon" href="/favicon.svg" type="image/svg+xml">');
    });

    it("asks the browser to load nothing but its own icon", () => {
      const policy = homePageHeaders["content-security-policy"];

      expect(policy).toBe("default-src 'none'; img-src 'self'");
    });
  });

  describe("the favicon", () => {
    it("is a drawing, not a stub", () => {
      expect(faviconSvg).toMatch(/^<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg"/);
      expect(faviconSvg).toContain("</svg>");
    });
  });
});
