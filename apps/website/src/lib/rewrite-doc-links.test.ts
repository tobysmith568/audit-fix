import { describe, expect, it } from "bun:test";
import { rewriteDocLinks, rewriteHref } from "./rewrite-doc-links";

describe("links in the docs", () => {
  describe("rewriteHref", () => {
    it("sends a link to another doc to its page", () => {
      const plain = rewriteHref("quickstart.md");
      const withHash = rewriteHref("how-it-works.md#the-pipeline");

      expect(plain).toBe("/docs/quickstart");
      expect(withHash).toBe("/docs/how-it-works#the-pipeline");
    });

    it("sends a link to a file in the repository to GitHub", () => {
      const href = rewriteHref("../apps/setup/src/setup.ts");

      expect(href).toBe(
        "https://github.com/tobysmith568/audit-fix/blob/main/apps/setup/src/setup.ts"
      );
    });

    it("sends a link to a directory in the repository to its tree on GitHub", () => {
      const href = rewriteHref("../apps/github-app");

      expect(href).toBe("https://github.com/tobysmith568/audit-fix/tree/main/apps/github-app");
    });

    it.each(["https://example.com/a.md", "#section", "/docs", "mailto:a@b.example", "other.md"])(
      "leaves %p alone",
      href => {
        const rewritten = rewriteHref(href);
        expect(rewritten).toBe(href);
      }
    );
  });

  describe("the rehype plugin", () => {
    it("rewrites the links anywhere in a page, and nothing else", () => {
      const tree = {
        type: "root",
        children: [
          {
            type: "element",
            tagName: "p",
            properties: {},
            children: [
              {
                type: "element",
                tagName: "a",
                properties: { href: "quickstart.md" },
                children: []
              },
              {
                type: "element",
                tagName: "img",
                properties: { src: "quickstart.md" },
                children: []
              }
            ]
          }
        ]
      };

      const transform = rewriteDocLinks();
      transform(tree);

      const [paragraph] = tree.children;
      expect(paragraph?.children?.[0]?.properties).toEqual({ href: "/docs/quickstart" });
      expect(paragraph?.children?.[1]?.properties).toEqual({ src: "quickstart.md" });
    });
  });
});
