/**
 * Drives the production graph in a real browser and captures what a person would see. Headed with --headed.
 *   node eval/graph-visual.ts "http://127.0.0.1:3100/?w=<workspace>&v=graph" --local --out dir --steps "shot:overview;zoom:0.4;shot:close"
 * Options: --size 1440x900 (default), --mobile, --light, --headed, --geometry (assert the drawn geometry), --prefix name, --eval "js" (evaluated after the steps; result in the report). Steps run in order, separated by ";":
 *   shot:name            screenshot to <out>/<prefix>-<name>.png and print readability measurements
 *   zoom:z               wheel-zoom about the canvas centre until the camera is at zoom z
 *   burst:n,delta        send n pinch (ctrl+wheel) zoom events with little time between them
 *   wheel:n,delta        send n plain mouse-wheel events, as an ordinary mouse does
 *   pan:dx,dy            mouse-drag the map by (dx, dy) pixels
 *   area:Name            double-click the node whose name starts with Name (opens a container, or a concept's dependencies)
 *   click:Name           click (select) the node whose name starts with Name
 *   search:text          type in the concept finder and press Enter on the first match
 *   key:k                press a key, for example [ or ] for history, 0 to fit
 *   theme:light|dark     set the theme
 *   press:selector       click the centre of the first element matching a CSS selector
 *   expect:selector      fail unless an element matches the CSS selector
 *   wait:ms              pause
 *   state:name           print the scope, zoom, history position and selected item
 * The report lists, per screenshot, the on-screen size of node names (zoom-corrected) and whether any is clipped. --geometry
 * fails a shot when drawn nodes overlap, or an edge does not start on its source and end on its target.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import assert from "node:assert/strict";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { launch } from "./cdp.ts";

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
const camera = () => evaluate<{ x: number; y: number; zoom: number }>(`(() => {
  const m = new DOMMatrixReadOnly(getComputedStyle(document.querySelector('.x-world')).transform);
  return { x: m.e, y: m.f, zoom: m.a }; })()`);
const canvasRect = () => evaluate<{ x: number; y: number; width: number; height: number }>(`(() => { const r = document.querySelector('.x-viewport').getBoundingClientRect();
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

/** Centre of the first node whose name starts with `name`, if it is inside the visible canvas. */
const locate = (name: string) => evaluate<{ x: number; y: number } | null>(`(() => {
  const canvas = document.querySelector('.x-viewport').getBoundingClientRect(), needle = ${JSON.stringify(name.toLowerCase())};
  for (const node of document.querySelectorAll('.x-world .x-node')) {
    if (!(node.querySelector('.x-name')?.textContent ?? '').trim().toLowerCase().startsWith(needle)) continue;
    const r = node.getBoundingClientRect(), x = r.x + Math.min(r.width / 2, 80), y = r.y + r.height / 2;
    if (x > canvas.x && x < canvas.right && y > canvas.y && y < canvas.bottom) return { x, y };
  }
  return null; })()`);

async function measure(name: string) {
  report[name] = await evaluate(`(() => {
    const box = document.querySelector('.x-viewport')?.getBoundingClientRect();
    const world = document.querySelector('.x-world'), zoom = world ? new DOMMatrixReadOnly(getComputedStyle(world).transform).a : 0;
    const names = box ? [...document.querySelectorAll('.x-world .x-name')].map(el => {
      const r = el.getBoundingClientRect();
      if (r.right < box.left || r.left > box.right || r.bottom < box.top || r.top > box.bottom || r.width === 0) return null;
      return { name: el.textContent, px: Math.round(parseFloat(getComputedStyle(el).fontSize) * zoom * 10) / 10, clipped: el.scrollWidth > el.clientWidth + 1 };
    }).filter(Boolean) : [];
    const sizes = names.map(t => t.px).sort((a, b) => a - b);
    return { scope: [...document.querySelectorAll('.x-crumbs li')].map(li => li.textContent).join(' / ') || document.querySelector('.x-focus-name')?.textContent,
      perspective: document.querySelector('.x-perspectives [aria-selected="true"]')?.textContent, zoom: Math.round(zoom * 1000) / 1000, visible: names.length,
      namePx: sizes.length ? { min: sizes[0], median: sizes[Math.floor(sizes.length / 2)], max: sizes[sizes.length - 1] } : null,
      clipped: names.filter(t => t.clipped).length, nodes: document.querySelectorAll('.x-world .x-node').length,
      edges: document.querySelectorAll('.x-world .x-edge').length, elements: document.getElementsByTagName('*').length,
      theme: document.documentElement.dataset.theme ?? 'system', overflowX: document.documentElement.scrollWidth > innerWidth }; })()`);
}

/** Drawn geometry, read back from the DOM in world coordinates: overlaps and edge endpoints. */
const geometry = () => evaluate<{ nodes: number; edges: number; overlaps: string[]; endpoints: string[] }>(`(() => {
  const nodes = [...document.querySelectorAll('.x-world .x-node')].map(el => ({ id: el.dataset.id, x: el.offsetLeft, y: el.offsetTop, w: el.offsetWidth, h: el.offsetHeight }));
  const byId = new Map(nodes.map(n => [n.id, n])), overlaps = [], endpoints = [];
  for (let i = 0; i < nodes.length; i++) for (let j = i + 1; j < nodes.length; j++) {
    const a = nodes[i], b = nodes[j];
    if (a.x < b.x + b.w - 0.5 && b.x < a.x + a.w - 0.5 && a.y < b.y + b.h - 0.5 && b.y < a.y + a.h - 0.5) overlaps.push(a.id + ' ' + b.id);
  }
  const near = (p, n) => n && p.x >= n.x - 1 && p.x <= n.x + n.w + 1 && p.y >= n.y - 1 && p.y <= n.y + n.h + 1;
  const lines = [...document.querySelectorAll('.x-world .x-edge-line')];
  for (const line of lines) {
    const group = line.closest('.x-edge'), from = group?.dataset.from, to = group?.dataset.to, length = line.getTotalLength();
    // The arrowhead tip sits on the target; the line ends where the marker starts.
    if (!near(line.getPointAtLength(0), byId.get(from)) || !near(line.getPointAtLength(length), byId.get(to))) endpoints.push(from + ' -> ' + to);
  }
  return { nodes: nodes.length, edges: lines.length, overlaps, endpoints }; })()`);

try {
  if (flag("--local")) await session.signIn(new URL(url).origin);
  if (flag("--light")) await evaluate("try { localStorage.setItem('sema-theme', 'light'); } catch {} true");
  await client.send("Page.navigate", { url });
  for (let attempt = 0; attempt < 600; attempt++) {
    if (await evaluate<boolean>("Boolean(document.querySelector('.x-world .x-node'))")) break;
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
      if (flag("--geometry")) {
        const found = await geometry();
        report[`geometry:${argument}`] = found;
        assert.deepEqual([found.overlaps, found.endpoints], [[], []], `Geometry problems in ${argument}`);
      }
    } else if (kind === "zoom") await zoomTo(Number(argument));
    else if (kind === "burst" || kind === "wheel") {
      const [steps, deltaY] = argument.split(",").map(Number), rect = await canvasRect();
      for (let i = 0; i < steps; i++) {
        await client.send("Input.dispatchMouseEvent", { type: "mouseWheel", x: rect.x + rect.width / 2, y: rect.y + rect.height / 2,
          deltaX: 0, deltaY, modifiers: kind === "burst" ? 2 : 0 });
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
      await evaluate(`(() => { const i = document.querySelector('.x-find input'); i.focus(); return true; })()`);
      await client.send("Input.insertText", { text: argument });
      await delay(700);
      await client.send("Input.dispatchKeyEvent", { type: "keyDown", key: "Enter", code: "Enter", windowsVirtualKeyCode: 13 });
      await client.send("Input.dispatchKeyEvent", { type: "keyUp", key: "Enter", code: "Enter", windowsVirtualKeyCode: 13 });
      await delay(1200);
    } else if (kind === "key") {
      await evaluate("document.activeElement?.blur?.(); true");
      // Only printable keys carry text; named keys such as Enter or Escape are sent with their virtual key code.
      const named: Record<string, number> = { Enter: 13, Escape: 27, Backspace: 8, ArrowLeft: 37, ArrowUp: 38, ArrowRight: 39, ArrowDown: 40 };
      await client.send("Input.dispatchKeyEvent", argument.length === 1 ? { type: "keyDown", key: argument, text: argument }
        : { type: "keyDown", key: argument, code: argument, windowsVirtualKeyCode: named[argument] ?? 0 });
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
      report[`state:${argument}`] = await evaluate(`({ scope: document.querySelector('.x-crumb.is-current')?.textContent ?? null,
        perspective: document.querySelector('.x-perspectives [aria-selected="true"]')?.textContent,
        zoom: document.querySelector('.x-world') ? new DOMMatrixReadOnly(getComputedStyle(document.querySelector('.x-world')).transform).a : null,
        url: location.pathname + location.search, history: history.length,
        inspector: document.querySelector('.x-inspector .x-heading')?.textContent ?? null,
        selected: document.querySelector('.x-node.is-selected')?.getAttribute('data-id') ?? null })`);
    } else throw new Error(`Unknown step: ${step}`);
  }
  const probe = value("--eval");
  if (probe) report.eval = await evaluate(probe);
  console.log(JSON.stringify(report, null, 2));
} finally { session.close(); }
