import { setTimeout as wait } from "node:timers/promises";
import { launch } from "./cdp.ts";

const [origin, workspace, rounds = "3", api] = process.argv.slice(2);
if (!origin || !workspace || !/^[1-9]\d*$/.test(rounds) || (api && api !== "--api")) {
  throw new Error("Usage: node eval/navigation-performance.ts <local origin> <repository ID> [rounds] [--api]");
}
const server = new URL(origin);
if (server.protocol !== "http:" || !["localhost", "127.0.0.1", "[::1]"].includes(server.hostname)) {
  throw new Error("Use a loopback evaluation installation.");
}

type Sample = {
  feedback: number | null; loading: number | null; shell: number; complete: number; longestTask: number; heapMiB: number;
  details: number | null; pendingDetails: boolean;
  transport: { request: number; ttfb: number; transfer: number; body: number; wire: number } | null;
};
const views = ["changes", "coverage", "understanding", "impact", "overview", "graph", "github", "members", "settings", "overview"];
const session = await launch({ width: 1440, height: 900 });
try {
  await session.signIn(origin);
  await session.client.send("Page.navigate", { url: `${origin}/?w=${encodeURIComponent(workspace)}` });
  for (let n = 0; n < 120 && !await session.evaluate(
    "document.readyState === 'complete' && Boolean(document.querySelector('.navigation a'))"); n++) await wait(250);
  await wait(350);
  await session.evaluate(`(() => {
    const state = window.sembrelNav = { tasks: [], result: null };
    new PerformanceObserver(list => {
      for (const task of list.getEntries()) state.tasks.push(task.toJSON());
      if (state.tasks.length > 500) state.tasks.splice(0, state.tasks.length - 500);
    }).observe({ type: "longtask" });
    document.addEventListener("click", () => {
      const start = performance.now();
      const target = state.target;
      if (!target) return;
      let feedback = null, loading = null, shell = null;
      const frame = () => {
        const now = performance.now();
        const spinner = document.querySelector(".navigation-pending .spinner, [data-navigation-pending]");
        if (feedback === null && spinner?.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })) feedback = now;
        const main = document.querySelector("main");
        // A route skeleton stands in for the destination; it is a loading state, not the destination itself.
        const skeleton = main?.querySelector(":scope > [data-route-skeleton]");
        if (loading === null && (main?.getAttribute("aria-busy") === "true" || skeleton)) loading = now;
        if (main?.dataset.view === target && !skeleton) {
          shell ??= now;
          if (target !== "graph" || document.querySelector(".graph-canvas:not(.graph-pending)")) {
            requestAnimationFrame(() => {
              const round = Math.round;
              const request = performance.getEntriesByType("resource").find(item => {
                if (item.startTime < start) return false;
                const url = new URL(item.name);
                return url.pathname === "/" && (url.searchParams.get("v") ?? "overview") === target;
              });
              state.result = {
                feedback: round((feedback ?? shell) - start), loading: loading === null ? null : round(loading - start), shell: round(shell - start), complete: round(performance.now() - start),
                longestTask: round(Math.max(0, ...state.tasks.filter(task => task.startTime >= start).map(task => task.duration))),
                heapMiB: round((performance.memory?.usedJSHeapSize ?? 0) / 1048576),
                details: null, pendingDetails: false,
                transport: request ? { request: round(request.startTime - start), ttfb: round(request.responseStart - request.startTime),
                  transfer: round(request.responseEnd - request.responseStart), body: request.decodedBodySize, wire: request.transferSize } : null,
              };
              const coverage = target === "coverage" && document.querySelector("[data-coverage-view]");
              if (coverage) {
                state.result.pendingDetails = true;
                const content = () => {
                  if (state.target !== target || !state.result) return;
                  if (coverage.getAttribute("aria-busy") === "false" && !coverage.querySelector('[role="alert"]')) {
                    state.result.details = round(performance.now() - start);
                    state.result.pendingDetails = false;
                  }
                  else if (performance.now() - start < 5500) requestAnimationFrame(content);
                };
                content();
              }
            });
            return;
          }
        }
        if (now - start < 90000) requestAnimationFrame(frame);
      };
      requestAnimationFrame(frame);
    }, true);
  })()`);
  const samples = new Map<string, Sample[]>();
  for (let pass = 0; pass < Number(rounds); pass++) {
    for (const view of views) {
      const point = await session.evaluate<{ x: number; y: number } | null>(`(() => {
        const target = ${JSON.stringify(view)};
        const link = [...document.querySelectorAll(".navigation a, .lens-nav a")].find(item =>
          (new URL(item.href).searchParams.get("v") ?? "overview") === target);
        if (!link) return null;
        window.sembrelNav.target = target;
        window.sembrelNav.result = null;
        const rect = link.getBoundingClientRect();
        return { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 };
      })()`);
      if (!point) throw new Error(`Navigation link unavailable for ${view}.`);
      const start = performance.now();
      for (const type of ["mousePressed", "mouseReleased"]) {
        await session.client.send("Input.dispatchMouseEvent", { type, ...point, button: "left", clickCount: 1 });
      }
      let result: Sample | null;
      do {
        await wait(50);
        result = await session.evaluate<Sample | null>(`(() => {
          if (!window.sembrelNav) throw new Error("The browser performed a document navigation instead of a client transition.");
          return window.sembrelNav.result;
        })()`);
      } while ((!result || (result.pendingDetails && performance.now() - start < 5600)) &&
        performance.now() - start < 92000);
      if (!result) throw new Error(`Navigation timed out for ${view}.`);
      console.log(JSON.stringify({ view, pass, dispatchToCompleteMs: Math.round(performance.now() - start), ...result }));
      const values = samples.get(view) ?? [];
      values.push(result);
      samples.set(view, values);
    }
  }
  for (const [view, items] of samples) {
    const stats = (values: number[]) => {
      const sorted = values.sort((a, b) => a - b);
      return { median: sorted[Math.floor(sorted.length / 2)], p95: sorted[Math.ceil(sorted.length * 0.95) - 1], worst: sorted.at(-1) };
    };
    console.log(JSON.stringify({ view, runs: items.length, feedback: stats(items.flatMap(item => item.feedback ?? [])),
      complete: stats(items.map(item => item.complete)) }));
  }
  if (api) {
    const samples = await session.evaluate<object[]>(`(async () => {
      const results = [];
      for (const [action, count] of [["knowledge-find", 12], ["task", 4]]) {
        for (let sample = 0; sample < count; sample++) {
          const start = performance.now();
          const payload = action === "task" ? { task: "Trace module behavior", budget: 2000 } : { query: "module" };
          const response = await fetch("/api/workspace", { method: "POST", headers: { "content-type": "application/json" },
            body: JSON.stringify({ workspace: ${JSON.stringify(workspace)}, action, ...payload }) });
          const headers = performance.now();
          const bytes = (await response.arrayBuffer()).byteLength;
          results.push({ action, status: response.status, bytes, ttfb: Math.round(headers - start), complete: Math.round(performance.now() - start) });
        }
      }
      return results;
    })()`);
    for (const sample of samples) console.log(JSON.stringify(sample));
  }
} finally { session.close(); }
