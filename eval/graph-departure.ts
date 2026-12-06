/**
 * Measures how quickly the shell acknowledges leaving Graph, compared with leaving another view, and attributes slow
 * frames with Long Animation Frame entries. Read-only: it only clicks navigation links on a local installation.
 *
 *   node eval/graph-departure.ts <local origin> <repository ID> [rounds] [--settle=ms] [--profile]
 *
 * `--settle` waits after the departure view is ready before clicking (0 clicks as soon as the graph has drawn).
 * `--headed` uses a visible window (GPU raster) instead of headless Chrome.
 * `--cold` reloads the page before every round, so each Graph visit loads and lays out the map for the first time.
 * `--browser-profile=dir` keeps the browser profile (with its GPU shader cache) between runs.
 * `--trace=file` writes a Chrome trace of the first Graph departure (main thread, compositor and GPU) to `file`.
 * `--profile` adds a CPU profile of the 400 ms after each Graph departure and prints the hottest functions.
 */
import { setTimeout as wait } from "node:timers/promises";
import { writeFileSync } from "node:fs";
import { launch } from "./cdp.ts";

const args = process.argv.slice(2);
const [origin, workspace, rounds = "8"] = args.filter(arg => !arg.startsWith("--"));
const settle = Number(args.find(arg => arg.startsWith("--settle="))?.slice(9) ?? 0);
const profile = args.includes("--profile");
const cold = args.includes("--cold");
const tracePath = args.find(arg => arg.startsWith("--trace="))?.slice(8);
if (!origin || !workspace || !/^[1-9]\d*$/.test(rounds)) throw new Error("Usage: node eval/graph-departure.ts <local origin> <repository ID> [rounds] [--settle=ms] [--profile]");
if (!["localhost", "127.0.0.1", "[::1]"].includes(new URL(origin).hostname)) throw new Error("Use a loopback evaluation installation.");

type Frame = { duration: number; blocking: number; render: number; styleLayout: number; scripts: { invoker: string; source: string; fn: string; duration: number }[] };
type Result = { feedback: number; acknowledged: boolean; paint: number | null; frames: Frame[] };
const session = await launch({ width: 1440, height: 900, headed: args.includes("--headed"),
  profile: args.find(arg => arg.startsWith("--browser-profile="))?.slice(18) });
const stats = (values: number[]) => {
  const sorted = [...values].sort((a, b) => a - b);
  return { n: sorted.length, median: sorted[Math.floor(sorted.length / 2)], p95: sorted[Math.ceil(sorted.length * 0.95) - 1], worst: sorted.at(-1) };
};
try {
  await session.signIn(origin);
  await session.client.send("Page.navigate", { url: `${origin}/?w=${encodeURIComponent(workspace)}` });
  for (let n = 0; n < 120 && !await session.evaluate("Boolean(document.querySelector('.navigation a'))"); n++) await wait(250);
  await wait(500);
  const install = () => session.evaluate(`(() => {
    if (${JSON.stringify(args.includes("--no-dim"))}) document.head.insertAdjacentHTML("beforeend", "<style>.main > * { opacity: 1 !important; transition: none !important; }</style>");
    const state = window.departure = { frames: [], events: [], result: null };
    // Event Timing: from the click to the next frame that painted after its handlers, the delay a person sees.
    new PerformanceObserver(list => { for (const entry of list.getEntries()) if (entry.name === "click") state.events.push(entry.toJSON()); })
      .observe({ type: "event", durationThreshold: 16, buffered: false });
    new PerformanceObserver(list => { for (const entry of list.getEntries()) state.frames.push(entry.toJSON()); })
      .observe({ type: "long-animation-frame", buffered: false });
    document.addEventListener("click", () => {
      if (!state.armed) return;
      state.armed = false;
      const start = performance.now();
      const frame = () => {
        const spinner = document.querySelector(".navigation-pending .spinner, [data-navigation-pending]");
        // Arriving before any acknowledgement was drawn counts the whole wait as unacknowledged.
        const arrived = document.querySelector("main")?.dataset.view === "github";
        if (arrived || spinner?.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })) {
          const end = performance.now();
          setTimeout(() => {
            const event = state.events.find(item => item.processingStart <= start + 1 && item.processingEnd >= start - 1);
            state.result = { feedback: Math.round(end - start), acknowledged: !arrived, paint: event ? Math.round(event.startTime + event.duration - start) : null, frames: state.frames.filter(item => item.startTime + item.duration >= start - 20 && item.startTime <= end)
              .map(item => ({ duration: Math.round(item.duration), blocking: Math.round(item.blockingDuration),
                render: Math.round(item.startTime + item.duration - (item.renderStart || item.startTime + item.duration)),
                styleLayout: Math.round(item.startTime + item.duration - (item.styleAndLayoutStart || item.startTime + item.duration)),
                scripts: item.scripts.map(script => ({ invoker: script.invoker, source: script.sourceURL.split("/").pop() + ":" + script.sourceCharPosition,
                  fn: script.sourceFunctionName, duration: Math.round(script.duration) })) })) };
          }, 300);
          return;
        }
        if (performance.now() - start < 5000) requestAnimationFrame(frame);
      };
      requestAnimationFrame(frame);
    }, true);
  })()`);
  await install();

  const click = async (view: string) => {
    const point = await session.evaluate<{ x: number; y: number } | null>(`(() => {
      const link = [...document.querySelectorAll(".navigation a, .lens-nav a")].find(item => (new URL(item.href).searchParams.get("v") ?? "overview") === ${JSON.stringify(view)});
      if (!link) return null;
      const rect = link.getBoundingClientRect();
      return { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 };
    })()`);
    if (!point) throw new Error(`No link for ${view}.`);
    for (const type of ["mousePressed", "mouseReleased"]) await session.client.send("Input.dispatchMouseEvent", { type, ...point, button: "left", clickCount: 1 });
  };
  const ready = async (view: string) => {
    for (let n = 0; n < 400; n++) {
      if (await session.evaluate<boolean>(`(() => {
        const main = document.querySelector("main");
        return main?.dataset.view === ${JSON.stringify(view)} && !main.getAttribute("aria-busy") && !main.querySelector(":scope > [data-route-skeleton]")
          && (${JSON.stringify(view)} !== "graph" || Boolean(document.querySelector(".graph-canvas:not(.graph-pending)")));
      })()`)) return;
      await wait(25);
    }
    throw new Error(`${view} did not become ready.`);
  };
  const depart = async (from: string) => {
    if (cold) {
      await session.client.send("Page.navigate", { url: `${origin}/?w=${encodeURIComponent(workspace)}` });
      await wait(300);
      await ready("overview");
      await install();
    }
    // Start from the atlas each time, whose tab row is the only place Graph is linked from.
    if (await session.evaluate<string>("document.querySelector('main')?.dataset.view ?? ''") !== "overview") {
      await click("overview");
      await ready("overview");
    }
    await click(from);
    await ready(from);
    if (settle) await wait(settle);
    await session.evaluate("window.departure.armed = true; window.departure.result = null; window.departure.frames = []; window.departure.events = []");
    if (profile && from === "graph") {
      await session.client.send("Profiler.enable");
      await session.client.send("Profiler.setSamplingInterval", { interval: 100 });
      await session.client.send("Profiler.start");
    }
    const tracing = tracePath && from === "graph" && !traced;
    if (tracing) {
      traced = true;
      await session.client.send("Tracing.start", { transferMode: "ReturnAsStream", traceConfig: { includedCategories: [
        "devtools.timeline", "disabled-by-default-devtools.timeline", "disabled-by-default-devtools.timeline.frame", "toplevel", "v8", "blink",
        "cc", "gpu", "viz", "benchmark", "loading", "disabled-by-default-devtools.timeline.stack"] } });
    }
    await click("github");
    let result: Result | null = null;
    for (let n = 0; n < 200 && !result; n++) { await wait(25); result = await session.evaluate<Result | null>("window.departure.result"); }
    if (profile && from === "graph") {
      const { profile: cpu } = await session.client.send<{ profile: { nodes: { id: number; callFrame: { functionName: string; url: string; lineNumber: number; columnNumber: number }; hitCount?: number }[]; samples: number[]; timeDeltas: number[] } }>("Profiler.stop");
      const self = new Map<string, number>();
      const byId = new Map(cpu.nodes.map(node => [node.id, node]));
      cpu.samples.forEach((id, index) => {
        const frame = byId.get(id)!.callFrame;
        const key = `${frame.functionName || "(anonymous)"} ${frame.url.split("/").pop()}:${frame.lineNumber}:${frame.columnNumber}`;
        self.set(key, (self.get(key) ?? 0) + (cpu.timeDeltas[index] ?? 0) / 1000);
      });
      console.log(JSON.stringify({ profile: [...self].filter(([key]) => !key.startsWith("(idle)")).sort((a, b) => b[1] - a[1]).slice(0, 12).map(([key, ms]) => `${ms.toFixed(1)}ms ${key}`) }));
    }
    if (tracing) {
      const done = new Promise<string>(resolve => session.client.on("Tracing.tracingComplete", params => resolve(String(params.stream))));
      await session.client.send("Tracing.end");
      const stream = await done;
      let data = "";
      for (;;) {
        const chunk = await session.client.send<{ data: string; eof: boolean; base64Encoded?: boolean }>("IO.read", { handle: stream, size: 1 << 20 });
        data += chunk.base64Encoded ? Buffer.from(chunk.data, "base64").toString("utf8") : chunk.data;
        if (chunk.eof) break;
      }
      await session.client.send("IO.close", { handle: stream });
      writeFileSync(tracePath!, data);
    }
    if (!result) throw new Error(`No acknowledgement observed: ${await session.evaluate<string>(`JSON.stringify({ view: document.querySelector("main")?.dataset.view,
      busy: document.querySelector("main")?.getAttribute("aria-busy"), url: location.search, armed: window.departure.armed })`)}`);
    await ready("github");
    return result;
  };

  let traced = false;
  const results = new Map<string, number[]>();
  const paints = new Map<string, number[]>();
  for (let pass = 0; pass < Number(rounds); pass++) {
    for (const from of ["graph", "members"]) {
      const result = await depart(from);
      console.log(JSON.stringify({ from, pass, feedback: result.feedback, acknowledged: result.acknowledged, paint: result.paint, frames: result.frames }));
      results.set(from, [...results.get(from) ?? [], result.feedback]);
      // Below the 16 ms Event Timing threshold the click painted within a frame.
      paints.set(from, [...paints.get(from) ?? [], result.paint ?? 16]);
    }
  }
  for (const [from, values] of results) console.log(JSON.stringify({ from, to: "github", settle, cold, feedback: stats(values), paint: stats(paints.get(from)!) }));
} finally {
  session.close();
}
