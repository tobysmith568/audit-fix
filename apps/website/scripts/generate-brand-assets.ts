import { Resvg } from "@resvg/resvg-js";
import satori from "satori";

/*
 * Draws the site's icons and its social card, so they are made the same way every time, in the site's own type and colours:
 *
 *   bun run brand
 *
 * The site's are committed in public/. The same mark is also written where the other apps use it: the Worker serves
 * it as the icon of its home page, and the GitHub App's logo is a picture to upload in the app's settings, which
 * GitHub's manifest has no way to set. The results are all committed, so this only needs running when the design
 * changes.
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
const workerHomeDirectory = new URL("../../worker/src/home/", import.meta.url);
const gitHubAppDirectory = new URL("../../github-app/", import.meta.url);

const shadow = "#052a21";

/*
 * The mark: a clipboard holding the diff audit-fix writes, stamped as checked. It is drawn on a 64 grid with
 * nothing behind it, so it sits on a light or a dark tab alike. The page has its own edge and shadow for that.
 */

const markDefs = [
  `<linearGradient id="sheet" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#ffffff"/><stop offset="1" stop-color="#e4ece8"/></linearGradient>`,
  `<linearGradient id="gunmetal" gradientUnits="userSpaceOnUse" x1="0" y1="3" x2="0" y2="17"><stop offset="0" stop-color="#74867e"/><stop offset="1" stop-color="#4c5c55"/></linearGradient>`,
  `<clipPath id="paper"><rect x="8" y="9" width="48" height="53" rx="4.5"/></clipPath>`
].join("");

const markSheet = [
  `<rect x="8" y="11" width="48" height="53" rx="4.5" fill="${shadow}" fill-opacity="0.3"/>`,
  `<rect x="8" y="9" width="48" height="53" rx="4.5" fill="url(#sheet)"/>`,
  `<g clip-path="url(#paper)">`,
  `<g fill="${ink}" fill-opacity="0.24"><rect x="15" y="22" width="17" height="3.4" rx="1.7"/><rect x="35" y="22" width="11" height="3.4" rx="1.7"/></g>`,
  `<rect x="8" y="29" width="48" height="10" fill="#fbe0dc"/><rect x="8" y="29" width="3" height="10" fill="#d92d20"/>`,
  `<rect x="15" y="33.4" width="4.4" height="1.3" rx="0.65" fill="${removed}"/><rect x="23" y="32.4" width="21" height="3.4" rx="1.7" fill="${removed}"/>`,
  `<rect x="8" y="39" width="48" height="10" fill="#d3f1e6"/><rect x="8" y="39" width="3" height="10" fill="${accent}"/>`,
  `<rect x="15" y="43.4" width="4.4" height="1.3" rx="0.65" fill="${accent}"/><rect x="16.55" y="41.85" width="1.3" height="4.4" rx="0.65" fill="${accent}"/><rect x="23" y="42.4" width="9" height="3.4" rx="1.7" fill="${accent}"/>`,
  `<rect x="15" y="54.6" width="13" height="3.4" rx="1.7" fill="${ink}" fill-opacity="0.24"/>`,
  `</g>`,
  `<rect x="8.5" y="9.5" width="47" height="52" rx="4" fill="none" stroke="#8fa89d" stroke-width="1"/>`
].join("");

/** A bulldog clip: a wide spring plate with a narrower ear and a rivet at each end, in matte gunmetal. */
const markClip = [
  `<g fill="${shadow}" fill-opacity="0.3"><rect x="17" y="12" width="30" height="7" rx="2.5"/><rect x="23" y="5" width="18" height="10" rx="3.5"/></g>`,
  `<g fill="url(#gunmetal)"><rect x="17" y="10" width="30" height="7" rx="2.5"/><rect x="23" y="3" width="18" height="10" rx="3.5"/></g>`,
  `<rect x="28" y="6.2" width="8" height="3.2" rx="1.6" fill="#26332e"/>`,
  `<g fill="#26332e" fill-opacity="0.7"><circle cx="21.2" cy="13.5" r="1.1"/><circle cx="42.8" cy="13.5" r="1.1"/></g>`,
  `<rect x="19" y="10.6" width="26" height="0.8" rx="0.4" fill="#ffffff" fill-opacity="0.14"/>`
].join("");

/** The auditor's stamp, pressed a little crooked on the bottom corner of the page. */
const markStamp = [
  `<g transform="translate(44 49.5) rotate(-14)">`,
  `<circle r="10.2" fill="${shadow}" fill-opacity="0.2" transform="translate(0 0.9)"/>`,
  `<circle r="10" fill="#ffffff" fill-opacity="0.9"/>`,
  `<circle r="10" fill="none" stroke="${accent}" stroke-width="2.1"/>`,
  `<circle r="7.6" fill="none" stroke="${accent}" stroke-width="0.7"/>`,
  `<path d="M-4.4 0.6l3.1 3.3 5.8-7" fill="none" stroke="${accent}" stroke-width="2.8" stroke-linecap="round" stroke-linejoin="round"/>`,
  `</g>`
].join("");

const markShapes = `<defs>${markDefs}</defs>${markSheet}${markClip}${markStamp}`;

const markSvg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64">${markShapes}</svg>
`;

/** The same on the brand's green, filling its square, because iOS rounds the corners of a home screen icon itself and paints anything transparent black. */
const touchIconSvg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64">
  <defs><linearGradient id="field" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#1ba98a"/><stop offset="0.55" stop-color="#0f7a63"/><stop offset="1" stop-color="#083f34"/></linearGradient></defs>
  <rect width="64" height="64" fill="url(#field)"/>
  <g transform="translate(32 32) scale(0.78) translate(-32 -32)">${markShapes}</g>
</svg>
`;

type Style = Record<string, string | number>;
type Child = Element | string;
interface Element {
  type: string;
  props: {
    style: Style;
    src?: string;
    width?: number;
    height?: number;
    children?: Child | Child[];
  };
}

const h = (type: string, style: Style, children?: Child | Child[]): Element => {
  return { type, props: { style, children } };
};

const markImage = (size: number, style: Style): Element => {
  const encoded = btoa(markSvg);
  const src = `data:image/svg+xml;base64,${encoded}`;
  return { type: "img", props: { src, width: size, height: size, style } };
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
    [markImage(64, { marginRight: 6 }), "audit-fix"]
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
const logoPng = new Resvg(touchIconSvg, { fitTo: { mode: "width", value: 512 } }).render().asPng();

// Laid out the way Prettier lays it out, so that running this leaves the format check passing.
const markLiteral = markSvg.trimEnd();
if (markLiteral.includes("'") || markLiteral.includes("\\")) {
  throw new Error("The mark cannot go in a single-quoted string as it is. Escape it.");
}
const workerFavicon = `// Generated by \`bun run brand\` in apps/website. Do not edit it by hand.

export const faviconSvg =
  '${markLiteral}\\n';
`;

await Bun.write(new URL("favicon.svg", publicDirectory), markSvg);
await Bun.write(new URL("apple-touch-icon.png", publicDirectory), touchPng);
await Bun.write(new URL("og.png", publicDirectory), cardPng);
await Bun.write(new URL("favicon.ts", workerHomeDirectory), workerFavicon);
await Bun.write(new URL("logo.png", gitHubAppDirectory), logoPng);

console.log("Wrote favicon.svg, apple-touch-icon.png and og.png to public/");
console.log("Wrote favicon.ts to apps/worker/src/home/ and logo.png to apps/github-app/");
