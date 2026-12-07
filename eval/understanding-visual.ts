import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { launch } from "./cdp.ts";

/**
 * Browser check of the Understanding view against a running local installation (SEMBREL_DB selects it):
 *   node eval/understanding-visual.ts <origin> <workspace-id> <output-dir> ["trace query"]
 * Captures both themes at the four reference viewports, runs one trace, and reports overflow and minimum text contrast.
 */
const [origin, workspace, out, query = "how is a booking cancelled"] = process.argv.slice(2);
if (!origin || !workspace || !out) throw new Error("Usage: node eval/understanding-visual.ts <origin> <workspace-id> <output-dir> [query]");
mkdirSync(out, { recursive: true });
const viewports = [[1440, 900], [1920, 1080], [1280, 800], [390, 844]] as const;
const report: Record<string, unknown> = {};
for (const [width, height] of viewports) {
  const session = await launch({ width, height, mobile: width < 500 });
  try {
    await session.signIn(origin);
    for (const theme of ["dark", "light"] as const) {
      await session.evaluate(`try { localStorage.setItem('sema-theme', '${theme}'); } catch {} true`);
      const navigationStarted = performance.now();
      await session.client.send("Page.navigate", { url: `${origin}/?w=${workspace}&v=understanding` });
      for (let waited = 0; waited < 40 && !(await session.evaluate<boolean>("Boolean(document.querySelector('.code-understanding .page-meta') || document.querySelector('.code-understanding')?.textContent.includes('No published source'))")); waited++) await delay(250);
      const visibleMs = Math.round(performance.now() - navigationStarted);
      if (query !== "-") {
        for (let waited = 0; waited < 40 && !(await session.evaluate<boolean>("Boolean(document.querySelector('.code-understanding form input:enabled'))")); waited++) await delay(250);
        await session.evaluate(`(() => { const input = document.querySelector('.code-understanding input'); if (!input) return false;
          const start = performance.now();
          const rendered = new MutationObserver(() => {
            if (!document.querySelector('.understanding-result')) return;
            rendered.disconnect();
            requestAnimationFrame(() => { window.traceVisibleMs = performance.now() - start; });
          });
          rendered.observe(document.querySelector('.code-understanding'), {childList:true,subtree:true});
          Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, ${JSON.stringify(query)});
          input.dispatchEvent(new Event('input', { bubbles: true })); input.form ? input.form.requestSubmit() : input.closest('div').querySelector('button').click(); return true; })()`);
        for (let waited = 0; waited < 40 && !(await session.evaluate<boolean>("Boolean(document.querySelector('.code-understanding ol li'))")); waited++) await delay(250);
        await session.evaluate(`(() => {
          const outcome = document.querySelector('.understanding-outcomes');
          const effects = document.querySelector('.understanding-effects section');
          (effects ?? outcome)?.scrollIntoView({ block: 'start' }); window.scrollBy(0, -64);
          document.querySelector('.understanding-inquiry > summary')?.click();
          (effects?.querySelector('details summary') ?? outcome?.querySelector('details summary') ?? document.querySelector('.understanding-steps details summary'))?.click();
        })()`);
        for (let waited = 0; waited < 16 && !(await session.evaluate<boolean>("Boolean(document.querySelector('.understanding-effects pre, .understanding-outcomes pre, .understanding-steps pre'))")); waited++) await delay(125);
      }
      const measured = await session.evaluate<Record<string, unknown>>(`(() => {
        const root = document.querySelector('.code-understanding');
        const lum = color => { const [r, g, b] = color.match(/[\\d.]+/g).slice(0, 3).map(Number).map(v => { v /= 255; return v <= .03928 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4; }); return .2126 * r + .7152 * g + .0722 * b; };
        const background = node => { for (let at = node; at; at = at.parentElement) { const value = getComputedStyle(at).backgroundColor; if (!/rgba?\\(0, 0, 0, 0\\)|transparent/.test(value)) return value; } return 'rgb(255,255,255)'; };
        let minimum = 99, worst = '';
        for (const node of root ? root.querySelectorAll('*') : []) {
          if (![...node.childNodes].some(child => child.nodeType === 3 && child.textContent.trim())) continue;
          const a = lum(getComputedStyle(node).color), b = lum(background(node)), ratio = (Math.max(a, b) + .05) / (Math.min(a, b) + .05);
          if (ratio < minimum) { minimum = ratio; worst = node.className + ' ' + node.textContent.trim().slice(0, 40); }
        }
        const navigation = performance.getEntriesByType('navigation')[0];
        return { present: Boolean(root), readyMs: navigation?.domContentLoadedEventEnd || null,
          responseStartMs: navigation?.responseStart || null, jsHeapMiB: performance.memory ? Math.round(performance.memory.usedJSHeapSize / 2**20) : null,
          traceVisibleMs: Math.round(window.traceVisibleMs) || null,
          sourceEvidence: Boolean(root?.querySelector('.understanding-effects pre, .understanding-outcomes pre, .understanding-steps pre')), theme: document.documentElement.dataset.theme,
          composedEffects: root?.querySelectorAll('.understanding-effects [aria-label="Composed effects"] > ul > li').length ?? 0,
          inquiry: root?.querySelector('.understanding-effects [aria-label="Source inquiry"] .chip')?.textContent ?? null,
          effectEvidence: Boolean(root?.querySelector('.understanding-effects pre')),
          outcomes: root?.querySelectorAll('.understanding-outcomes .understanding-list > li').length ?? 0,
          conditionalEvidence: Boolean(root?.querySelector('.understanding-outcomes pre')), overflowX: document.documentElement.scrollWidth > innerWidth,
          sections: root ? [...root.querySelectorAll('h2,h3')].map(node => node.textContent.trim()).slice(0, 12) : [], steps: root ? root.querySelectorAll('ol li').length : 0,
          minimumContrast: Math.round(minimum * 100) / 100, lowestContrastText: worst, error: document.querySelector('.code-understanding .error')?.textContent ?? null };
      })()`);
      report[`${width}x${height}-${theme}`] = { ...measured, visibleMs };
      const shot = await session.client.send<{ data: string }>("Page.captureScreenshot", { format: "png" });
      writeFileSync(join(out, `understanding-${width}x${height}-${theme}.png`), Buffer.from(shot.data, "base64"));
    }
  } finally { session.close(); }
}
console.log(JSON.stringify(report, null, 1));
