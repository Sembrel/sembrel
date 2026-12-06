/**
 * Behavioural checks for the architecture explorer in a real browser: keyboard navigation, opening and leaving scopes,
 * history, Escape, search and reveal, perspectives, reduced motion, a stale-response race and layout at the given size.
 *   SEMBREL_DB=<scratch.sqlite> node eval/graph-explorer.ts "http://127.0.0.1:3100/?w=<workspace>&v=graph" --local [--size 1440x900] [--headed]
 * Use a workspace whose project scope has at least two areas. Prints one JSON report and exits non-zero on the first failed check.
 */
import assert from "node:assert/strict";
import { setTimeout as delay } from "node:timers/promises";
import { launch } from "./cdp.ts";

const args = process.argv.slice(2);
const value = (name: string, fallback: string) => { const at = args.indexOf(name); return at >= 0 ? args[at + 1] : fallback; };
const url = args.find((arg, index) => !arg.startsWith("--") && args[index - 1] !== "--size");
if (!url) throw new Error("Usage: node eval/graph-explorer.ts <graph url> [--local] [--size WxH] [--headed]");
const [width, height] = value("--size", "1440x900").split("x").map(Number);
const session = await launch({ headed: args.includes("--headed"), width, height });
const { client, evaluate } = session;
const report: Record<string, unknown> = {};
const until = async (condition: string, timeout = 10_000) => {
  for (const started = Date.now(); Date.now() - started < timeout; await delay(50)) if (await evaluate<boolean>(`Boolean(${condition})`)) return true;
  return false;
};
const key = async (name: string, code = name, keyCode = 0) => {
  const text = name.length === 1 ? name : undefined;
  await client.send("Input.dispatchKeyEvent", { type: "keyDown", key: name, code, text, windowsVirtualKeyCode: keyCode });
  await client.send("Input.dispatchKeyEvent", { type: "keyUp", key: name, code, windowsVirtualKeyCode: keyCode });
};
const crumb = () => evaluate<string>("document.querySelector('.x-crumb.is-current')?.textContent ?? ''");
const check = (name: string, ok: boolean, detail?: unknown) => { report[name] = detail === undefined ? ok : { ok, detail }; assert.ok(ok, `${name}: ${JSON.stringify(detail)}`); };

try {
  if (args.includes("--local")) await session.signIn(new URL(url).origin);
  await client.send("Page.navigate", { url });
  check("loads a scope", await until("document.querySelector('.x-world .x-node')", 30_000));
  const project = await crumb();
  check("no horizontal page overflow", !await evaluate<boolean>("document.documentElement.scrollWidth > innerWidth"));

  // Keyboard: focus a container, arrows move the selection to a neighbour, Enter opens, Backspace goes up.
  await evaluate("document.querySelector('.x-world .x-node:is(.area, .section, .block)').focus(); true");
  const first = await evaluate<string>("document.activeElement.dataset.id");
  await key("ArrowDown", "ArrowDown", 40);
  if (await evaluate<string>("document.activeElement.dataset.id") === first) await key("ArrowRight", "ArrowRight", 39);
  const moved = await evaluate<{ id: string; selected: boolean }>("({ id: document.activeElement.dataset.id, selected: document.activeElement.getAttribute('aria-pressed') === 'true' })");
  check("arrow keys move focus and selection to a neighbour", moved.id !== first && moved.selected, moved);
  check("the inspector follows the selection", await until("document.querySelector('.x-inspector .x-heading')?.textContent === document.activeElement.querySelector('.x-name')?.textContent"));
  await evaluate("document.querySelector('.x-world .x-node:is(.area, .section, .block)').focus(); true");
  const opening = await evaluate<string>("document.activeElement.querySelector('.x-name').textContent");
  await key("Enter", "Enter", 13);
  check("Enter opens a container", await until(`document.querySelector('.x-crumb.is-current')?.textContent === ${JSON.stringify(opening)}`), opening);
  await evaluate("document.activeElement?.blur?.(); true");
  await key("Backspace", "Backspace", 8);
  check("Backspace goes up a level", await until(`document.querySelector('.x-crumb.is-current')?.textContent === ${JSON.stringify(project)}`));
  await key("[", "BracketLeft");
  check("[ steps back through history", await until(`document.querySelector('.x-crumb.is-current')?.textContent === ${JSON.stringify(opening)}`));
  await key("]", "BracketRight");
  check("] steps forward", await until(`document.querySelector('.x-crumb.is-current')?.textContent === ${JSON.stringify(project)}`));
  await client.send("Page.navigate", { url: "about:blank" }).catch(() => undefined);
  await client.send("Page.navigate", { url });
  await until("document.querySelector('.x-world .x-node')", 30_000);

  // Selection and Escape.
  await evaluate("document.querySelector('.x-world .x-node').click(); true");
  check("a click selects", await until("document.querySelector('.x-node.is-selected')"));
  check("unrelated nodes step back while one is selected", await evaluate<boolean>("document.querySelectorAll('.x-node.is-dim').length + document.querySelectorAll('.x-node.is-related').length > 0 || document.querySelectorAll('.x-world .x-node').length < 2"));
  await key("Escape", "Escape", 27);
  check("Escape clears the selection", await until("!document.querySelector('.x-node.is-selected')"));

  // Search: results list, Enter reveals the concept in its scope and selects it. ("/" belongs to the command palette.)
  await evaluate("document.querySelector('.x-find input').focus(); true");
  await client.send("Input.insertText", { text: "a" });
  check("search shows feedback at once", await until("document.querySelector('.x-search-status, #x-results')", 300));
  check("search returns results", await until("document.querySelector('#x-results [role=option]')", 5000));
  const chosen = await evaluate<string>("document.querySelector('#x-results [role=option] .x-result-name').textContent");
  await key("Enter", "Enter", 13);
  check("Enter reveals the chosen concept, selected, in the scope that shows it",
    await until(`document.querySelector('.x-node.is-selected .x-name')?.textContent === ${JSON.stringify(chosen)}`, 10_000), chosen);
  await delay(500); // the camera eases to the revealed concept
  const revealed = await evaluate<{ inside: boolean }>(`(() => { const r = document.querySelector('.x-node.is-selected').getBoundingClientRect(), v = document.querySelector('.x-viewport').getBoundingClientRect();
    return { inside: r.left >= v.left - 1 && r.right <= v.right + 1 && r.top >= v.top - 1 && r.bottom <= v.bottom + 1 }; })()`);
  check("the revealed concept is in view", revealed.inside, revealed);

  // Perspectives by key; the focus concept carries across.
  for (const [digit, name] of [["2", "Dependencies"], ["3", "Behavior"], ["4", "Impact"], ["1", "Systems"]]) {
    await evaluate("document.activeElement?.blur?.(); true");
    await key(digit, `Digit${digit}`);
    check(`${digit} opens ${name}`, await until(`document.querySelector('.x-perspectives [aria-selected="true"]')?.textContent === ${JSON.stringify(name)}`));
    if (name === "Dependencies") check("dependencies centre on the focus", await until(`document.querySelector('.x-node.is-focus .x-name')?.textContent === ${JSON.stringify(chosen)}`, 10_000));
  }

  // Stale responses: a fast sequence of scope changes ends on the last one asked for.
  await until("document.querySelector('.x-world .x-node:is(.area, .section, .block)')", 10_000);
  const names = await evaluate<string[]>("[...document.querySelectorAll('.x-world .x-node:is(.area, .section, .block) .x-name')].slice(0, 3).map(n => n.textContent)");
  if (names.length >= 2) {
    for (const name of names) {
      await evaluate(`(() => { const node = [...document.querySelectorAll('.x-world .x-node')].find(n => n.querySelector('.x-name')?.textContent === ${JSON.stringify(name)});
        node?.dispatchEvent(new MouseEvent('dblclick', { bubbles: true })); return true; })()`);
      await key("[", "BracketLeft");
    }
    await evaluate(`(() => { const node = [...document.querySelectorAll('.x-world .x-node')].find(n => n.querySelector('.x-name')?.textContent === ${JSON.stringify(names[0])});
      node?.dispatchEvent(new MouseEvent('dblclick', { bubbles: true })); return true; })()`);
    await delay(1500);
    check("rapid scope changes settle on the last request", await crumb() === names[0] && await evaluate<boolean>("Boolean(document.querySelector('.x-world .x-node'))"), { crumb: await crumb(), expected: names[0] });
  }

  // Reduced motion: camera moves land in one step, without an animation.
  await client.send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "reduce" }] });
  await evaluate("document.activeElement?.blur?.(); true");
  // Dispatched in the page so the transform can be read in the same task as the key press.
  const [before, now] = await evaluate<string[]>(`(() => { const world = document.querySelector('.x-world'), read = () => world.style.transform;
    const before = read(); document.body.dispatchEvent(new KeyboardEvent('keydown', { key: '+', bubbles: true })); return [before, read()]; })()`);
  await delay(400);
  const settled = await evaluate<string>("document.querySelector('.x-world').style.transform");
  check("reduced motion: zoom applies at once", now !== before && now === settled, { before, now, settled, reduce: await evaluate<boolean>("matchMedia('(prefers-reduced-motion: reduce)').matches") });
  const animations = await evaluate<string[]>("document.getAnimations().filter(a => a.playState === 'running').map(a => a.animationName ?? '')");
  check("reduced motion: nothing in the explorer animates", !animations.some(name => /sema-(pop|fade)/.test(name)), animations);
  console.log(JSON.stringify(report, null, 2));
} finally { session.close(); }
