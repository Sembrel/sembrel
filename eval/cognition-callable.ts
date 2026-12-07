import { createHash } from "node:crypto";
import { readFileSync, statSync, writeFileSync } from "node:fs";
import { cpus, totalmem } from "node:os";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { interpretConcepts } from "../core/conceptual-reasoning.ts";
import { baselineSemanticPack, bundledSemanticPack } from "../core/semantic-contracts.ts";
import { semanticFacts } from "../core/semantic-facts.ts";
import type { CallableScenario } from "../core/callable-perception.ts";
import { syncRepo } from "../core/service.ts";
import { acquireBindingEvidence, acquireSemanticContracts } from "./acquire-semantic-contracts.ts";
import { memoizer, counter } from "./callable-fixture.ts";
import { coldWorkspace, finishIntelligence } from "./cold-start.ts";
import frozen from "./cognition-callable-transfer.json" with { type: "json" };

const { values } = parseArgs({ options: { spec: { type: "string" }, transfer: { type: "string" }, measure: { type: "boolean" } } });
if (!values.spec || !values.transfer) throw new Error("Supply --spec and --transfer for the pinned public inputs.");
function boundedRead(path: string, limit: number) {
  if (statSync(path).size > limit) throw new Error("Input exceeds the evaluation byte budget.");
  const bytes = readFileSync(path);
  if (bytes.length > limit) throw new Error("Input exceeds the evaluation byte budget.");
  return bytes;
}
const spec = boundedRead(values.spec, 4_000_000).toString("utf8");
const extended = acquireSemanticContracts(spec, ["Map", "WeakMap"], true);
const arms = [
  ["checkpoint-1", bundledSemanticPack, "isolated"],
  ["checkpoint-2", bundledSemanticPack, "receiver-uses"],
  ["callable-baseline-pack", baselineSemanticPack, "receiver-uses"],
  ["callable-acquired-pack", extended, "receiver-uses"],
] as const;
const hash = (value: string) => createHash("sha256").update(value).digest("hex");
const implementation = ["../core/callable-perception.ts", "../core/semantic-facts.ts", "../core/semantic-contracts.ts",
  "../core/conceptual-reasoning.ts", "./acquire-semantic-contracts.ts", "./callable-fixture.ts", "./cognition-callable.ts"];
console.log(JSON.stringify({ kind: "metadata", experiment: "callable-perception-1", bindings: acquireBindingEvidence(spec),
  manifest: hash(JSON.stringify(frozen)), packs: arms.map(([arm, pack]) => [arm, hash(JSON.stringify(pack))]),
  implementation: Object.fromEntries(implementation.map(path => [path,
    hash(readFileSync(new URL(path, import.meta.url), "utf8").replaceAll("\r\n", "\n"))])),
  node: process.version, platform: process.platform, cpu: cpus()[0]?.model, memoryBytes: totalmem() }));

const abstractCallback = { kind: "callback" } as const;
const scopedCallback = { kind: "callback", effect: "no-modeled-effects" } as const;
const key = { kind: "object" } as const;
const dev: { name: string; entry: string; text: string; scenario: CallableScenario }[] = [
  { name: "weak-map-prior", entry: "createMemoizer", text: memoizer.replace("new Map", "new WeakMap"), scenario: {
    context: "weak-map-prior", arguments: [scopedCallback], invoke: { arguments: [key], history: "prior-calls" },
  } },
  { name: "map-first", entry: "createMemoizer", text: memoizer, scenario: {
    context: "map-first", arguments: [scopedCallback], invoke: { arguments: [key], history: "fresh" },
  } },
  { name: "map-opaque", entry: "createMemoizer", text: memoizer, scenario: {
    context: "map-opaque", arguments: [abstractCallback], invoke: { arguments: [key], history: "prior-calls" },
  } },
  { name: "counter", entry: "createCounter", text: counter, scenario: {
    context: "counter", arguments: [], invoke: { arguments: [], history: "fresh" },
  } },
];

function comparison(path: string, entry: string, text: string, scenario: CallableScenario) {
  const length = Buffer.byteLength(text);
  const blob = createHash("sha1").update(`blob ${length}\0`).update(text).digest("hex");
  const source = { path, line: 1, blob };
  const run = (index: number) => {
    const [arm, pack, grounding] = arms[index];
    const started = performance.now();
    const trace = semanticFacts(source, entry, text, pack, grounding, index >= 2 ? scenario : undefined);
    const interpretation = interpretConcepts(trace);
    const ms = performance.now() - started;
    const returns = new Set(trace.exits?.filter(exit => exit.kind === "return").map(exit => exit.path));
    const scoped = trace.exits?.some(exit => exit.kind === "throw") && !trace.exits.some(exit => exit.kind === "unresolved") ?
      interpretConcepts({ ...trace, facts: trace.facts.filter(fact => returns.has(Number(fact.values[0]))) }).concepts : undefined;
    return { arm, ms, trace, conclusions: interpretation.concepts, ...(scoped ? { normalReturnScope: scoped } : {}) };
  };
  const records = arms.map((_, index) => run(index));
  const warm: number[][] = arms.map(() => []);
  if (values.measure) for (let round = 0; round < 24; round++) for (let shift = 0; shift < arms.length; shift++) {
    const index = (round + shift) % arms.length;
    const { ms } = run(index);
    if (round >= 4) warm[index].push(ms);
  }
  return { blob, records: records.map((row, index) => {
    const samples = warm[index].sort((a, b) => a - b);
    return { ...row, ...(samples.length ? { warmMedianMs: (samples[9] + samples[10]) / 2 } : {}) };
  }) };
}

for (const item of dev) console.log(JSON.stringify({ kind: "development", name: item.name,
  ...comparison("fixture.js", item.entry, item.text, item.scenario) }));

for (const item of frozen) {
  const bytes = boundedRead(join(values.transfer, item.file), 96_000);
  if (createHash("sha256").update(bytes).digest("hex") !== item.sha256) throw new Error(`Changed frozen source for ${item.repository}.`);
  const text = bytes.toString("utf8");
  const scenario: CallableScenario = { context: item.file, arguments: item.file === "redux.ts" ? [abstractCallback, abstractCallback] :
    item.file === "rxjs.ts" ? [abstractCallback] : [], invoke: { arguments: [key], history: "fresh" } };
  const result = comparison(item.path, item.entry, text, scenario);
  const workspace = values.measure ? coldWorkspace({ [item.path]: text }) : undefined;
  let costs;
  if (workspace) try {
    const started = performance.now();
    writeFileSync(join(workspace.root, item.path), text + "\n// evaluation counterfactual revision\n");
    syncRepo(workspace.store, workspace.workspace);
    const refresh = finishIntelligence(workspace.store, workspace.workspace);
    costs = { indexMs: workspace.indexMs, analysisMs: workspace.analysisMs, incrementalMs: performance.now() - started,
      refreshedFiles: refresh.analyzed };
  } finally { workspace.dispose(); }
  console.log(JSON.stringify({ kind: "transfer", ...item, blob: result.blob, costs, records: result.records.map(row => {
    const events = row.trace.callable ?? [];
    return { ...row, progress: { identified: row.trace.callable ? events.some(event => event.stage === "identified") : null,
      bodyReached: events.some(event => event.stage === "body") || row.trace.paths > 0 && !row.trace.callable,
      parameterBindings: row.trace.callable ? events.filter(event => event.stage === "parameter-binding").length : null,
      legacyParameterFacts: row.trace.callable ? null : row.trace.facts.filter(fact => fact.relation === "parameter").length,
      resolvedCaptureLinks: item.captures.filter(name => events.some(event => event.stage === "capture-link" && event.detail === name)),
      captureValuesRead: events.filter(event => event.stage === "capture").length,
      returnedCallable: item.returnedLine !== null && events.some(event => event.stage === "return" && event.source.line === item.returnedLine && event.detail === "closure"),
      targetReached: row.trace.callable ? events.some(event => event.stage === "operation" && event.source.line === item.targetLine) : null,
      targetReceiver: row.trace.callable ? events.some(event => event.stage === "receiver" && event.source.line === item.targetLine) : null,
      targetContract: row.trace.applications.some(event => event.source.line === item.targetLine),
      statePaths: row.trace.facts.filter(fact => fact.relation === "storesAfter").length,
      supportingPaths: row.trace.facts.filter(fact => fact.relation === "hit").length,
      opposingPaths: row.trace.facts.filter(fact => fact.relation === "miss").length,
      obligations: row.conclusions.flatMap(rule => rule.findings.flatMap(finding => finding.inquiries.map(inquiry => inquiry.status))),
      verdict: row.conclusions.some(rule => rule.findings.length) ? "unscored-finding" : "abstained" } };
  }) }));
}
if (values.measure) console.log(JSON.stringify({ kind: "cost", peakRssMiB: process.resourceUsage().maxRSS / 1024 }));
