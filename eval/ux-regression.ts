/**
 * Browser regression checks for navigation feedback, pending actions, localized failures, project switching, Graph
 * resource release, reduced motion, the knowledge-gaps layout and the project icon, against a local production installation.
 *
 *   node eval/ux-regression.ts <local origin> <repository ID> [other repository ID]
 *
 * The repository needs at least three pending repository proposals (see eval/review-fixture.ts). Use a disposable
 * database: the checks defer, dismiss and accept proposals, and give the repository a custom icon. Responses are delayed or failed in the browser through the
 * DevTools Fetch domain; the server is never modified. Prints one line per check and exits non-zero on any failure.
 */
import { readFileSync } from "node:fs";
import { setTimeout as wait } from "node:timers/promises";
import { launch } from "./cdp.ts";

const [origin, workspace, other] = process.argv.slice(2);
if (!origin || !workspace) throw new Error("Usage: node eval/ux-regression.ts <local origin> <repository ID> [other repository ID]");
if (!["localhost", "127.0.0.1", "[::1]"].includes(new URL(origin).hostname)) throw new Error("Use a loopback evaluation installation.");

type Paused = { requestId: string; request: { url: string; method: string; headers: Record<string, string>; postData?: string } };
const failures: string[] = [];
function check(name: string, ok: boolean, detail: unknown = "") {
  console.log(`${ok ? "pass" : "FAIL"}  ${name}${ok ? "" : `  ${JSON.stringify(detail)}`}`);
  if (!ok) failures.push(name);
}

const session = await launch({ width: 1440, height: 900 });
const { client, evaluate } = session;
// Request policy: delay navigation payloads, hold chosen workspace actions until a check releases or fails them.
const policy = { rscDelay: 0, iconDelay: 0, hold: new Set<string>(), held: [] as { id: string; action: string }[], seen: new Map<string, number>() };
const resume = (id: string) => client.send("Fetch.continueRequest", { requestId: id }).catch(() => {});
const respond = (id: string, status: number, error: string) => client.send("Fetch.fulfillRequest", { requestId: id, responseCode: status,
  responseHeaders: [{ name: "content-type", value: "application/json" }], body: Buffer.from(JSON.stringify({ error })).toString("base64") }).catch(() => {});
client.on("Fetch.requestPaused", params => {
  const { requestId, request } = params as unknown as Paused;
  const rsc = Object.keys(request.headers).some(name => name.toLowerCase() === "rsc");
  if (rsc && policy.rscDelay) { setTimeout(() => void resume(requestId), policy.rscDelay); return; }
  if (policy.iconDelay && request.url.includes("/api/workspace/icon")) { setTimeout(() => void resume(requestId), policy.iconDelay); return; }
  if (request.method === "POST" && request.url.endsWith("/api/workspace") && request.postData) {
    let action = "";
    try { action = String(JSON.parse(request.postData).action); } catch { /* not JSON */ }
    policy.seen.set(action, (policy.seen.get(action) ?? 0) + 1);
    if (policy.hold.has(action)) { policy.held.push({ id: requestId, action }); return; }
  }
  void resume(requestId);
});
const take = async (action: string) => {
  for (let n = 0; n < 200; n++) {
    const index = policy.held.findIndex(item => item.action === action);
    if (index >= 0) return policy.held.splice(index, 1)[0].id;
    await wait(20);
  }
  throw new Error(`No ${action} request was made.`);
};

const frames = (count = 2) => evaluate(`new Promise(resolve => { let n = ${count}; const step = () => --n ? requestAnimationFrame(step) : resolve(true); requestAnimationFrame(step); })`);
const until = async (expression: string, timeout = 8000) => {
  const end = Date.now() + timeout;
  while (Date.now() < end) { if (await evaluate<boolean>(expression)) return true; await wait(40); }
  return false;
};
const idle = () => until(`!document.querySelector("main")?.getAttribute("aria-busy") && !document.querySelector("main > [data-route-skeleton]")`);
const open = async (search: string) => {
  await client.send("Page.navigate", { url: `${origin}/${search}` });
  await wait(300);
  if (!await until(`Boolean(document.querySelector(".navigation a")) && document.readyState === "complete"`, 20000)) throw new Error(`${search} did not load.`);
  await idle();
};
/** Clicks the centre of the `index`th element matching `selector`, through real input events. */
const click = async (selector: string, index = 0, modifiers = 0) => {
  const point = await evaluate<{ x: number; y: number } | null>(`(() => {
    const element = document.querySelectorAll(${JSON.stringify(selector)})[${index}];
    if (!element) return null;
    element.scrollIntoView({ block: "center" });
    const rect = element.getBoundingClientRect();
    return { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 };
  })()`);
  if (!point) throw new Error(`Nothing matches ${selector} [${index}].`);
  for (const type of ["mousePressed", "mouseReleased"]) await client.send("Input.dispatchMouseEvent", { type, ...point, button: "left", clickCount: 1, modifiers });
};
const state = () => evaluate<{ busy: boolean; local: boolean; progress: boolean; skeleton: boolean; navigating: string[]; search: string; view: string }>(`(() => {
  const main = document.querySelector("main");
  return { busy: main?.getAttribute("aria-busy") === "true", local: main?.dataset.navigation === "local", progress: Boolean(document.querySelector(".route-progress")),
    skeleton: Boolean(main?.querySelector(":scope > [data-route-skeleton]")), navigating: [...document.querySelectorAll("a[data-navigating]")].map(a => a.getAttribute("href")),
    search: location.search, view: main?.dataset.view ?? "" };
})()`);

try {
  await session.signIn(origin);
  await client.send("Fetch.enable", { patterns: [{ urlPattern: "*", requestStage: "Request" }] });
  const home = `?w=${encodeURIComponent(workspace)}`;

  // 1. A link inside a view (the atlas index) gets the same acknowledgement as the sidebar, and keeps the view on screen.
  await open(home);
  policy.rscDelay = 700;
  const target = await evaluate<string>(`document.querySelector(".atlas-item:not([aria-current])")?.getAttribute("href") ?? ""`);
  await click(".atlas-item:not([aria-current])");
  await frames();
  let now = await state();
  check("in-view link: acknowledged within two frames", now.busy && now.progress, now);
  check("in-view link: marks the clicked link and keeps the view (no skeleton)", now.local && !now.skeleton && now.navigating[0] === target, now);
  await idle();
  now = await state();
  check("in-view link: arrives and clears the pending state", now.search === target.slice(1) && !now.navigating.length && !now.busy, now);

  // 2. Modified clicks stay with the browser (a new tab), and the current page does not claim a navigation.
  const before = now.search;
  await click(".atlas-item:not([aria-current])", 0, 2 /* Ctrl */);
  await frames(3);
  now = await state();
  check("ctrl-click: not intercepted", !now.busy && now.search === before && !now.navigating.length, now);
  const { targetInfos } = await client.send<{ targetInfos: { targetId: string; type: string; url: string }[] }>("Target.getTargets").catch(() => ({ targetInfos: [] }));
  for (const info of targetInfos.filter(item => item.type === "page" && item.url.includes("?w=") && item.url !== `${origin}/${before}`)) {
    await client.send("Target.closeTarget", { targetId: info.targetId }).catch(() => {});
  }

  // 3. The command palette navigates through the same mechanism.
  await client.send("Input.dispatchKeyEvent", { type: "keyDown", key: "k", code: "KeyK", modifiers: 2, windowsVirtualKeyCode: 75 });
  await client.send("Input.dispatchKeyEvent", { type: "keyUp", key: "k", code: "KeyK", modifiers: 2, windowsVirtualKeyCode: 75 });
  await until(`Boolean(document.querySelector("dialog[open] input"))`, 3000);
  await client.send("Input.insertText", { text: "Change review" });
  await wait(150);
  await client.send("Input.dispatchKeyEvent", { type: "keyDown", key: "Enter", code: "Enter", windowsVirtualKeyCode: 13 });
  await client.send("Input.dispatchKeyEvent", { type: "keyUp", key: "Enter", code: "Enter", windowsVirtualKeyCode: 13 });
  await frames();
  now = await state();
  check("palette: acknowledged within two frames", now.busy && now.progress, now);
  await idle();
  check("palette: arrives at Change review", (await state()).view === "changes", await state());

  // 4. A superseded navigation ends at the last destination with nothing left pending.
  await click(`.navigation a[href*="v=impact"]`);
  await wait(80);
  await click(`.navigation a[href*="v=members"]`);
  await frames();
  check("superseded: the latest destination is the one shown as pending", await evaluate<boolean>(
    `Boolean(document.querySelector('.navigation a[href*="v=members"] [data-destination]')) && !document.querySelector('.navigation a[href*="v=impact"] [data-destination]')`));
  await idle();
  await wait(200);
  now = await state();
  check("superseded: ends at the last destination, nothing pending", now.view === "members" && !now.busy && !await evaluate<boolean>(`Boolean(document.querySelector("[data-destination]"))`), now);

  // 5. Browser back is acknowledged until the router commits it.
  await evaluate("history.back()");
  await frames();
  now = await state();
  const arrived = now.view !== "members";
  check("history back: acknowledged or already shown", arrived || (now.busy && now.progress), now);
  await idle();
  now = await state();
  check("history back: returns to the previous page with nothing pending", now.view === "changes" && !now.busy, now);
  policy.rscDelay = 0;

  // 6. Pending actions follow the control that started them, without focus (as in Safari), and stay independent.
  await open(`${home}&v=changes`);
  // Safari does not focus a button when it is clicked; preventing focus on press reproduces that here.
  await evaluate(`document.addEventListener("mousedown", event => event.preventDefault(), true)`);
  const proposals = await evaluate<number>(`document.querySelectorAll("article.proposal").length`);
  if (proposals < 3) throw new Error("Seed at least three pending proposals with eval/review-fixture.ts.");
  policy.hold = new Set(["schedule-proposal", "review"]);
  const button = (article: number, label: string) => `(() => [...document.querySelectorAll("article.proposal")][${article}]?.querySelector("footer") &&
    [...[...document.querySelectorAll("article.proposal")][${article}].querySelectorAll("footer button")].find(b => b.textContent.trim().startsWith(${JSON.stringify(label)})))()`;
  const mark = async (article: number, label: string) => evaluate<string>(`(() => { const b = ${button(article, label)}; if (!b) return ""; b.dataset.test = "${article}-${label}"; return b.dataset.test; })()`);
  const first = await mark(0, "Defer"), second = await mark(1, "Dismiss"), third = await mark(2, "Defer");
  await click(`[data-test="${first}"]`);
  await frames(1);
  const pendingFirst = await evaluate<{ pending: boolean; busy: string | null; disabled: string | null; focused: boolean }>(`(() => {
    const b = document.querySelector('[data-test="${first}"]');
    return { pending: b.hasAttribute("data-pending"), busy: b.getAttribute("aria-busy"), disabled: b.getAttribute("aria-disabled"), focused: document.activeElement === b };
  })()`);
  check("pending: shown on the clicked control in the next frame without focus", pendingFirst.pending && pendingFirst.busy === "true" && pendingFirst.disabled === "true" && !pendingFirst.focused, pendingFirst);
  const deferA = await take("schedule-proposal");
  await click(`[data-test="${first}"]`);
  await wait(150);
  check("pending: a second click does not submit again", (policy.seen.get("schedule-proposal") ?? 0) === 1, Object.fromEntries(policy.seen));
  await click(`[data-test="${second}"]`);
  await frames(1);
  const independent = await evaluate<{ first: boolean; second: boolean; third: boolean; thirdDisabled: boolean }>(`({
    first: document.querySelector('[data-test="${first}"]').hasAttribute("data-pending"), second: document.querySelector('[data-test="${second}"]').hasAttribute("data-pending"),
    third: document.querySelector('[data-test="${third}"]').hasAttribute("data-pending"), thirdDisabled: document.querySelector('[data-test="${third}"]').disabled })`);
  check("pending: concurrent actions on two items are independent and leave a third usable", independent.first && independent.second && !independent.third && !independent.thirdDisabled, independent);
  const dismissB = await take("review");

  // 7. A failed action is reported beside its item, keeps the item, and can be retried; the other action completes.
  await respond(deferA, 503, "The service is temporarily unavailable.");
  await until(`Boolean([...document.querySelectorAll("article.proposal")][0]?.querySelector(".problem"))`, 4000);
  const local = await evaluate<{ inItem: boolean; retry: boolean; page: boolean; settled: boolean; secondPending: boolean; alert: boolean }>(`(() => {
    const item = [...document.querySelectorAll("article.proposal")][0];
    const problem = item.querySelector(".problem");
    return { inItem: Boolean(problem), retry: [...(problem?.querySelectorAll("button") ?? [])].some(b => b.textContent.includes("Try again")),
      alert: problem?.getAttribute("role") === "alert", page: Boolean(document.querySelector(".main > .error.message")),
      settled: !document.querySelector('[data-test="${first}"]').hasAttribute("data-pending"), secondPending: document.querySelector('[data-test="${second}"]').hasAttribute("data-pending") };
  })()`);
  check("failure: reported beside the item, announced, with retry; not at the top of the page", local.inItem && local.retry && local.alert && !local.page, local);
  check("failure: the failed control recovers while the other action is still pending", local.settled && local.secondPending, local);
  await resume(dismissB);
  await until(`!document.querySelector('[data-test="${second}"]')`, 6000);
  check("independent action completes after the other failed", !await evaluate<boolean>(`Boolean(document.querySelector('[data-test="${second}"]'))`));
  policy.hold.delete("schedule-proposal");
  await click(`article.proposal .problem button`);
  await until(`!document.querySelector('[data-test="${first}"]')`, 6000);
  check("retry: succeeds and the item leaves the inbox", !await evaluate<boolean>(`Boolean(document.querySelector('[data-test="${first}"]'))`));

  // 8. A rejected action (a revision conflict) offers a refresh instead of a retry, and keyboard activation is tracked too.
  const conflict = await mark(0, "Dismiss");
  await evaluate(`document.querySelector('[data-test="${conflict}"]').focus()`);
  await client.send("Input.dispatchKeyEvent", { type: "keyDown", key: "Enter", code: "Enter", windowsVirtualKeyCode: 13, text: String.fromCharCode(13), unmodifiedText: String.fromCharCode(13) });
  await client.send("Input.dispatchKeyEvent", { type: "keyUp", key: "Enter", code: "Enter", windowsVirtualKeyCode: 13 });
  await frames(1);
  check("keyboard: Enter on a control shows its pending state", await evaluate<boolean>(`document.querySelector('[data-test="${conflict}"]').hasAttribute("data-pending")`));
  await respond(await take("review"), 400, "This proposal was edited. Review it again before deciding.");
  await until(`Boolean(document.querySelector('[data-test="${conflict}"]')?.closest("article").querySelector(".problem"))`, 4000);
  const refresh = await evaluate<{ refresh: boolean; retry: boolean; focus: boolean }>(`(() => {
    const control = document.querySelector('[data-test="${conflict}"]');
    const problem = control.closest("article").querySelector(".problem");
    const labels = [...problem.querySelectorAll("button")].map(b => b.textContent);
    return { refresh: labels.some(label => label.includes("Refresh inbox")), retry: labels.some(label => label.includes("Try again")), focus: document.activeElement === control };
  })()`);
  check("conflict: offers refresh, not retry, and keeps focus on the control", refresh.refresh && !refresh.retry && refresh.focus, refresh);
  policy.hold.clear();

  // 9. Project switching: the latest choice wins and the other project's content never stays under the new name.
  if (other) {
    policy.rscDelay = 500;
    await open(home);
    await evaluate(`(() => { for (const id of [${JSON.stringify(other)}, ${JSON.stringify(workspace)}]) {
      const a = document.createElement("a"); a.href = "/?w=" + id + "&v=members"; document.body.appendChild(a); a.click(); a.remove(); } })()`);
    await frames();
    const switching = await evaluate<string>(`document.querySelector(".switch-button .switch-text strong, .switch-text strong:last-of-type")?.textContent ?? ""`);
    await idle();
    await wait(300);
    now = await state();
    check("project switch race: ends on the last choice", now.search.includes(workspace) && now.view === "members" && !now.busy, { now, switching });
    policy.rscDelay = 0;
  }

  // 10. Leaving Graph releases its work: no animation frames or map requests continue afterwards.
  await open(home);
  await click(`.lens-nav a[href*="v=graph"]`);
  await until(`Boolean(document.querySelector(".graph-canvas:not(.graph-pending)"))`, 20000);
  await wait(400);
  await click(`.navigation a[href*="v=members"]`);
  await idle();
  const reads = policy.seen.get("graph-read") ?? 0;
  const frameCalls = await evaluate<number>(`new Promise(resolve => {
    let calls = 0; const original = window.requestAnimationFrame;
    window.requestAnimationFrame = callback => { calls++; return original.call(window, callback); };
    setTimeout(() => { window.requestAnimationFrame = original; resolve(calls); }, 1000);
  })`);
  await wait(600);
  check("graph: no animation frames requested after leaving", frameCalls === 0, { frameCalls });
  check("graph: no map requests after leaving", (policy.seen.get("graph-read") ?? 0) === reads, { before: reads, after: policy.seen.get("graph-read") });

  // 11. Reduced motion: only the activity spinners keep turning (slowly); progress, skeletons and dimming do not animate.
  await client.send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "reduce" }] });
  policy.rscDelay = 900;
  await click(`.navigation a[href*="v=impact"]`);
  await wait(350);
  const motion = await evaluate<{ names: string[]; skeleton: boolean; progress: boolean }>(`({
    names: document.getAnimations().filter(a => a.playState === "running" && a.effect?.getComputedTiming().iterations === Infinity)
      .map(a => (a.animationName ?? "") + ":" + (a.effect?.target?.className?.baseVal ?? a.effect?.target?.className ?? "")),
    skeleton: Boolean(document.querySelector("main > [data-route-skeleton]")), progress: Boolean(document.querySelector(".route-progress")) })`);
  check("reduced motion: pending state still visible", motion.skeleton && motion.progress, motion);
  check("reduced motion: only spinners animate", motion.names.every(name => name.startsWith("sema-spin")), motion);
  await idle();
  policy.rscDelay = 0;
  await client.send("Emulation.setEmulatedMedia", { features: [] });

  // 12. Knowledge gaps share the coverage content width and never overflow, on desktop and phone widths.
  for (const [width, height] of [[1440, 900], [390, 844]]) {
    await client.send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile: width < 500 });
    await open(`${home}&v=coverage`);
    await click(`.knowledge-gaps .context-toolbar .button`);
    await until(`!document.querySelector(".knowledge-gaps")?.getAttribute("aria-busy") || document.querySelector(".knowledge-gaps")?.getAttribute("aria-busy") === "false"`, 10000);
    await until(`Boolean(document.querySelector(".knowledge-gaps .context-sections"))`, 10000);
    const layout = await evaluate<{ gaps: number[]; table: number[]; overflow: number }>(`(() => {
      const box = element => { const rect = element.getBoundingClientRect(); return [Math.round(rect.left), Math.round(rect.right)]; };
      const gaps = document.querySelector(".knowledge-gaps");
      const table = [...document.querySelectorAll("main > *")].find(element => element !== gaps && !element.matches(".lens-nav, .route-progress, .toast") && element.getBoundingClientRect().height > 0);
      // Content clipped by a scrolling ancestor does not widen the page, so check the section's own descendants too.
      const right = gaps.getBoundingClientRect().right;
      const outside = [...gaps.querySelectorAll("*")].filter(element => element.getBoundingClientRect().right > right + 1).length;
      return { gaps: box(gaps), table: box(table), overflow: Math.max(document.documentElement.scrollWidth - window.innerWidth, outside) };
    })()`);
    check(`knowledge gaps at ${width}px: aligned with the page content`, Math.abs(layout.gaps[0] - layout.table[0]) <= 1 && Math.abs(layout.gaps[1] - layout.table[1]) <= 1, layout);
    check(`knowledge gaps at ${width}px: no horizontal overflow`, layout.overflow <= 0, layout);
  }

  // 13. The sidebar project icon stays drawn through same-project navigation, including when its URL changes (a new
  // version, scan or sync), and switching projects never shows the previous project's icon under the new name.
  await client.send("Emulation.setDeviceMetricsOverride", { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
  const image = readFileSync(new URL("../public/brand/sembrel-app-icon-192.png", import.meta.url)).toString("base64");
  const setIcon = () => evaluate<boolean>(`fetch("/api/workspace", { method: "POST", headers: { "content-type": "application/json" },
    body: ${JSON.stringify(JSON.stringify({ action: "project-appearance", workspace, iconMode: "image", displayName: "", image }))} }).then(response => response.ok)`);
  check("project icon: custom icon saved", await setIcon());
  await open(home);
  const drawn = `[...document.querySelectorAll(".switch-button.repository .project-glyph img")].find(img => getComputedStyle(img).visibility === "visible" && img.complete && img.naturalWidth > 0)`;
  await until(`Boolean(${drawn})`);
  const watchIcon = () => evaluate(`(() => {
    const log = window.iconWatch = { frames: 0, missing: 0, other: 0, moved: 0, removedFirst: 0, versions: [] };
    const glyph = () => document.querySelector(".switch-button.repository .project-glyph");
    let box = "";
    const frame = () => {
      const element = glyph();
      if (element) {
        log.frames++;
        const shown = ${drawn};
        const owner = shown && new URL(shown.src).searchParams.get("workspace");
        const current = new URLSearchParams(location.search).get("w");
        const name = document.querySelector(".switch-button.repository .switch-text small")?.textContent;
        if (!shown && name !== "Opening…") log.missing++;
        if (shown && owner !== current && name !== "Opening…") log.other++;
        if (shown && name === "Opening…" && owner === ${JSON.stringify(workspace)} && current !== owner) log.other++;
        const version = shown && new URL(shown.src).searchParams.get("v");
        if (version && version !== log.versions.at(-1)) log.versions.push(version);
        const r = element.getBoundingClientRect(); const now = [r.x, r.y, r.width, r.height].join();
        if (box && now !== box) log.moved++; box = now;
      }
      requestAnimationFrame(frame);
    };
    requestAnimationFrame(frame);
    // An image removed while no other drawn image remains is a flash of the fallback.
    new MutationObserver(list => { for (const m of list) for (const node of m.removedNodes) if (node.nodeName === "IMG" && !(${drawn})) log.removedFirst++; })
      .observe(document.querySelector(".switch-button.repository"), { childList: true, subtree: true });
  })()`);
  await watchIcon();
  policy.rscDelay = 300; policy.iconDelay = 700;
  const views = ["graph", "project-context", "changes", "understanding", "coverage", "github", "members", "settings", "overview"];
  for (let round = 0; round < 2; round++) {
    // Saving the icon again gives it a new version, so the next page carries a new icon URL.
    await setIcon();
    for (const view of views) {
      await evaluate(`[...document.querySelectorAll("a[href]")].find(a => { const url = new URL(a.href); return url.searchParams.get("w") === ${JSON.stringify(workspace)}
        && (url.searchParams.get("v") ?? "overview") === ${JSON.stringify(view)} && !url.searchParams.has("id"); })?.click()`);
      await wait(150);
    }
  }
  await wait(1500); await idle();
  const icon = await evaluate<{ frames: number; missing: number; other: number; moved: number; removedFirst: number; versions: string[] }>(`window.iconWatch`);
  check("project icon: drawn in every frame of rapid same-project navigation, slow pages and icons", icon.frames > 100 && icon.missing === 0 && icon.removedFirst === 0, icon);
  check("project icon: same size and position throughout", icon.moved === 0, icon);
  check("project icon: a new icon URL replaces the shown icon once loaded", icon.versions.length >= 2, icon);
  if (other) {
    await watchIcon();
    await evaluate(`(() => { const a = document.createElement("a"); a.href = "/?w=${other}"; document.body.appendChild(a); a.click(); a.remove(); })()`);
    await until(`new URLSearchParams(location.search).get("w") === ${JSON.stringify(other)} && !document.querySelector("main")?.getAttribute("aria-busy")`, 15000);
    await wait(1200);
    const switched = await evaluate<{ other: number }>(`window.iconWatch`);
    check("project icon: switching projects never shows the previous project's icon", switched.other === 0, switched);
  }
  policy.rscDelay = 0; policy.iconDelay = 0;
} finally {
  session.close();
}
console.log(failures.length ? `\n${failures.length} check(s) failed.` : "\nAll checks passed.");
process.exitCode = failures.length ? 1 : 0;
