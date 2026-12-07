import { resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import type { composeEffects } from "../core/effect-composition.ts";
import { coldWorkspace } from "./cold-start.ts";

export const effectSources = {
  "src/storage.ts": `import { writeFileSync } from "node:fs";
export let changed = false;
export function save(ready: boolean) {
  if (!ready) return false;
  writeFileSync("report.txt", "contents");
  return true;
}
export function persistReport(optIn: boolean) {
  if (optIn) {
    writeFileSync("report.txt", "contents");
    return true;
  }
  return false;
}
export const decide = (value: boolean) => !value;
export function stop() { throw new Error("stopped"); }
export function notify(ready: boolean) {
  if (ready) changed = true;
  return changed;
}
export function nested(ready: boolean) { return save(ready); }
export function defaulted(ready = true) { if (ready) writeFileSync("report.txt", "contents"); }
`,
  "src/entry.ts": `import { writeFileSync as write } from "node:fs";
import { save, persistReport, decide, stop, notify, nested, defaulted } from "./storage";
export function compose(allowed: boolean) {
  if (allowed) save(allowed);
  return false;
}
export function inline(allowed: boolean) {
  if (allowed) write("report.txt", "contents");
  return false;
}
export function alternate(permitted: boolean) {
  if (!permitted) return false;
  else persistReport(permitted);
  return false;
}
export function fromReturn(rejected: boolean) {
  if (decide(rejected)) write("report.txt", "contents");
}
export function forwarded(allowed: boolean) { return save(allowed); }
export function impossible(allowed: boolean) {
  if (allowed) save(!allowed);
}
export function opposite(allowed: boolean) {
  if (allowed) save(true);
  else write("outside.txt", "other");
}
export function dynamic(allowed: boolean, hook: () => void) {
  if (allowed) save(true);
  else hook?.();
}
export function explicitThrow(allowed: boolean) {
  if (!allowed) stop();
  write("report.txt", "contents");
}
export function loop(allowed: boolean) {
  if (allowed) save(allowed);
  else while (allowed) continue;
}
export function depth(allowed: boolean) {
  if (allowed) save(true);
  else nested(allowed);
}
export function shadow(allowed: boolean) {
  if (allowed) write("report.txt", "contents");
  else {
    const save = () => false;
    save();
  }
}
export function defaults(allowed: boolean) {
  if (allowed) save(true);
  else defaulted();
}
export function state(allowed: boolean) { return notify(allowed); }
export function always() { save(true); }
export function changedInput(allowed: boolean) {
  if (allowed) save(true);
  else {
    allowed = true;
    save(allowed);
  }
}
`,
};

type Report = ReturnType<typeof composeEffects>;
export const effectQuestions = [
  { symbol: "compose", expected: ["conditional", "supported"] },
  { symbol: "inline", expected: ["conditional", "supported"] },
  { symbol: "alternate", expected: ["conditional", "supported"] },
  { symbol: "fromReturn", expected: ["conditional", "supported"] },
  { symbol: "forwarded", expected: ["conditional", "supported"] },
  { symbol: "impossible", expected: ["absent", "none"] },
  { symbol: "opposite", expected: ["conditional", "contradicted"] },
  { symbol: "dynamic", expected: ["possible", "inconclusive"] },
  { symbol: "explicitThrow", expected: ["conditional", "supported"] },
  { symbol: "loop", expected: ["possible", "inconclusive"] },
  { symbol: "depth", expected: ["possible", "inconclusive"] },
  { symbol: "shadow", expected: ["possible", "inconclusive"] },
  { symbol: "defaults", expected: ["possible", "inconclusive"] },
  { symbol: "state", expected: ["conditional", "supported"], kind: "state-write" },
  { symbol: "always", expected: ["unconditional", "none"] },
  { symbol: "changedInput", expected: ["possible", "none"] },
] as const;

/** The first slice can recover direct branch-local filesystem sites. Other calls make its result partial. */
function firstSlice(report: ReturnType<typeof import("../core/intelligence-synthesis.ts").functionOutcomes>) {
  type PriorPath = (typeof report.outcomes)[number];
  const hasWrite = (path: PriorPath) => path.calls.some(call => call.effects.some(effect => effect.type === "fs-write"));
  if (!report.outcomes.length || report.outcomes.some(path => path.exit.kind === "unknown" || path.callListingLimited ||
    path.calls.some(call => !call.effects.length))) return undefined;
  const yes = report.outcomes.filter(hasWrite);
  if (!yes.length) return undefined;
  const certainty = yes.length === report.outcomes.length ? "unconditional" : "conditional";
  // The legacy comparison uses only bare condition names whose opposite also appears in the local trace.
  const branch = yes[0].conditions.find(condition => /^[A-Za-z_$][\w$]*$/.test(condition.expression));
  const requirement = branch && report.outcomes.every(path => path.conditions.some(condition => condition.expression === branch.expression)) &&
    yes.every(path => path.conditions.some(condition => condition.expression === branch.expression && condition.truthy === branch.truthy));
  return [certainty, requirement ? "supported" : "none"];
}

export type EffectAsk = (query: Parameters<ReturnType<typeof coldWorkspace>["ask"]>[0]) => object;
export function scoreEffects(ask: EffectAsk, legacy = false) {
  const counts = { correct: 0, wrong: 0, abstained: 0 };
  const misses: { symbol: string; expected: readonly string[]; actual?: string[] }[] = [];
  let bytes = 0;
  const began = performance.now();
  for (const question of effectQuestions) {
    const query = ask({ operation: legacy ? "outcomes" : "effects", from: `src/entry.ts#${question.symbol}` });
    bytes += Buffer.byteLength(JSON.stringify(query));
    const result = query as Report;
    const kind = "kind" in question ? question.kind : "fs-write";
    const classification = result.effects?.find(effect => effect.kind === kind)?.certainty ?? (result.unknown?.length ? "possible" : "absent");
    const actual = legacy ? firstSlice(query as Parameters<typeof firstSlice>[0]) : [classification, result.inquiry?.finding ?? "none"];
    if (!actual) counts.abstained++;
    else if (actual.join() === question.expected.join()) counts.correct++;
    else { counts.wrong++; misses.push({ symbol: question.symbol, expected: question.expected, actual }); }
  }
  return { counts, misses, meanBytes: Math.round(bytes / effectQuestions.length), queryMs: Math.round(performance.now() - began) };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const baselineArg = process.argv.indexOf("--baseline");
  const baselineRoot = baselineArg >= 0 ? process.argv[baselineArg + 1] : undefined;
  if (baselineArg >= 0 && !baselineRoot) throw new Error("--baseline needs an analyzer 3 checkout.");
  const baseline = baselineRoot
    ? await import(pathToFileURL(resolve(baselineRoot, "eval/cold-start.ts")).href) as { coldWorkspace: typeof coldWorkspace }
    : undefined;
  const workspace = coldWorkspace(effectSources);
  let previous: ReturnType<typeof coldWorkspace> | undefined;
  try {
    previous = baseline?.coldWorkspace(effectSources);
    const result = scoreEffects(workspace.ask);
    console.log(JSON.stringify({ questions: effectQuestions.length, firstSlice: scoreEffects(previous?.ask ?? workspace.ask, true), composition: result }, null, 2));
    if (result.counts.correct !== effectQuestions.length) process.exitCode = 1;
  } finally { previous?.dispose(); workspace.dispose(); }
}
