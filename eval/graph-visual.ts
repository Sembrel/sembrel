/**
 * Drives the production graph in a real browser and captures what a person would see. Headed with --headed.
 *   node eval/graph-visual.ts "http://127.0.0.1:3100/?w=<workspace>&v=graph" --local --out dir --steps "shot:overview;zoom:0.4;shot:close"
 * Options: --size 1440x900 (default), --mobile, --light, --headed, --geometry (assert edges, rows and marker paint), --prefix name, --eval "js" (evaluated after the steps; result in the report). Steps run in order, separated by ";":
 *   shot:name            screenshot to <out>/<prefix>-<name>.png and print readability measurements
 *   zoom:z               wheel-zoom about the canvas centre until the camera is at zoom z
 *   burst:n,delta        send n pinch (ctrl+wheel) zoom events with little time between them
 *   wheel:n,delta        send n plain mouse-wheel events, as an ordinary mouse does
 *   pan:dx,dy            mouse-drag the map by (dx, dy) pixels
 *   area:Name            double-click the area card or open area with that name (exploring it)
 *   click:Name           click the area card or concept whose label starts with Name
 *   search:text          type in the concept finder and press Enter on the first match
 *   key:k                press a key, for example [ or ] for history, 0 to fit
 *   theme:light|dark     set the theme
 *   press:selector       click the centre of the first element matching a CSS selector
 *   expect:selector      fail unless an element matches the CSS selector
 *   wait:ms              pause
 *   state:name           print the level, zoom, history position and selected item
 * --titles asserts persistent container headers after every shot and during bursts; --titles-report records the same
 * findings without failing (for capturing an older build). The report also lists the camera pose of every shot.
 * The report lists, per screenshot, the on-screen size of every visible area title (zoom-corrected) and whether it is clipped.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import assert from "node:assert/strict";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { launch } from "./cdp.ts";
import { checkGraphGeometry } from "./graph-geometry.ts";
import { checkGraphTitles } from "./graph-title-check.ts";

const args = process.argv.slice(2);
const flag = (name: string) => args.includes(name);
const value = (name: string, fallback?: string) => { const at = args.indexOf(name); return at >= 0 ? args[at + 1] : fallback; };
const skip = new Set(["--out", "--steps", "--size", "--prefix", "--eval"].flatMap(name => { const at = args.indexOf(name); return at >= 0 ? [at, at + 1] : []; }));
const url = args.find((arg, index) => !arg.startsWith("--") && !skip.has(index));
if (!url) throw new Error("Usage: node eval/graph-visual.ts <graph url> [--local] [--headed] [--size WxH] [--mobile] [--light] --out dir --steps \"...\"");
const out = value("--out", "graph-shots")!;
const prefix = value("--prefix", "graph")!;
const [width, height] = (value("--size", "1440x900")!).split("x").map(Number);
mkdirSync(out, { recursive: true });

const session = await launch({ headed: flag("--headed"), width, height, mobile: flag("--mobile") });
const { client, evaluate } = session;
const report: Record<string, unknown> = {};
const titles = flag("--titles") || flag("--titles-report"), strict = flag("--titles");
const camera = () => evaluate<{ x: number; y: number; zoom: number }>(`(() => {
  const m = new DOMMatrixReadOnly(getComputedStyle(document.querySelector('.react-flow__viewport')).transform);
  return { x: m.e, y: m.f, zoom: m.a }; })()`);
const canvasRect = () => evaluate<{ x: number; y: number; width: number; height: number }>(`(() => { const r = document.querySelector('.graph-canvas').getBoundingClientRect();
  return { x: r.x, y: r.y, width: r.width, height: r.height }; })()`);
const mouse = (type: string, x: number, y: number, extra: Record<string, unknown> = {}) =>
  client.send("Input.dispatchMouseEvent", { type, x, y, button: type === "mouseMoved" ? "none" : "left", buttons: type === "mouseReleased" || type === "mouseMoved" ? 0 : 1, clickCount: 1, ...extra });
const settle = async () => { await delay(450); };

async function zoomTo(target: number) {
  const rect = await canvasRect(), cx = rect.x + rect.width * 0.5, cy = rect.y + rect.height * 0.5;
  for (let attempt = 0; attempt < 90; attempt++) {
    const { zoom } = await camera();
    const ratio = Math.log(target / zoom);
    if (Math.abs(ratio) < 0.025) break;
    const delta = -Math.max(-60, Math.min(60, ratio / 0.004));
    await client.send("Input.dispatchMouseEvent", { type: "mouseWheel", x: cx, y: cy, deltaX: 0, deltaY: delta, modifiers: 2 });
    await delay(55);
  }
  await settle();
}

async function drag(dx: number, dy: number) {
  const rect = await canvasRect();
  const x = rect.x + rect.width * 0.5, y = rect.y + rect.height * 0.5;
  await mouse("mouseMoved", x, y);
  await mouse("mousePressed", x, y);
  for (let step = 1; step <= 24; step++) { await mouse("mouseMoved", x + dx * step / 24, y + dy * step / 24, { buttons: 1 }); await delay(16); }
  await mouse("mouseReleased", x + dx, y + dy);
  await settle();
}

/** Centre of the first element in the canvas whose label starts with `name`, scrolled into the visible canvas. */
const locate = (name: string) => evaluate<{ x: number; y: number } | null>(`(() => {
  const canvas = document.querySelector('.graph-canvas').getBoundingClientRect(), needle = ${JSON.stringify(name.toLowerCase())};
  const nodes = [...document.querySelectorAll('.react-flow__node')];
  for (const node of nodes) {
    const label = (node.querySelector('.area-head strong, .graph-label > span:last-child')?.textContent ?? '').trim().toLowerCase();
    if (!label.startsWith(needle)) continue;
    const head = node.querySelector('.area-head, .graph-label') ?? node, r = head.getBoundingClientRect();
    const x = r.x + Math.min(r.width / 2, 80), y = r.y + r.height / 2;
    if (x > canvas.x && x < canvas.right && y > canvas.y && y < canvas.bottom) return { x, y };
  }
  return null; })()`);

async function measure(name: string) {
  report[name] = await evaluate(`(() => {
    const canvas = document.querySelector('.graph-canvas'), box = canvas.getBoundingClientRect();
    const m = new DOMMatrixReadOnly(getComputedStyle(document.querySelector('.react-flow__viewport')).transform), zoom = m.a;
    const titles = [...document.querySelectorAll('.sema-area .area-head strong')].map(el => {
      const r = el.getBoundingClientRect();
      if (r.right < box.left || r.left > box.right || r.bottom < box.top || r.top > box.bottom || r.width === 0) return null;
      const head = el.closest('.area-head').getBoundingClientRect();
      return { name: el.textContent, px: Math.round(parseFloat(getComputedStyle(el).fontSize) * zoom * 10) / 10, clipped: el.scrollWidth > el.clientWidth + 1 || r.right > head.right + 1 };
    }).filter(Boolean);
    const sizes = titles.map(t => t.px).sort((a, b) => a - b);
    return { level: document.querySelector('.graph-level')?.textContent, zoom: Math.round(zoom * 1000) / 1000, titles: titles.length,
      titlePx: sizes.length ? { min: sizes[0], median: sizes[Math.floor(sizes.length / 2)], max: sizes[sizes.length - 1] } : null,
      clipped: titles.filter(t => t.clipped).map(t => t.name), nodes: document.querySelectorAll('.react-flow__node').length,
      edges: document.querySelectorAll('.react-flow__edge').length, elements: document.getElementsByTagName('*').length,
      theme: document.documentElement.dataset.theme ?? 'system', overflowX: document.documentElement.scrollWidth > innerWidth }; })()`);
}

try {
  if (flag("--local")) await session.signIn(new URL(url).origin);
  if (flag("--light")) await evaluate("try { localStorage.setItem('sema-theme', 'light'); } catch {} true");
  await client.send("Page.navigate", { url });
  for (let attempt = 0; attempt < 600; attempt++) {
    if (await evaluate<boolean>("Boolean(document.querySelector('.react-flow__node') && document.querySelector('.react-flow__viewport'))")) break;
    await delay(100);
  }
  await delay(1600);
  for (const step of (value("--steps", "shot:overview")!).split(";").map(item => item.trim()).filter(Boolean)) {
    const colon = step.indexOf(":"), kind = step.slice(0, colon), argument = step.slice(colon + 1);
    if (kind === "shot") {
      await measure(argument);
      const shot = await client.send<{ data: string }>("Page.captureScreenshot", { format: "png" });
      const png = Buffer.from(shot.data, "base64");
      writeFileSync(join(out, `${prefix}-${argument}.png`), png);
      if (flag("--geometry")) report[`geometry:${argument}`] = await checkGraphGeometry(evaluate, client, png);
      if (titles) report[`titles:${argument}`] = { ...await checkGraphTitles(evaluate, strict), camera: await camera() };
    } else if (kind === "zoom") await zoomTo(Number(argument));
    else if (kind === "burst" || kind === "wheel") {
      const [steps, deltaY] = argument.split(",").map(Number), rect = await canvasRect();
      for (let i = 0; i < steps; i++) {
        await client.send("Input.dispatchMouseEvent", { type: "mouseWheel", x: rect.x + rect.width / 2, y: rect.y + rect.height / 2,
          deltaX: 0, deltaY, modifiers: kind === "burst" ? 2 : 0 });
        if (titles && i % 3 === 2) {
          await delay(40);
          const check = await checkGraphTitles(evaluate, strict);
          if (check.errors.length) report[`titles:${kind}-${i}`] = check;
        }
      }
      await settle();
    }
    else if (kind === "pan") { const [dx, dy] = argument.split(",").map(Number); await drag(dx, dy); }
    else if (kind === "area" || kind === "click") {
      const at = await locate(argument);
      if (!at) { report[`missing:${argument}`] = true; continue; }
      await mouse("mouseMoved", at.x, at.y);
      // A double-click is two clicks, the second reporting a count of 2, as a real pointer sends it.
      for (let count = 1; count <= (kind === "area" ? 2 : 1); count++) {
        await mouse("mousePressed", at.x, at.y, { clickCount: count });
        await mouse("mouseReleased", at.x, at.y, { clickCount: count });
      }
      await delay(900);
    } else if (kind === "search") {
      await evaluate(`(() => { const i = document.querySelector('.graph-find input'); i.focus(); return true; })()`);
      await client.send("Input.insertText", { text: argument });
      await delay(700);
      await client.send("Input.dispatchKeyEvent", { type: "keyDown", key: "Enter", code: "Enter", windowsVirtualKeyCode: 13 });
      await client.send("Input.dispatchKeyEvent", { type: "keyUp", key: "Enter", code: "Enter", windowsVirtualKeyCode: 13 });
      await delay(1200);
    } else if (kind === "key") {
      await evaluate("document.activeElement?.blur?.(); true");
      await client.send("Input.dispatchKeyEvent", { type: "keyDown", key: argument, text: argument });
      await client.send("Input.dispatchKeyEvent", { type: "keyUp", key: argument });
      await delay(900);
    } else if (kind === "theme") {
      await evaluate(`document.documentElement.dataset.theme = ${JSON.stringify(argument)}; true`);
      await delay(300);
    } else if (kind === "press") {
      const at = await evaluate<{ x: number; y: number } | null>(`(() => { const el = document.querySelector(${JSON.stringify(argument)}); if (!el) return null;
        const r = el.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; })()`);
      if (!at) { report[`missing:${argument}`] = true; continue; }
      await mouse("mouseMoved", at.x, at.y); await mouse("mousePressed", at.x, at.y); await mouse("mouseReleased", at.x, at.y);
      await delay(900);
    } else if (kind === "wait") await delay(Number(argument));
    else if (kind === "expect") assert.ok(await evaluate(`Boolean(document.querySelector(${JSON.stringify(argument)}))`), `Missing ${argument}`);
    else if (kind === "state") {
      report[`state:${argument}`] = await evaluate(`({ level: document.querySelector('.graph-level')?.textContent,
        zoom: new DOMMatrixReadOnly(getComputedStyle(document.querySelector('.react-flow__viewport')).transform).a,
        url: location.pathname + location.search, history: history.length,
        inspector: document.querySelector('.graph-inspector h2, .graph-inspector strong')?.textContent ?? null,
        selected: document.querySelector('.react-flow__node.is-selected, .react-flow__node.selected')?.getAttribute('data-id') ?? null })`);
    } else throw new Error(`Unknown step: ${step}`);
  }
  const probe = value("--eval");
  if (probe) report.eval = await evaluate(probe);
  console.log(JSON.stringify(report, null, 2));
} finally { session.close(); }
