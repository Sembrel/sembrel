/**
 * Graph interaction benchmark, driven over the Chrome DevTools Protocol with no extra dependencies.
 *   npm run build && npm start                      (in another terminal)
 *   node eval/graph-interaction.ts "http://127.0.0.1:3000/?w=<workspace>&v=graph" [--local] [--headed] [--trace] [--label before]
 * --local signs in with the installation key beside the selected database without printing it.
 * Set CHROME to the browser executable when it is not in a standard location. Prints one JSON report; --trace also
 * writes a DevTools performance trace (open it in the Performance panel). Tracing adds overhead, so take timings from a
 * run without --trace and use the traced run for attribution.
 *
 * Scenarios: idle, the same drag over the scope bar (input and harness cost without a camera), mouse drag pans (out, back,
 * repeated), trackpad pan, smooth pinch zoom, a stress zoom from fit to the maximum and back in under a second, selection,
 * opening a scope, history back, and search feedback.
 * Input is paced at 60 Hz; each dispatch's round trip is reported so harness overhead is visible rather than folded into the
 * frame numbers. Scenarios drop user-timing marks (sema:start:<name>) so traces can be windowed.
 * Experiments: --css "<rules>" injects a stylesheet after load, --only a,b runs the scenarios whose names contain a or b,
 * and --gpu adds the gpu, viz and cc categories to --trace.
 */
import { databasePath } from "../core/store.ts";
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { waitForDebugPort } from "./cdp.ts";

const args = process.argv.slice(2);
const labelAt = args.indexOf("--label");
const label = labelAt >= 0 ? args[labelAt + 1] : "run";
const screenAt = args.indexOf("--screens");
const screenDir = screenAt >= 0 ? args[screenAt + 1] : undefined;
const cssAt = args.indexOf("--css");
const injectedCss = cssAt >= 0 ? args[cssAt + 1] : undefined;
const onlyAt = args.indexOf("--only");
const only = onlyAt >= 0 ? args[onlyAt + 1].split(",") : undefined;
const valueIndexes = [labelAt, screenAt, cssAt, onlyAt].filter(index => index >= 0).map(index => index + 1);
const url = args.find((arg, index) => !arg.startsWith("--") && !valueIndexes.includes(index));
if (!url) throw new Error("Usage: node eval/graph-interaction.ts <graph url> [--local] [--headed] [--trace] [--screens dir] [--label name]");
if (screenDir) mkdirSync(screenDir, { recursive: true });

const chrome = [process.env.CHROME, "C:/Program Files/Google/Chrome/Application/chrome.exe",
  "C:/Program Files (x86)/Google/Chrome/Application/chrome.exe", `${process.env.LOCALAPPDATA}/Google/Chrome/Application/chrome.exe`,
  "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe", "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  "/usr/bin/google-chrome", "/usr/bin/chromium"].find(path => path && existsSync(path));
if (!chrome) throw new Error("Chrome was not found. Set CHROME to its executable.");

type Message = { id?: number; method?: string; params?: Record<string, unknown>; result?: unknown; error?: { message: string } };

class Cdp {
  private next = 0;
  private waiting = new Map<number, { resolve: (value: unknown) => void; reject: (error: Error) => void }>();
  private listeners = new Map<string, ((params: Record<string, unknown>) => void)[]>();
  private socket: WebSocket;
  constructor(socket: WebSocket) {
    this.socket = socket;
    socket.addEventListener("message", event => {
      const message = JSON.parse(String(event.data)) as Message;
      if (message.id !== undefined) {
        const waiter = this.waiting.get(message.id);
        this.waiting.delete(message.id);
        if (message.error) waiter?.reject(new Error(message.error.message)); else waiter?.resolve(message.result);
      } else if (message.method) for (const listener of this.listeners.get(message.method) ?? []) listener(message.params ?? {});
    });
  }
  static async open(address: string) {
    const socket = new WebSocket(address);
    await new Promise<void>((resolve, reject) => {
      socket.addEventListener("open", () => resolve(), { once: true });
      socket.addEventListener("error", () => reject(new Error(`Could not connect to ${address}`)), { once: true });
    });
    return new Cdp(socket);
  }
  send<T = Record<string, unknown>>(method: string, params: Record<string, unknown> = {}) {
    const id = ++this.next;
    this.socket.send(JSON.stringify({ id, method, params }));
    return new Promise<T>((resolve, reject) => this.waiting.set(id, { resolve: value => resolve(value as T), reject }));
  }
  on(method: string, listener: (params: Record<string, unknown>) => void) {
    this.listeners.set(method, [...this.listeners.get(method) ?? [], listener]);
  }
  close() { this.socket.close(); }
}

const profile = mkdtempSync(join(tmpdir(), "sembrel-graph-bench-"));
const browser = spawn(chrome, [...args.includes("--headed") ? [] : ["--headless=new"], "--remote-debugging-port=0",
  `--user-data-dir=${profile}`, "--window-size=1440,900", "--no-first-run", "--no-default-browser-check", "--hide-scrollbars",
  "about:blank"], { stdio: "ignore" });

const percentile = (values: number[], p: number) => {
  if (!values.length) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * p))];
};
const round = (value: number) => Math.round(value * 10) / 10;

/* Installed in the page: animation-frame timestamps, long animation frames with script attribution and forced
 * style/layout, and DOM mutations inside the graph (excluding the viewport's own transform). */
const probe = `window.__graphProbe ??= (() => {
  const state = { frames: [], loaf: [], mutations: 0, levels: 0, running: false, frameId: 0 };
  const tick = now => { if (!state.running) return; state.frames.push(now); state.frameId = requestAnimationFrame(tick); };
  try {
    new PerformanceObserver(list => { if (state.running) for (const e of list.getEntries()) state.loaf.push({
      duration: e.duration, blocking: e.blockingDuration, style: e.styleAndLayoutStart ? e.startTime + e.duration - e.styleAndLayoutStart : 0,
      scripts: e.scripts.map(s => ({ name: (s.sourceFunctionName || "anonymous") + " " + (s.invoker || "") + " " + (s.sourceURL || "").split("/").pop(),
        duration: s.duration, forced: s.forcedStyleAndLayoutDuration })) }); }).observe({ type: "long-animation-frame" });
  } catch {}
  // The camera writes only the world's transform and its moving flag; anything else that changes in the graph is a render.
  const frame = document.querySelector(".x-viewport");
  new MutationObserver(records => { if (state.running) state.mutations += records.filter(r => !r.target.classList?.contains("x-world")).length; })
    .observe(frame, { subtree: true, childList: true, attributes: true, characterData: true });
  new MutationObserver(() => { if (state.running) state.levels++; })
    .observe(document.querySelector(".x-context"), { subtree: true, childList: true, characterData: true });
  return {
    start() { cancelAnimationFrame(state.frameId); Object.assign(state, { frames: [], loaf: [], mutations: 0, levels: 0, running: true }); state.frameId = requestAnimationFrame(tick); },
    stop() { state.running = false; cancelAnimationFrame(state.frameId); return { frames: state.frames, loaf: state.loaf, mutations: state.mutations, levels: state.levels,
      level: document.querySelector(".x-crumb.is-current")?.textContent, nodes: document.querySelectorAll(".x-world .x-node").length,
      edges: document.querySelectorAll(".x-world .x-edge").length, elements: document.getElementsByTagName("*").length }; },
  };
})(); true`;

type Sample = { frames: number[]; loaf: { duration: number; blocking: number; style: number; scripts: { name: string; duration: number; forced: number }[] }[];
  mutations: number; levels: number; level?: string; nodes: number; edges: number; elements: number };

let cdp: Cdp | undefined;
try {
  const port = await waitForDebugPort(profile);
  const targets = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json() as { type: string; webSocketDebuggerUrl: string }[];
  const page = targets.find(target => target.type === "page");
  if (!page) throw new Error("No page target.");
  const client = cdp = await Cdp.open(page.webSocketDebuggerUrl);

  const evaluate = async <T,>(expression: string) => {
    const reply = await client.send<{ result: { value?: T }; exceptionDetails?: { text: string; exception?: { description?: string } } }>(
      "Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true });
    if (reply.exceptionDetails) throw new Error(reply.exceptionDetails.exception?.description ?? reply.exceptionDetails.text);
    return reply.result.value as T;
  };
  const requests: { id: string; at: number; action: string; bytes: number }[] = [];
  client.on("Network.requestWillBeSent", params => {
    const request = params.request as { url: string; postData?: string };
    let action = new URL(request.url).pathname;
    try { const body = JSON.parse(request.postData ?? "{}") as { action?: string; query?: { kind?: string } }; if (body.action) action = [body.action, body.query?.kind].filter(Boolean).join(":"); } catch { /* not JSON */ }
    requests.push({ id: String(params.requestId), at: performance.now(), action, bytes: 0 });
  });
  client.on("Network.loadingFinished", params => {
    const request = requests.find(item => item.id === params.requestId);
    if (request) request.bytes = Number(params.encodedDataLength);
  });
  const trace: unknown[] = [];
  client.on("Tracing.dataCollected", params => { trace.push(...params.value as unknown[]); });

  await Promise.all(["Page.enable", "Runtime.enable", "Network.enable", "Performance.enable"].map(method => client.send(method)));
  await client.send("Emulation.setDeviceMetricsOverride", { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
  const version = await client.send<{ product: string }>("Browser.getVersion");
  if (args.includes("--local")) {
    const key = readFileSync(`${databasePath()}.key`, "utf8").trim();
    await client.send("Page.navigate", { url: new URL(url).origin });
    await delay(250);
    const login = await evaluate<{ ok?: boolean; error?: string }>(`fetch('/api/workspace', { method: 'POST',
      headers: { 'content-type': 'application/json' }, body: ${JSON.stringify(JSON.stringify({ action: "login", key }))} })
      .then(async response => ({ ok: response.ok, error: response.ok ? undefined : await response.text() }))`);
    if (!login?.ok) throw new Error(`Local sign-in failed: ${login?.error ?? "no response"}`);
  }
  const loadStarted = performance.now();
  await client.send("Page.navigate", { url });
  for (let attempt = 0; attempt < 600; attempt++) {
    if (await evaluate<boolean>("Boolean(document.querySelector('.x-world .x-node'))")) break;
    await delay(100);
  }
  const firstNode = performance.now() - loadStarted;
  await delay(1500);
  if (injectedCss) await evaluate(`(() => { const style = document.createElement('style'); style.textContent = ${JSON.stringify(injectedCss)}; document.head.append(style); return true; })()`);
  await evaluate(probe);
  const canvas = await evaluate<{ x: number; y: number; width: number; height: number }>(
    "(() => { const r = document.querySelector('.x-viewport').getBoundingClientRect(); return { x: r.x, y: r.y, width: r.width, height: r.height }; })()");
  // The empty right half of the scope bar: no camera and no control under the pointer.
  const caption = await evaluate<{ x: number; y: number; width: number }>(
    "(() => { const r = document.querySelector('.x-context').getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2, width: r.width / 2 - 200 }; })()");
  const centre = { x: canvas.x + canvas.width * 0.45, y: canvas.y + canvas.height * 0.5 };

  const metrics = async () => Object.fromEntries((await client.send<{ metrics: { name: string; value: number }[] }>("Performance.getMetrics")).metrics
    .map(metric => [metric.name, metric.value]));
  const mouse = (type: string, x: number, y: number, buttons = 1) =>
    client.send("Input.dispatchMouseEvent", { type, x, y, button: type === "mouseMoved" && !buttons ? "none" : "left", buttons, clickCount: type === "mouseMoved" ? 0 : 1 });
  const wheel = (x: number, y: number, deltaX: number, deltaY: number, modifiers = 0) => client.send("Input.dispatchMouseEvent", { type: "mouseWheel", x, y, deltaX, deltaY, modifiers });
  /** Dispatches on a fixed 60 Hz schedule and records each round trip, so slow acknowledgements show up as harness cost. */
  const paced = async (steps: number, step: (index: number) => Promise<unknown>) => {
    const latencies: number[] = [], started = performance.now();
    for (let index = 0; index < steps; index++) {
      const wait = started + index * 1000 / 60 - performance.now();
      if (wait > 0) await delay(wait);
      const sent = performance.now();
      await step(index);
      latencies.push(performance.now() - sent);
    }
    return latencies;
  };

  const results: Record<string, unknown> = {};
  const capture = async (name: string) => {
    if (!screenDir) return;
    const shot = await client.send<{ data: string }>("Page.captureScreenshot", { format: "png" });
    writeFileSync(join(screenDir, `${label}-${name.replace(/[^a-z0-9]+/gi, "-")}.png`), Buffer.from(shot.data, "base64"));
  };
  /** Back to the fitted map, so a scenario never starts with the content panned out of view by an earlier one. */
  const refit = new Set(["pan drag", "trackpad pan", "smooth zoom (pinch)", "zoom across levels", "select", "open scope"]);
  const resetCamera = async () => {
    await evaluate("document.querySelector('.x-controls button[aria-label=\"Fit view\"]')?.click(); true");
    await delay(600);
  };
  const measure = async (name: string, run: () => Promise<number[] | void>) => {
    if (only && !only.some(item => name.includes(item))) return;
    if (refit.has(name)) await resetCamera();
    const before = await metrics(), requestStart = requests.length;
    await evaluate(`window.__graphProbe.start(); performance.mark(${JSON.stringify(`sema:start:${name}`)}); true`);
    const started = performance.now();
    const ran = await run();
    const latencies = Array.isArray(ran) ? ran : [];
    await delay(120);
    const elapsed = performance.now() - started;
    await evaluate(`performance.mark(${JSON.stringify(`sema:end:${name}`)}); true`);
    const sample = await evaluate<Sample>("window.__graphProbe.stop()");
    const after = await metrics();
    const intervals = sample.frames.slice(1).map((frame, index) => frame - sample.frames[index]);
    const span = sample.frames.length > 1 ? sample.frames[sample.frames.length - 1] - sample.frames[0] : 0;
    const scripts = new Map<string, number>();
    for (const frame of sample.loaf) for (const script of frame.scripts) scripts.set(script.name, (scripts.get(script.name) ?? 0) + script.duration);
    const delta = (key: string, scale = 1000) => round(((after[key] ?? 0) - (before[key] ?? 0)) * scale);
    const sent = requests.slice(requestStart);
    results[name] = {
      ms: Math.round(elapsed), fps: span ? round((sample.frames.length - 1) / (span / 1000)) : 0,
      frame: { p50: round(percentile(intervals, 0.5)), p95: round(percentile(intervals, 0.95)), max: round(Math.max(0, ...intervals)),
        over20ms: intervals.filter(value => value > 20).length, count: intervals.length },
      mainThread: { taskMs: delta("TaskDuration"), scriptMs: delta("ScriptDuration"), styleMs: delta("RecalcStyleDuration"), layoutMs: delta("LayoutDuration"),
        styleCount: delta("RecalcStyleCount", 1), layoutCount: delta("LayoutCount", 1), heapMiB: round((after.JSHeapUsedSize ?? 0) / 1048576),
        heapDeltaMiB: round(((after.JSHeapUsedSize ?? 0) - (before.JSHeapUsedSize ?? 0)) / 1048576) },
      longFrames: { count: sample.loaf.length, blockingMs: round(sample.loaf.reduce((sum, frame) => sum + frame.blocking, 0)),
        forcedStyleLayoutMs: round(sample.loaf.reduce((sum, frame) => sum + frame.scripts.reduce((total, script) => total + script.forced, 0), 0)),
        topScripts: [...scripts].sort((a, b) => b[1] - a[1]).slice(0, 6).map(([script, ms]) => ({ script, ms: round(ms) })) },
      graphDomMutations: sample.mutations, levelChanges: sample.levels, level: sample.level, drawn: { nodes: sample.nodes, edges: sample.edges, elements: sample.elements },
      requests: { count: sent.length, kiB: round(sent.reduce((sum, item) => sum + item.bytes, 0) / 1024), actions: [...new Set(sent.map(item => item.action))] },
      input: latencies.length ? { events: latencies.length, ackP50: round(percentile(latencies, 0.5)), ackP95: round(percentile(latencies, 0.95)) } : undefined,
    };
    await capture(name);
  };
  const drag = (from: { x: number; y: number }, dx: number, dy: number, steps: number) => async () => {
    await mouse("mouseMoved", from.x, from.y, 0);
    await mouse("mousePressed", from.x, from.y);
    const latencies = await paced(steps, index => mouse("mouseMoved", from.x + dx * (index + 1) / steps, from.y + dy * (index + 1) / steps));
    await mouse("mouseReleased", from.x + dx, from.y + dy, 0);
    return latencies;
  };

  if (args.includes("--trace")) await client.send("Tracing.start", { transferMode: "ReportEvents", categories: ["devtools.timeline",
    "disabled-by-default-devtools.timeline", "disabled-by-default-devtools.timeline.frame", "disabled-by-default-devtools.timeline.stack",
    "blink.user_timing", "v8.execute", "disabled-by-default-v8.cpu_profiler", "disabled-by-default-v8.gc", "latencyInfo", "loading",
    ...(args.includes("--gpu") ? ["gpu", "viz", "cc"] : [])].join(",") });

  await measure("idle", async () => { await delay(1000); });
  await measure("harness-only drag (caption)", drag({ x: caption.x + 40, y: caption.y }, Math.min(500, caption.width - 80), 0, 120));
  await measure("pan drag", async () => [...await drag(centre, -canvas.width * 0.5, 0, 60)(), ...await drag(centre, 0, -canvas.height * 0.5, 60)()]);
  await measure("pan drag back", async () => [...await drag({ x: centre.x - canvas.width * 0.5, y: centre.y - canvas.height * 0.5 }, canvas.width * 0.5, 0, 60)(),
    ...await drag({ x: centre.x, y: centre.y - canvas.height * 0.5 }, 0, canvas.height * 0.5, 60)()]);
  await measure("pan drag again", async () => [...await drag(centre, -canvas.width * 0.5, 0, 60)(), ...await drag(centre, 0, -canvas.height * 0.5, 60)()]);
  await measure("pan drag back again", async () => [...await drag({ x: centre.x - canvas.width * 0.5, y: centre.y - canvas.height * 0.5 }, canvas.width * 0.5, 0, 60)(),
    ...await drag({ x: centre.x, y: centre.y - canvas.height * 0.5 }, 0, canvas.height * 0.5, 60)()]);
  await measure("trackpad pan", () => paced(120, () => wheel(centre.x, centre.y, 9, 4)));
  // Pinch-style zoom: ctrl+wheel with small deltas, about 4% per frame, so the level crossings spread over about 1.7 s each way.
  await measure("smooth zoom (pinch)", () => paced(200, index => wheel(centre.x, centre.y, 0, index < 100 ? -10 : 10, 2)));
  await measure("zoom across levels", () => paced(48, async index => {
    await wheel(centre.x, centre.y, 0, index < 24 ? -100 : 100);
    if (index === 11 || index === 23) await capture(index === 11 ? "concepts" : "details");
  }));
  // The pan layer hint must be gone once the camera rests, or Chrome keeps a stale raster scale and softens text.
  await delay(400);
  results.rest = await evaluate("(() => { const v = document.querySelector('.x-world'); return { moving: v.dataset.moving ?? null, willChange: getComputedStyle(v).willChange }; })()");
  await capture("rest");
  await measure("select", async () => {
    const target = await evaluate<{ x: number; y: number } | null>(`(() => {
      const canvas = document.querySelector('.x-viewport').getBoundingClientRect();
      for (const node of document.querySelectorAll('.x-world .x-node')) {
        const r = node.getBoundingClientRect(), x = r.x + Math.min(r.width / 2, 24), y = r.y + Math.min(r.height / 2, 16);
        if (x > canvas.x + 60 && x < canvas.right - 20 && y > canvas.y + 20 && y < canvas.bottom - 20 && document.elementFromPoint(x, y)?.closest('.x-node') === node) return { x, y };
      }
      return null; })()`);
    if (!target) return;
    await evaluate("window.__selectStart = 0; document.addEventListener('pointerdown', () => { window.__selectStart = performance.now(); }, { once: true, capture: true }); true");
    await mouse("mouseMoved", target.x, target.y, 0);
    await mouse("mousePressed", target.x, target.y);
    await mouse("mouseReleased", target.x, target.y, 0);
    results.selectionMs = await evaluate<number>(`new Promise(resolve => { const check = () => document.querySelector('.x-world .x-node.is-selected')
      ? requestAnimationFrame(() => requestAnimationFrame(() => resolve(Math.round(performance.now() - window.__selectStart)))) : requestAnimationFrame(check); check(); })`);
    // The inspector names the selection once its details arrive (a concept is read from the server; a container is local).
    results.inspectorMs = await evaluate<number>(`new Promise(resolve => { const started = performance.now(); const check = () => {
      const name = document.querySelector('.x-node.is-selected .x-name')?.textContent, heading = document.querySelector('.x-inspector .x-heading')?.textContent;
      if (name && heading === name) resolve(Math.round(performance.now() - window.__selectStart)); else if (performance.now() - started > 5000) resolve(-1); else requestAnimationFrame(check); }; check(); })`);
  });
  // Opening a container: double-click until the new scope is drawn (its crumb is current and its nodes are in the DOM).
  const waitFor = (condition: string, start: string) => evaluate<number>(`new Promise(resolve => { const began = performance.now(); const check = () =>
    (${condition}) ? requestAnimationFrame(() => requestAnimationFrame(() => resolve(Math.round(performance.now() - ${start})))) : performance.now() - began > 15000 ? resolve(-1) : requestAnimationFrame(check); check(); })`);
  const scopeTimes: number[] = [], backTimes: number[] = [], searchTimes: number[] = [], feedbackTimes: number[] = [];
  await measure("open scope", async () => {
    for (let round = 0; round < 4; round++) {
      const target = await evaluate<{ x: number; y: number; name: string } | null>(`(() => {
        const canvas = document.querySelector('.x-viewport').getBoundingClientRect();
        const nodes = [...document.querySelectorAll('.x-world .x-node:is(.area, .section, .block)')];
        for (const node of nodes.slice(${round})) { const r = node.getBoundingClientRect(), x = r.x + Math.min(r.width / 2, 24), y = r.y + Math.min(r.height / 2, 14);
          if (x > canvas.x && x < canvas.right && y > canvas.y && y < canvas.bottom && document.elementFromPoint(x, y)?.closest('.x-node') === node) return { x, y, name: node.querySelector('.x-name').textContent }; }
        return null; })()`);
      if (!target) break;
      await evaluate("window.__openStart = 0; document.addEventListener('pointerdown', () => { window.__openStart = performance.now(); }, { once: true, capture: true }); true");
      await mouse("mouseMoved", target.x, target.y, 0);
      for (const count of [1, 2]) {
        await client.send("Input.dispatchMouseEvent", { type: "mousePressed", x: target.x, y: target.y, button: "left", buttons: 1, clickCount: count });
        await client.send("Input.dispatchMouseEvent", { type: "mouseReleased", x: target.x, y: target.y, button: "left", buttons: 0, clickCount: count });
      }
      scopeTimes.push(await waitFor(`document.querySelector('.x-crumb.is-current')?.textContent === ${JSON.stringify(target.name)} && !document.querySelector('.x-viewport.is-loading') && document.querySelector('.x-world .x-node')`, "window.__openStart"));
      await delay(300);
      const before = await evaluate<string>("document.querySelector('.x-crumb.is-current')?.textContent ?? ''");
      await evaluate("window.__backStart = performance.now(); true");
      await client.send("Input.dispatchKeyEvent", { type: "keyDown", key: "[", text: "[" });
      await client.send("Input.dispatchKeyEvent", { type: "keyUp", key: "[" });
      backTimes.push(await waitFor(`document.querySelector('.x-crumb.is-current')?.textContent !== ${JSON.stringify(before)} && document.querySelector('.x-world .x-node')`, "window.__backStart"));
      await delay(300);
    }
  });
  results.openScopeMs = scopeTimes;
  results.backMs = backTimes;
  await measure("search", async () => {
    for (const text of ["cor", "acc", "pay", "ses", "inv"]) {
      await evaluate("(() => { const i = document.querySelector('.x-find input'); i.focus(); i.select(); return true; })()");
      await evaluate("window.__searchStart = performance.now(); true");
      await client.send("Input.insertText", { text });
      feedbackTimes.push(await waitFor("document.querySelector('#x-results [role=option], .x-search-status')", "window.__searchStart"));
      searchTimes.push(await waitFor("document.querySelector('#x-results [role=option]') || (document.querySelector('.x-search-status') && !document.querySelector('.x-search-status .x-loading'))", "window.__searchStart"));
      await client.send("Input.dispatchKeyEvent", { type: "keyDown", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 });
      await client.send("Input.dispatchKeyEvent", { type: "keyUp", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 });
      await delay(200);
    }
  });
  results.searchFeedbackMs = feedbackTimes;
  results.searchResultsMs = searchTimes;

  let traceFile: string | undefined;
  if (args.includes("--trace")) {
    const done = new Promise<void>(resolve => client.on("Tracing.tracingComplete", () => resolve()));
    await client.send("Tracing.end");
    await done;
    traceFile = join(tmpdir(), `sema-graph-${label}-${Date.now()}.json`);
    writeFileSync(traceFile, JSON.stringify({ traceEvents: trace }));
  }
  console.log(JSON.stringify({ label, url, browser: version.product, headless: !args.includes("--headed"), viewport: "1440x900",
    traced: Boolean(traceFile), traceFile, firstNodeMs: Math.round(firstNode), ...results }, null, 2));
} finally {
  cdp?.close();
  browser.kill();
  await delay(300);
  rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}
