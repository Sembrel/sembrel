import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const graphite = "#141415";
const light = "#F5F5F6";
const mint = "#5ED3A8";
const avatars = [
  { file: "github-avatar-512.png", label: "Graphite", size: 512, background: graphite, variant: "sembrel-logo.svg" },
  { file: "github-avatar-1024.png", label: "Graphite", size: 1024, background: graphite, variant: "sembrel-logo.svg" },
  { file: "github-avatar-light-512.png", label: "Light", size: 512, background: light, variant: "sembrel-logo-on-light.svg" },
  { file: "github-avatar-mint-512.png", label: "Mint", size: 512, background: graphite, variant: "sembrel-logo-mint.svg" },
];
const faviconSizes = [16, 32, 48];
const appSizes = [16, 24, 32, 48, 64, 128, 256, 512];

const square = size => ({ width: size, height: size });
const font = inter => `@font-face{font-family:Inter;src:url("${inter}") format("woff2");font-weight:100 900}`;
const data = (content, format) => `data:image/${format};base64,${Buffer.from(content).toString("base64")}`;
const img = (source, alt) => `<img src="${source}" alt="${alt}">`;

/** Store compressed PNG frames at native sizes for Windows icon selection. */
function ico(frames) {
  const directory = Buffer.alloc(6 + 16 * frames.length);
  directory.writeUInt16LE(1, 2);
  directory.writeUInt16LE(frames.length, 4);
  let offset = directory.length;
  for (const [index, { size, png }] of frames.entries()) {
    const entry = 6 + index * 16;
    directory[entry] = directory[entry + 1] = size === 256 ? 0 : size;
    directory.writeUInt16LE(1, entry + 4);
    directory.writeUInt16LE(32, entry + 6);
    directory.writeUInt32LE(png.length, entry + 8);
    directory.writeUInt32LE(offset, entry + 12);
    offset += png.length;
  }
  return Buffer.concat([directory, ...frames.map(({ png }) => png)]);
}

function social(inter, lockup, ghost) {
  return `<!doctype html><html lang="en"><meta charset="utf-8"><style>
    ${font(inter)}
    *{box-sizing:border-box}
    html,body{margin:0}
    body{position:relative;width:1280px;height:640px;overflow:hidden;background:#101011;color:#F1F1F2;font-family:Inter,sans-serif}
    .ghost{position:absolute;right:-96px;top:-50px;width:740px;height:740px;color:#1C1C1F}
    .ghost svg{display:block;width:100%;height:100%}
    .ghost g[fill-opacity]{fill-opacity:.62}
    .copy{position:absolute;left:88px;top:84px;bottom:80px;width:800px;display:flex;flex-direction:column}
    .brand svg{display:block;height:34px;width:auto}
    h1{margin:auto 0 0;font-size:76px;line-height:1.02;letter-spacing:-.035em;font-weight:600;font-variation-settings:"opsz" 32}
    p{margin:24px 0 0;max-width:34ch;color:#A0A0A7;font-size:26px;line-height:1.4;letter-spacing:-.01em;font-variation-settings:"opsz" 24}
  </style><body><div class="ghost" aria-hidden="true">${ghost}</div>
    <div class="copy"><div class="brand">${lockup}</div>
      <h1>Read between<br>the lines of code.</h1><p>The knowledge layer for agentic software development.</p>
    </div>
  </body></html>`;
}

export async function generateKit({ root, inter, files, favicon, shoot, wordmark, ink, symbol }) {
  const kit = join(root, "design", "brand");
  for (const directory of ["marks", "avatars", "icons"]) mkdirSync(join(kit, directory), { recursive: true });

  const marks = {
    "sembrel-logo.svg": files["sembrel-symbol-on-dark.svg"],
    "sembrel-logo-on-light.svg": files["sembrel-symbol-on-light.svg"],
    "sembrel-logo-mono.svg": files["sembrel-symbol-mono-black.svg"],
    "sembrel-logo-mono-white.svg": files["sembrel-symbol-mono-white.svg"],
    "sembrel-logo-mint.svg": symbol({ color: mint }),
    "sembrel-wordmark-light.svg": wordmark(ink.dark),
    "sembrel-wordmark-dark.svg": wordmark(ink.light),
    "sembrel-lockup-on-dark.svg": files["sembrel-lockup-on-dark.svg"],
    "sembrel-lockup-on-light.svg": files["sembrel-lockup-on-light.svg"],
  };
  for (const [name, svg] of Object.entries(marks)) writeFileSync(join(kit, "marks", name), svg);
  writeFileSync(join(kit, "icons", "app-icon.svg"), files["sembrel-app-icon.svg"]);
  writeFileSync(join(kit, "icons", "favicon.svg"), favicon);

  const art = (svg, width, background = "transparent", scale = 1) =>
    `<!doctype html><style>html,body{margin:0;background:${background}}body{width:${width}px;height:${width}px;display:grid;place-items:center}svg{display:block;width:${width * scale}px;height:${width * scale}px}</style>${svg}`;
  const raster = (svg, size, path, background = "transparent", scale = 1) =>
    shoot(art(svg, size, background, scale), square(size), path, background === "transparent");

  const transparent = await raster(marks["sembrel-logo.svg"], 1024, join(kit, "marks", "sembrel-logo-transparent-1024.png"));
  for (const avatar of avatars) {
    // Size only the artboard. The folded paths remain centered and unchanged.
    await raster(marks[avatar.variant], avatar.size, join(kit, "avatars", avatar.file), avatar.background, 0.69);
  }
  const socialPng = await shoot(social(inter, marks["sembrel-lockup-on-dark.svg"], files["sembrel-symbol.svg"]),
    { width: 1280, height: 640 }, join(kit, "repository-social-preview-1280x640.png"));

  const icons = join(kit, "icons"), faviconFrames = [], appFrames = [];
  for (const size of faviconSizes) {
    const png = await raster(marks["sembrel-logo.svg"], size, join(icons, `favicon-${size}.png`), graphite, 0.86);
    faviconFrames.push({ size, png });
  }
  writeFileSync(join(icons, "favicon.ico"), ico(faviconFrames));
  const appSvg = files["sembrel-app-icon.svg"];
  for (const size of appSizes) {
    const path = [128, 256, 512].includes(size) ? join(icons, `app-icon-${size}.png`) : undefined;
    const png = await raster(appSvg, size, path);
    if (size <= 256) appFrames.push({ size, png });
  }
  const app192 = await raster(appSvg, 192, join(icons, "app-icon-192.png"));
  const touch = appSvg.replace('rx="112"', 'rx="0"').replace(/<rect x="\.5"[^>]+\/>/, "");
  const apple180 = await raster(touch, 180, join(icons, "apple-touch-icon-180.png"), graphite);
  writeFileSync(join(icons, "sembrel.ico"), ico(appFrames));

  const logo = name => data(marks[name], "svg+xml");
  const sample = (name, art, surface = "") =>
    `<figure><div class="asset ${surface}">${img(art, name)}</div><figcaption>${name}</figcaption></figure>`;
  const contact = `<!doctype html><html lang="en"><meta charset="utf-8"><style>
    ${font(inter)}
    *{box-sizing:border-box}
    body{margin:0;width:1600px;height:1420px;padding:70px 84px;background:#101011;color:#F1F1F2;font:22px/1.4 Inter,sans-serif}
    header{display:flex;align-items:center;justify-content:space-between;border-bottom:1px solid #323236;padding-bottom:27px}
    header img{height:36px}header div{color:#AAAAB1}
    section{margin-top:24px}h2{font-size:23px;font-weight:600;margin:0 0 10px;letter-spacing:-.02em}
    .row{display:grid;gap:18px}.six{grid-template-columns:repeat(6,1fr)}.four{grid-template-columns:repeat(4,1fr)}
    .three{grid-template-columns:repeat(3,1fr)}
    figure{margin:0;min-width:0}.asset{height:145px;display:grid;place-items:center;background:#171718;border:1px solid #323236;border-radius:8px}
    .asset img{width:104px;height:104px;object-fit:contain}
    .asset.light{background:#F5F5F6}.asset.check{background-color:#1b1b1e;background-image:repeating-conic-gradient(#222225 0 25%, transparent 0 50%);background-size:24px 24px}
    figcaption{padding-top:5px;color:#AAAAB1;font-size:18px}
    .word .asset{height:86px}.word img{height:38px;width:78%}
    .avatar .asset{height:132px}.avatar img{height:100px;width:100px}
    .scale{display:flex;align-items:end;gap:16px;min-height:128px}.scale figure{text-align:center;flex:none}.scale img{display:block}
    .scale figcaption{font:16px/1.4 Inter,sans-serif;color:#AAAAB1;padding-top:7px}
    .details{margin-top:24px;display:grid;grid-template-columns:2fr 1fr;gap:24px}
    .social img{display:block;width:100%;border:1px solid #323236;border-radius:8px}
    .icons{display:flex;gap:15px;align-items:end;min-height:70px;margin-bottom:21px}
    .icons figure{text-align:center;flex:none}.icons img{display:block;margin:auto}
    .icons figcaption{font-size:15px}
    .portable .asset{height:88px}.portable .asset img{width:65px;height:65px}.portable figcaption{font-size:16px}
  </style><header>${img(logo("sembrel-lockup-on-dark.svg"), "Sembrel")}<div>Brand asset kit</div></header>
  <section><h2>Symbol and transparent artwork</h2><div class="row six">
    ${sample("Primary", logo("sembrel-logo.svg"))}${sample("On light", logo("sembrel-logo-on-light.svg"), "light")}
    ${sample("One-color black", logo("sembrel-logo-mono.svg"), "light")}${sample("One-color white", logo("sembrel-logo-mono-white.svg"))}
    ${sample("Mint", logo("sembrel-logo-mint.svg"))}${sample("Transparent PNG", data(transparent, "png"), "check")}
  </div></section>
  <section class="word"><h2>Wordmarks and lockups</h2><div class="row four">
    ${sample("Light wordmark", logo("sembrel-wordmark-light.svg"))}${sample("Dark wordmark", logo("sembrel-wordmark-dark.svg"), "light")}
    ${sample("On graphite", logo("sembrel-lockup-on-dark.svg"))}${sample("On light", logo("sembrel-lockup-on-light.svg"), "light")}
  </div></section>
  <section class="avatar"><h2>Organization avatars</h2><div class="row four">
    ${avatars.map(({ file, label, size }) => sample(`${label} · ${size} × ${size}`, data(readFileSync(join(kit, "avatars", file)), "png"))).join("")}
  </div></section>
  <div class="details">
    <section class="social"><h2>Repository social preview</h2>${img(data(socialPng, "png"), "Sembrel — Read between the lines of code.")}</section>
    <div>
      <section><h2>Avatars at actual size</h2><div class="scale">
        ${[32, 48, 64, 128].map(size => `<figure><img src="${data(readFileSync(join(kit, "avatars", "github-avatar-512.png")), "png")}" alt="Graphite avatar at ${size} pixels" width="${size}" height="${size}"><figcaption>${size} px</figcaption></figure>`).join("")}
      </div></section>
      <section><h2>Favicon and Windows icon sizes</h2>
        <div class="icons">${[...faviconFrames, ...appFrames.slice(0, 5)].map(({ size, png }) =>
          `<figure><img src="${data(png, "png")}" alt="${size} pixel icon" width="${size}" height="${size}"><figcaption>${size}</figcaption></figure>`).join("")}</div>
        <div class="row three portable">${sample("Application", data(app192, "png"))}${sample("Touch icon", data(apple180, "png"))}${sample("Windows 256", data(appFrames.at(-1).png, "png"))}</div>
      </section>
    </div>
  </div></html>`;
  await shoot(contact, { width: 1600, height: 1420 }, join(kit, "contact-sheet.png"));
}
