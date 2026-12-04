// Generates every Sembrel brand asset from one geometry. See design/brand/README.md.
//
//   mkdir /tmp/sembrel-brand && cd /tmp/sembrel-brand && npm init -y && npm i fontkit@2 wawoff2@2 playwright@1
//   node /path/to/sembrel/design/brand/generate.mjs /path/to/sembrel
//
// Tools load from the current directory, so the project's dependencies never change. Rendering uses the
// locally installed Chrome. Output: public/brand/*, app/icon.svg, app/apple-icon.png, app/brand.ts and the
// Open Graph / Twitter images. Use --kit-only for the standalone assets in design/brand.
import { mkdirSync, readFileSync, writeFileSync, copyFileSync, existsSync } from "node:fs";
import { createRequire } from "node:module";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { generateKit } from "./kit.mjs";

const args = process.argv.slice(2);
const kitOnly = args.includes("--kit-only");
const root = resolve(args.find(arg => arg !== "--kit-only") ?? ".");
const tools = createRequire(pathToFileURL(join(process.cwd(), "noop.js")));
const fontkit = tools("fontkit");
const { decompress } = tools("wawoff2");
const { chromium } = tools("playwright");

/* ---------- Geometry ---------- */
// The mark on a 64-unit grid: a ribbon folded into three identically sheared faces. Each fold passes behind
// the face above it and creases diagonally into the face below; the whole mark is point-symmetric.
const GEOMETRY = { t: 11.5, c: 9.5, d: 13, L: 7, R: 57 };   // face thickness, counter, fold width, left, right
const FOLD = 0.5;                                          // fold tone as a share of the ink
const INK = { light: "#111113", dark: "#F1F1F2" };          // ink on light backgrounds, ink on dark backgrounds
const WORD = { weight: 590, tracking: -0.03, opsz: 32 };   // Inter Display
const LOCKUP = { markHeight: 1.42, gap: 0.5 };             // in x-heights

const r = n => Math.round(n * 100) / 100;
const poly = pts => "M" + pts.map(([x, y]) => `${r(x)} ${r(y)}`).join("L") + "Z";

function mark({ t, c, d, L, R }, gap = 0) {
  const H = 3 * t + 2 * c, T = (64 - H) / 2, y2 = T + t + c, y3 = y2 + t + c;
  const face = y => [[L + d, y], [R, y], [R - d, y + t], [L, y + t]];
  const k = gap * Math.hypot(d, t) / d; // shift a diagonal crease along its normal by `gap`
  return {
    faces: [face(T), face(y2), face(y3)],
    folds: [[[L, T + t + gap], [L + d, T + t + gap], [L + d, y2 - k], [L, y2 + t - k]],
      [[R, y2 + k], [R, y3 - gap], [R - d, y3 - gap], [R - d, y2 + t + k]]],
    box: { L, R, T, B: T + H },
  };
}
const svgMark = (m, { color = "currentColor", foldColor } = {}) =>
  `<g fill="${color}">${m.faces.map(p => `<path d="${poly(p)}"/>`).join("")}</g>` +
  `<g fill="${foldColor ?? color}"${foldColor ? "" : ` fill-opacity="${FOLD}"`}>${m.folds.map(p => `<path d="${poly(p)}"/>`).join("")}</g>`;

/* ---------- Wordmark ---------- */
const cache = join(process.cwd(), "InterVariable.ttf");
if (!existsSync(cache)) {
  writeFileSync(cache, await decompress(readFileSync(join(root, "app", "fonts", "inter-latin-opsz.woff2"))));
}
// fontkit cannot instance a WOFF2 variable font directly, hence the TTF cache above.
const font = fontkit.openSync(cache).getVariation({ opsz: WORD.opsz, wght: WORD.weight });
const run = font.layout("sembrel", ["kern", "liga", "calt"]);
const xh = font.xHeight, em = font.unitsPerEm;
let pen = 0, wordPath = "", top = Infinity, bottom = -Infinity;
run.glyphs.forEach((glyph, i) => {
  // Thousandths of the x-height: fontkit rounds outline output to two decimals.
  top = Math.min(top, -(glyph.bbox.maxY + run.positions[i].yOffset) / xh);
  bottom = Math.max(bottom, -(glyph.bbox.minY + run.positions[i].yOffset) / xh);
  wordPath += glyph.path.translate(pen + run.positions[i].xOffset, run.positions[i].yOffset).scale(1000 / xh, -1000 / xh).toSVG();
  pen += run.positions[i].xAdvance + (i < run.glyphs.length - 1 ? WORD.tracking * em : 0);
});
const advance = run.positions.slice(0, -1).reduce((sum, p) => sum + p.xAdvance + WORD.tracking * em, 0);
const word = { left: run.glyphs[0].bbox.minX / xh, right: (advance + run.glyphs.at(-1).bbox.maxX) / xh };

/* ---------- SVG assets ---------- */
const m = mark(GEOMETRY), mono = mark(GEOMETRY, 1.6);
const header = `<svg xmlns="http://www.w3.org/2000/svg"`;
const symbol = (shape, opts) => `${header} viewBox="0 0 64 64" fill="none">${svgMark(shape, opts)}</svg>\n`;
function lockup(shape, opts) {
  const scale = LOCKUP.markHeight / (shape.box.B - shape.box.T), markW = (shape.box.R - shape.box.L) * scale;
  const wx = markW + LOCKUP.gap - word.left, width = wx + word.right;
  const baseline = (LOCKUP.markHeight - top - bottom) / 2;
  const k = 40 / LOCKUP.markHeight; // a 40-unit tall artboard
  return `${header} viewBox="0 0 ${r(width * k)} 40" fill="none">` +
    `<g transform="translate(${r(-shape.box.L * scale * k)} ${r(-shape.box.T * scale * k)}) scale(${r(scale * k * 1000) / 1000})">${svgMark(shape, opts)}</g>` +
    `<path fill="${opts.color ?? "currentColor"}" transform="translate(${r(wx * k)} ${r(baseline * k)}) scale(${(k / 1000).toFixed(6)})" d="${wordPath}"/></svg>\n`;
}
const brand = join(root, "public", "brand");
const files = {
  "sembrel-symbol.svg": symbol(m),
  "sembrel-symbol-on-dark.svg": symbol(m, { color: INK.dark }),
  "sembrel-symbol-on-light.svg": symbol(m, { color: INK.light }),
  "sembrel-symbol-mono-black.svg": symbol(mono, { color: "#000000", foldColor: "#000000" }),
  "sembrel-symbol-mono-white.svg": symbol(mono, { color: "#FFFFFF", foldColor: "#FFFFFF" }),
  "sembrel-lockup.svg": lockup(m, {}),
  "sembrel-lockup-on-dark.svg": lockup(m, { color: INK.dark }),
  "sembrel-lockup-on-light.svg": lockup(m, { color: INK.light }),
  "sembrel-lockup-mono-black.svg": lockup(mono, { color: "#000000", foldColor: "#000000" }),
  "sembrel-lockup-mono-white.svg": lockup(mono, { color: "#FFFFFF", foldColor: "#FFFFFF" }),
  "sembrel-app-icon.svg": `${header} viewBox="0 0 512 512" fill="none"><rect width="512" height="512" rx="112" fill="#141415"/>` +
    `<rect x=".5" y=".5" width="511" height="511" rx="111.5" stroke="#FFFFFF" stroke-opacity=".08"/>` +
    `<g transform="translate(96 96) scale(5)">${svgMark(m, { color: INK.dark })}</g></svg>\n`,
};
// The favicon follows the browser chrome: dark ink in light mode, light ink in dark mode.
const favicon = `${header} viewBox="0 0 64 64" fill="none"><style>g{fill:${INK.light}}@media (prefers-color-scheme:dark){g{fill:${INK.dark}}}</style>${svgMark(m)}</svg>\n`;

function writeApplicationVectors() {
  mkdirSync(brand, { recursive: true });
  for (const [name, body] of Object.entries(files)) writeFileSync(join(brand, name), body);
  writeFileSync(join(root, "app", "icon.svg"), favicon);
  const lockupFile = files["sembrel-lockup.svg"];
  writeFileSync(join(root, "app", "brand.ts"), `// Generated from Sembrel's brand geometry. Do not edit by hand: the SVG files in public/brand share these paths.
/** The folded-ribbon S on a 64-unit grid: three sheared faces and the two folds between them. */
export const markFaces = "${m.faces.map(poly).join("")}";
export const markFolds = "${m.folds.map(poly).join("")}";
/** Horizontal lockup: mark plus the outlined Inter Display "sembrel" wordmark. */
export const lockup = {
  viewBox: "${lockupFile.match(/viewBox="([^"]+)"/)[1]}",
  markTransform: "${lockupFile.match(/<g transform="([^"]+)"/)[1]}",
  wordTransform: "${lockupFile.match(/<path fill="currentColor" transform="([^"]+)"/)[1]}",
  word: "${wordPath}",
} as const;
`);
}

function wordmark(color) {
  const k = 40 / LOCKUP.markHeight;
  const baseline = (LOCKUP.markHeight - top - bottom) / 2;
  return `${header} viewBox="0 0 ${r((word.right - word.left) * k)} 40" fill="${color}">` +
    `<path transform="translate(${r(-word.left * k)} ${r(baseline * k)}) scale(${(k / 1000).toFixed(6)})" d="${wordPath}"/></svg>\n`;
}

/* ---------- Raster assets ---------- */
const inter = "data:font/woff2;base64," + readFileSync(join(root, "app", "fonts", "inter-latin-opsz.woff2")).toString("base64");
const social = `<!doctype html><html><head><style>
@font-face { font-family: Inter; src: url("${inter}") format("woff2"); font-weight: 100 900; }
html, body { margin: 0; }
body { position: relative; width: 1200px; height: 630px; overflow: hidden; background: #101011; color: #F1F1F2; font-family: Inter, sans-serif; }
.ghost { position: absolute; right: -96px; top: -40px; width: 700px; height: 700px; color: #1C1C1F; }
.ghost svg { width: 100%; height: 100%; }
.ghost g[fill-opacity] { fill-opacity: .62; }
.copy { position: absolute; left: 88px; top: 84px; bottom: 80px; width: 720px; display: flex; flex-direction: column; }
.lockup svg { display: block; width: auto; height: 34px; }
h1 { margin: auto 0 0; max-width: 640px; font-size: 74px; line-height: 1.02; font-weight: 600; letter-spacing: -.035em; font-variation-settings: "opsz" 32; }
p { margin: 24px 0 0; max-width: 34ch; color: #A0A0A7; font-size: 26px; line-height: 1.4; letter-spacing: -.01em; font-variation-settings: "opsz" 24; }
</style></head><body><div class="ghost">${files["sembrel-symbol.svg"]}</div>
<div class="copy"><div class="lockup">${files["sembrel-lockup-on-dark.svg"]}</div>
<h1>Software understood.</h1><p>The knowledge layer for agentic software development.</p></div></body></html>`;
const tile = px => `<!doctype html><style>html,body{margin:0;background:transparent}svg{display:block;width:${px}px;height:${px}px}</style>${files["sembrel-app-icon.svg"]}`;
const square = `<!doctype html><style>html,body{margin:0}svg{display:block;width:180px;height:180px}</style>` +
  files["sembrel-app-icon.svg"].replace('rx="112"', 'rx="0"').replace(/<rect x="\.5"[^>]+\/>/, "");

const browser = await chromium.launch({ channel: "chrome" });
async function shoot(html, size, target, transparent = false) {
  const page = await browser.newPage({ viewport: size, deviceScaleFactor: 1 });
  const file = join(process.cwd(), `render-${size.width}.html`); // a file URL so the data-URI font loads
  writeFileSync(file, html);
  try {
    await page.goto(pathToFileURL(file).href);
    await page.evaluate(() => document.fonts.ready);
    return await page.screenshot({ path: target, omitBackground: transparent, clip: { x: 0, y: 0, ...size } });
  } finally { await page.close(); }
}
try {
  if (kitOnly) {
    await generateKit({ root, inter, files, favicon, shoot, wordmark, ink: INK, symbol: opts => symbol(m, opts) });
    console.log("Wrote the standalone kit to design/brand.");
  } else {
    writeApplicationVectors();
    await shoot(tile(512), { width: 512, height: 512 }, join(brand, "sembrel-app-icon-512.png"), true);
    await shoot(tile(192), { width: 192, height: 192 }, join(brand, "sembrel-app-icon-192.png"), true);
    await shoot(square, { width: 180, height: 180 }, join(root, "app", "apple-icon.png")); // iOS applies its own mask
    await shoot(social, { width: 1200, height: 630 }, join(brand, "sembrel-social.png"));
    const alt = "Sembrel: Software understood. The knowledge layer for agentic software development.";
    for (const name of ["opengraph-image", "twitter-image"]) {
      copyFileSync(join(brand, "sembrel-social.png"), join(root, "app", `${name}.png`));
      writeFileSync(join(root, "app", `${name}.alt.txt`), alt);
    }
    console.log(`Wrote ${Object.keys(files).length} brand SVGs, app/icon.svg, app/brand.ts and 4 raster images.`);
  }
} finally {
  await browser.close();
}
