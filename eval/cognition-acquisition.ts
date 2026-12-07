import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { interpretConcepts } from "../core/conceptual-reasoning.ts";
import { baselineSemanticPack, bundledSemanticPack, digest } from "../core/semantic-contracts.ts";
import { semanticFacts } from "../core/semantic-facts.ts";
import { syncRepo } from "../core/service.ts";
import { acquireSemanticContracts } from "./acquire-semantic-contracts.ts";
import { coldWorkspace, finishIntelligence } from "./cold-start.ts";

const { values } = parseArgs({ options: { spec: { type: "string" }, measure: { type: "boolean" } } });
const start = performance.now();
const acquired = values.spec ? acquireSemanticContracts(readFileSync(values.spec, "utf8"), ["Map", "WeakMap"]) : bundledSemanticPack;
if (JSON.stringify(acquired) !== JSON.stringify(bundledSemanticPack)) throw new Error("The reviewed pack differs from the source-derived pack.");
const acquisitionMs = values.spec ? +(performance.now() - start).toFixed(2) : undefined;
const sourceHash = (path: string) => digest(readFileSync(new URL(path, import.meta.url), "utf8").replace(/\r\n/g, "\n"));
const interpreter = Object.fromEntries(["../core/semantic-contracts.ts", "../core/semantic-facts.ts", "../core/conceptual-reasoning.ts",
  "../core/conceptual-facts.ts", "./cognition-acquisition.ts", "./acquire-semantic-contracts.ts"].map(path => [path, sourceHash(path)]));
const basic = `const cache = new WeakMap();
export function find(key: object) {
  const found = cache.get(key);
  if (found !== undefined) return found;
  cache.set(key, 0);
  return 0;
}`;
const transfer = `const saved = new WeakMap();
export function find(key: object) {
  const receiver = saved;
  const item = receiver.get(key);
  if (undefined === item) {
    receiver.set(key, false);
    return false;
  }
  return item;
}`;
const fixtures = [
  ["map-control", basic.replace("new WeakMap()", "new Map()"), "reuse", "reuse"],
  ["new-constructor-and-methods", basic, "unknown", "reuse"],
  ["reversed-guard-and-alias", transfer, "unknown", "reuse"],
  ["shadowed-constructor", "class WeakMap {}\n" + basic, "unknown", "unknown"],
  ["unknown-key", basic.replace("key: object", "key: unknown"), "unknown", "unknown"],
  ["different-keys", transfer.replace("key: object", "key: object, other: object").replace("receiver.set(key", "receiver.set(other"), "unknown", "unknown"],
  ["primitive-read", 'const cache = new WeakMap(); export function find() { return cache.get("x"); }', "unknown", "undefined"],
  ["primitive-write", 'const cache = new WeakMap(); export function find() { cache.set("x", 0); }', "unknown", "TypeError"],
  ["unknown-method", basic.replace("cache.get(key)", "cache.has(key)"), "unknown", "unknown"],
] as const;

function label(result: ReturnType<typeof semanticFacts>) {
  if (result.exceptions.length) return "TypeError";
  if (result.applications.some(item => item.outcome === "undefined")) return "undefined";
  if (interpretConcepts(result).concepts[0].findings.some(item => item.verdict === "supported")) return "reuse";
  return "unknown";
}

const results = fixtures.map(([id, text, expectedBefore, expectedAfter]) => {
  const source = { path: "sample.ts", line: 2, blob: digest(text) };
  const before = semanticFacts(source, "find", text, baselineSemanticPack), after = semanticFacts(source, "find", text, acquired);
  return { id, blob: source.blob, before: label(before), after: label(after), expectedBefore, expectedAfter,
    gaps: after.gaps.map(item => item.reason) };
});

// Independent oracle from two Test262 assertions groups. These case bodies are authored translations;
// the upstream scripts are inspected as evidence and never executed.
const conformance = [
  { method: "get", keys: ["null", "NaN", '"text"', "17", "undefined", 'Symbol.for("reference")'], expected: "undefined" },
  { method: "set", keys: ["17", "false", "undefined", '"text"', "null", 'Symbol.for("reference")'], expected: "TypeError" },
].flatMap(({ method, keys, expected }) => keys.map(key => {
  const text = `const map = new WeakMap(); export function find() { return map.${method}(${key}${method === "set" ? ", 42" : ""}); }`;
  const source = { path: "oracle.ts", line: 1, blob: digest(text) };
  return { method, key, expected, before: label(semanticFacts(source, "find", text, baselineSemanticPack)),
    after: label(semanticFacts(source, "find", text, acquired)) };
}));
console.log(JSON.stringify({ interpreter, source: acquired.source, acquisitionMs, results,
  conformance: { revision: "b0f0d0972a66d8d35665c16edba725889faef15b", cases: conformance } }, null, 2));
if (results.some(item => item.before !== item.expectedBefore || item.after !== item.expectedAfter) ||
    conformance.some(item => item.after !== "unknown" && item.after !== item.expected)) process.exitCode = 1;

if (values.measure) {
  const workspace = coldWorkspace({ "sample.ts": basic });
  try {
    const ask = (knowledge: "baseline" | "ecma262-2025") => workspace.ask({ operation: "concepts",
      from: "sample.ts#find", knowledge, includeFacts: true });
    const timed = (operation: () => unknown) => {
      const start = performance.now(); operation(); return +(performance.now() - start).toFixed(2);
    };
    const bytes = () => Number(workspace.store.get("PRAGMA page_count")?.page_count) *
      Number(workspace.store.get("PRAGMA page_size")?.page_size);
    const dbBefore = bytes();
    const first = timed(() => ask("ecma262-2025"));
    const samples = Array.from({ length: 20 }, () => timed(() => ask("ecma262-2025"))).sort((a, b) => a - b);
    const baseline = Array.from({ length: 20 }, () => timed(() => ask("baseline"))).sort((a, b) => a - b);
    const dbAfter = bytes();
    writeFileSync(join(workspace.root, "sample.ts"), basic.replace("cache.set(key", "cache.set({}"));
    const refresh = timed(() => { syncRepo(workspace.store, workspace.workspace); finishIntelligence(workspace.store, workspace.workspace); });
    console.log(JSON.stringify({ platform: process.platform, node: process.version, indexMs: workspace.indexMs,
      analysisMs: workspace.analysisMs, firstQueryMs: first, warmMedianMs: samples[10], baselineWarmMedianMs: baseline[10],
      refreshMs: refresh, queryDbDeltaBytes: dbAfter - dbBefore, peakRssKiB: process.resourceUsage().maxRSS }));
  } finally { workspace.dispose(); }
}
