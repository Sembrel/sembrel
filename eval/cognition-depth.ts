import { coldWorkspace } from "./cold-start.ts";

export const depthFixture = {
  "state.ts": `export let saved = false;
export function apply(yes: boolean) { if (yes) saved = true; return yes; }
export function fail() { throw new Error("stopped"); }
export function recursive() { recursive(); }
`,
  "relay.ts": `import { apply, fail } from "./state";
export function relay(yes: boolean, other: boolean) { if (other) return false; return apply(yes); }
export function abort() { fail(); }
`,
  "entry.ts": `import { relay, abort } from "./relay";
export let audit = false;
export function run(allowed: boolean, unrelated: boolean) {
  if (unrelated) {}
  if (allowed) relay(true, false);
}
export function impossible(allowed: boolean) {
  if (allowed && !allowed) relay(true, false);
}
export function early(allowed: boolean) {
  if (!allowed || relay(true, false)) return true;
  return false;
}
export function catches() {
  try { abort(); } catch { audit = true; return false; } finally { return true; }
}
export function bypass(allowed: boolean) {
  if (allowed) relay(true, false);
  else relay(true, false);
}
export function defaults(allowed = true) { if (allowed) audit = true; }
export function binding({ allowed }: { allowed: boolean }) { if (allowed) audit = true; }
export function reset(allowed: boolean) { if (allowed) { allowed = false; relay(allowed, false); } }
`,
};

// Pathological shapes: every level branches on an input (exponential without budgets), a shared helper called
// from many sites, and mutual recursion. Each should stop at a labelled budget or recursion gap.
export const pathologicalFixture = (() => {
  const files: Record<string, string> = { "sink.ts": "export let hits = false;\nexport function sink(yes: boolean) { if (yes) hits = true; return yes; }\n" };
  const chain = ['import { sink } from "./sink";'];
  for (let i = 0; i < 12; i++) {
    const next = i === 11 ? "sink" : `level${i + 1}`;
    chain.push(`export function level${i}(a: boolean, b: boolean) { if (a) return ${next}(a, b); return ${next}(b, a); }`);
  }
  files["chain.ts"] = chain.join("\n") + "\n";
  files["shared.ts"] = 'import { sink } from "./sink";\nexport function fan(yes: boolean) {\n' +
    Array.from({ length: 12 }, () => "  sink(true);").join("\n") + "\n  if (yes) sink(yes);\n}\n";
  files["cycle.ts"] = "export let seen = false;\nexport function ping(yes: boolean) { if (yes) seen = true; return pong(yes); }\n" +
    "export function pong(yes: boolean) { return ping(yes); }\n";
  return files;
})();

const count = Number(process.argv[2]), repetitions = Number(process.argv[3] ?? 2);
if (process.argv[1]?.endsWith("cognition-depth.ts") && process.argv[2] === "pathological") {
  const project = coldWorkspace(pathologicalFixture);
  try {
    for (const from of ["chain.ts#level0", "shared.ts#fan", "cycle.ts#ping"]) for (const depth of [1, 2, 3, 4]) {
      const samples = [];
      let last;
      for (let i = 0; i < 40; i++) {
        const start = performance.now();
        last = project.ask({ operation: "effects", from, depth });
        samples.push(performance.now() - start);
      }
      samples.sort((a, b) => a - b);
      const gaps = [...new Set(((last?.unknown ?? []) as { reason: string }[]).map(gap => gap.reason))];
      console.log(JSON.stringify({ from, depth, medianMs: +samples[20].toFixed(2), p95Ms: +samples[37].toFixed(2), metrics: last?.metrics,
        scenarios: (last?.scenarios as unknown[])?.length, effects: (last?.effects as { certainty: string }[])?.map(e => e.certainty), gaps }));
    }
  } finally { project.dispose(); }
} else if (process.argv[1]?.endsWith("cognition-depth.ts") && count) {
  if (!Number.isInteger(count) || count < 3 || count > 10_000 || !Number.isInteger(repetitions) || repetitions < 1 || repetitions > 5) throw new Error("Invalid benchmark size or repetitions.");
  const files = { ...depthFixture } as Record<string, string>;
  for (let i = 3; i < count; i++) files[`parts/file-${i}.ts`] = 'import { relay } from "../relay"; export function update(yes: boolean) { return relay(yes, false); }';
  for (let round = 0; round < repetitions; round++) {
    const project = coldWorkspace(files);
    try {
      const summaries = [];
      for (const depth of (round % 2 ? [3, 1] : [1, 3])) {
        const samples = [];
        let last;
        for (let i = 0; i < 80; i++) {
          const start = performance.now();
          last = project.ask({ operation: "effects", from: "entry.ts#run", depth });
          samples.push(performance.now() - start);
        }
        samples.sort((a, b) => a - b);
        summaries.push({ depth, medianMs: samples[40], p95Ms: samples[75], metrics: last?.metrics,
          scenarios: (last?.scenarios as unknown[])?.length, recognized: (last?.mechanism as { recognized?: boolean })?.recognized ?? false });
      }
      console.log(JSON.stringify({ files: count, indexMs: project.indexMs, analysisMs: project.analysisMs,
        peakRssMiB: Math.round(process.resourceUsage().maxRSS / 1024), summaries }));
    } finally { project.dispose(); }
  }
}
