import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../../", import.meta.url));
const tools = createRequire(resolve(process.argv[2] ?? ".", "package.json"));
const { chromium } = tools("playwright");
const asset = path => readFileSync(resolve(root, path));
const font = file => asset("app/fonts/" + file).toString("base64");
const inter = font("inter-latin-opsz.woff2");
const mono = font("jetbrains-mono-latin-wght.woff2");
const mark = asset("public/brand/sembrel-symbol.svg");
const themes = {
  dark: { bg: "#151516", ink: "#f2f2f3", secondary: "#b4b4bc", mark: "#242426", line: "#414146", accent: "#90e3c2" },
  light: { bg: "#f3f3f4", ink: "#151516", secondary: "#4a4a52", mark: "#e6e6e9", line: "#c5c5c9", accent: "#20664e" },
};

const architecture = [
  ["Source providers", "Live files · Git snapshots · ZIPs · GitHub"],
  ["Index and synchronize", "Streaming local jobs · GitHub sync worker"],
  ["Persist the knowledge model", "SQLite · approved intent · revision evidence"],
  ["Retrieve task context", "Structural ranking · optional hybrid embeddings"],
  ["Serve project knowledge", "<code>MCP</code> · <code>CLI</code> · Web application"],
  ["Use it in development", "Developers and coding agents"],
];
const loop = [
  ["Retrieve context", "<code>get_task_context</code>"],
  ["Modify the software", "The agent works in the project"],
  ["Observe the change", "Indexing refreshes source evidence"],
  ["Propose knowledge", "The agent cites the indexed source"],
  ["Review the proposal", "A person decides what to approve"],
  ["Carry the knowledge forward", "Later agents can retrieve approved context"],
];

const common = colors => `<meta charset="utf-8"><style>
  @font-face{font-family:Inter;src:url(data:font/woff2;base64,${inter});font-weight:100 900}
  @font-face{font-family:Mono;src:url(data:font/woff2;base64,${mono});font-weight:100 900}
  *{box-sizing:border-box}
  body{margin:0;background:${colors.bg};color:${colors.ink};font-family:Inter,sans-serif}
  code{font-family:Mono,monospace}
</style>`;

function hero(theme, colors) {
  const lockup = asset("public/brand/sembrel-lockup-on-" + theme + ".svg");
  return `${common(colors)}<style>
    body{overflow:hidden}
    .watermark{position:absolute;width:600px;height:600px;right:-126px;top:-113px;color:${colors.mark}}
    .watermark svg{width:100%;height:100%}
    main{position:relative;padding:37px 52px}
    header svg{height:29px;width:auto;display:block}
    h1{font-size:65px;font-weight:620;letter-spacing:-.047em;line-height:.99;margin:45px 0 20px;font-variation-settings:"opsz" 32}
    p{color:${colors.secondary};font-size:25px;line-height:1.22;margin:0;font-variation-settings:"opsz" 24}
  </style><div class="watermark">${mark}</div><main><header>${lockup}</header>
  <h1>Read between<br>the lines of code.</h1>
  <p>The free and open-source knowledge layer<br>for agentic software development.</p></main>`;
}

function diagram(entries, colors, cycle = false) {
  return `${common(colors)}<style>
    main{padding:23px 35px}
    ol{list-style:none;margin:0;padding:0}
    li{display:grid;grid-template-columns:43% 57%;align-items:center;min-height:56px;
      border-bottom:1px solid ${colors.line};position:relative;padding-left:47px}
    li:last-child{border-bottom:0}
    li::before{content:"↓";font-size:25px;position:absolute;left:8px;top:-15px;color:${colors.accent}}
    li:first-child::before{content:"●";font-size:13px;top:20px;left:10px}
    strong{font-weight:620;font-size:26px;letter-spacing:-.027em}
    span{font-size:24px;line-height:1.16;color:${colors.secondary}}
    p{font-size:22px;margin:4px 0 0 47px;color:${colors.accent}}
  </style><main><ol>${entries.map(([title, detail]) => `<li><strong>${title}</strong><span>${detail}</span></li>`).join("")}</ol>
  ${cycle ? "<p>↻ &nbsp; The next session starts from the updated model.</p>" : ""}</main>`;
}

const browser = await chromium.launch({ channel: process.env.SEMBREL_README_BROWSER ?? "msedge" });
try {
  const page = await browser.newPage({ viewport: { width: 960, height: 370 } });
  for (const [theme, colors] of Object.entries(themes)) {
    const images = [
      ["hero", hero(theme, colors), 370],
      ["architecture", diagram(architecture, colors), 382],
      ["knowledge-loop", diagram(loop, colors, true), 414],
    ];
    for (const [name, html, height] of images) {
      await page.setViewportSize({ width: 960, height });
      await page.setContent(html);
      await page.evaluate(() => document.fonts.ready);
      await page.screenshot({ path: resolve(root, "design/readme", name + "-" + theme + ".png") });
    }
  }
} finally {
  await browser.close();
}
