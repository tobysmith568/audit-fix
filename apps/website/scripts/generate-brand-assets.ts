import { Resvg } from "@resvg/resvg-js";
import satori from "satori";

/*
 * Draws the site's icons and its social card, so they are made the same way every time, in the site's own type:
 *
 *   bun run brand
 *
 * The results are committed in public/, so this only needs running when the design changes.
 */

const accent = "#0d6b57";
const ink = "#14201b";
const inkSoft = "#4a5a52";
const ground = "#f2f5f3";
const paper = "#ffffff";
const rule = "#d5ddd8";
const removed = "#b42318";
const removedWash = "#fbe9e7";
const addedWash = "#e1efe9";

const publicDirectory = new URL("../public/", import.meta.url);

const checkPath = "M9 16.5l4.5 4.5L23 11";

/** The mark: a check, in a rounded square. */
const markSvg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32">
  <rect width="32" height="32" rx="7" fill="${accent}"/>
  <path d="${checkPath}" fill="none" stroke="#ffffff" stroke-width="3.2" stroke-linecap="round" stroke-linejoin="round"/>
</svg>
`;

/** The same, filling its square, because iOS rounds the corners of a home screen icon itself. */
const touchIconSvg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32">
  <rect width="32" height="32" fill="${accent}"/>
  <path d="${checkPath}" fill="none" stroke="#ffffff" stroke-width="2.8" stroke-linecap="round" stroke-linejoin="round"/>
</svg>
`;

type Style = Record<string, string | number>;
type Child = Element | string;
interface Element {
  type: string;
  props: { style: Style; children?: Child | Child[] };
}

const h = (type: string, style: Style, children?: Child | Child[]): Element => {
  return { type, props: { style, children } };
};

const readFont = async (name: string, path: string, weight: 400 | 600 | 700) => {
  const url = new URL(`../node_modules/${path}`, import.meta.url);
  const data = await Bun.file(url).arrayBuffer();
  return { name, data, weight, style: "normal" as const };
};

const socialCard = (): Element => {
  const diffLine = (text: string, color: string, background: string) =>
    h(
      "div",
      { display: "flex", padding: "6px 20px", fontSize: 22, fontFamily: "Mono", color, background },
      text
    );

  const pullRequest = h(
    "div",
    {
      display: "flex",
      flexDirection: "column",
      width: 470,
      padding: 26,
      border: `2px solid ${rule}`,
      borderRadius: 14,
      background: paper
    },
    [
      h("div", { display: "flex", justifyContent: "space-between", alignItems: "center" }, [
        h("div", { fontSize: 26, fontWeight: 700, color: ink }, "fix(deps): bun audit fix"),
        h(
          "div",
          {
            padding: "4px 16px",
            borderRadius: 999,
            background: accent,
            color: "#ffffff",
            fontSize: 22,
            fontWeight: 600
          },
          "Merged"
        )
      ]),
      h("div", { marginTop: 8, fontSize: 22, color: inkSoft }, "chore/audit-fix/bun into main"),
      h(
        "div",
        {
          display: "flex",
          flexDirection: "column",
          marginTop: 22,
          border: `2px solid ${rule}`,
          borderRadius: 10
        },
        [
          diffLine("-  lodash@4.17.20", removed, removedWash),
          diffLine("+  lodash@4.17.21", accent, addedWash),
          diffLine("-  minimist@1.2.5", removed, removedWash),
          diffLine("+  minimist@1.2.6", accent, addedWash)
        ]
      ),
      h(
        "div",
        { marginTop: 22, fontSize: 22, fontWeight: 600, color: accent },
        "Your repo's checks passed"
      )
    ]
  );

  const words = h("div", { display: "flex", flexDirection: "column", width: 520 }, [
    h(
      "div",
      { fontSize: 60, fontWeight: 700, lineHeight: 1.08, letterSpacing: -2, color: ink },
      "Vulnerable dependencies, fixed by pull request."
    ),
    h(
      "div",
      { marginTop: 28, fontSize: 26, lineHeight: 1.4, color: inkSoft },
      "Fixes every vulnerability it can in one pull request, on a stack you own."
    )
  ]);

  const wordmark = h(
    "div",
    { display: "flex", alignItems: "center", fontSize: 34, fontWeight: 700, color: ink },
    [
      h("div", {
        display: "flex",
        width: 40,
        height: 40,
        borderRadius: 9,
        background: accent,
        marginRight: 16
      }),
      "audit-fix"
    ]
  );

  return h(
    "div",
    {
      display: "flex",
      flexDirection: "column",
      boxSizing: "border-box",
      width: 1200,
      height: 630,
      padding: 64,
      background: ground
    },
    [
      h(
        "div",
        { display: "flex", flexGrow: 1, alignItems: "center", justifyContent: "space-between" },
        [words, pullRequest]
      ),
      wordmark
    ]
  );
};

const sans = "@fontsource/schibsted-grotesk/files/schibsted-grotesk-latin";
const fonts = await Promise.all([
  readFont("Sans", `${sans}-400-normal.woff`, 400),
  readFont("Sans", `${sans}-600-normal.woff`, 600),
  readFont("Sans", `${sans}-700-normal.woff`, 700),
  readFont("Mono", "@fontsource/jetbrains-mono/files/jetbrains-mono-latin-400-normal.woff", 400)
]);

const card = socialCard();
const cardSvg = await satori(card as never, { width: 1200, height: 630, fonts });
const cardPng = new Resvg(cardSvg).render().asPng();
const touchPng = new Resvg(touchIconSvg, { fitTo: { mode: "width", value: 180 } }).render().asPng();

await Bun.write(new URL("favicon.svg", publicDirectory), markSvg);
await Bun.write(new URL("apple-touch-icon.png", publicDirectory), touchPng);
await Bun.write(new URL("og.png", publicDirectory), cardPng);

console.log("Wrote favicon.svg, apple-touch-icon.png and og.png to public/");
