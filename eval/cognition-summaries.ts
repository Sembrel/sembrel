import { createHash } from "node:crypto";
import { readFileSync, statSync } from "node:fs";
import { parseArgs } from "node:util";
import ts from "typescript";
import { SummarySession, type BehaviorSummary } from "../core/behavior-summary.ts";
import { summarySource } from "../core/behavior-summary-source.ts";
import { inquire } from "../core/ir-interpreter.ts";
import { contractRuntime } from "../core/semantic-contracts.ts";
import { acquireCallableEvidence, acquireSemanticContracts } from "./acquire-semantic-contracts.ts";
import { hermesFrontend } from "./frontends/hermes-ir.ts";
import protocol from "./cognition-summary-cases.json" with { type: "json" };

const options = parseArgs({ options: { spec: { type: "string" }, hermes: { type: "string" } } }).values;
if (!options.spec || statSync(options.spec).size > 4_000_000) throw new Error("Supply the pinned --spec file.");
const spec = readFileSync(options.spec, "utf8");
const contracts = acquireCallableEvidence(spec);
const pack = acquireSemanticContracts(spec, ["Map", "WeakMap"], true);
const call = contracts[0];
const cite = { runtime: contractRuntime, clause: call.clause, revision: call.revision, sourceHash: call.sha256,
  algorithmHash: call.algorithm, url: `https://tc39.es/ecma262/2025/#${call.clause}` };
const sha = (text: string | Buffer) => createHash("sha256").update(text).digest("hex");
const manifest = sha(readFileSync(new URL("./cognition-summary-cases.json", import.meta.url), "utf8").replaceAll("\r\n", "\n"));
if (manifest !== "5c45be4b1b358d96de8da3259dde0b46d12c085a3ada43d4d664c8019321e935") throw new Error("Frozen manifest changed.");
if (options.hermes && sha(readFileSync(options.hermes)) !== "eb0a9422d83b6429d6916d8653c4904234c1fddf58a0ee29effe4ebf2246fe02")
  throw new Error("Use the pinned Windows Hermes executable for the historical baseline.");
console.log(JSON.stringify({ kind: "metadata", manifest, contracts, platform: process.platform, node: process.version, typescript: ts.version }));

function score(item: typeof protocol.cases[number], result: BehaviorSummary) {
  const forArgument = (value: object) => "argument" in value && value.argument === item.target;
  const effects = result.paths.flatMap(path => path.effects.map(effect => ({ path, effect })));
  const writes = effects.filter(({ effect }) => effect.kind === "write-attempt");
  const found = item.expected === "effect" || item.expected === "conditional" ? writes.some(({ path, effect }) =>
    effect.kind === "write-attempt" && forArgument(effect.receiver) && effect.calls.length === item.depth &&
    (item.expected === "effect" || path.conditions.some(condition => condition.argument === item.guard && condition.truthy))) :
    item.expected === "return" || item.expected === "throw" ? result.paths.some(({ exit }) =>
      exit.kind !== "unresolved" && exit.kind === item.expected && exit.calls.length === item.depth && forArgument(exit.value)) :
    item.expected === "callback" ? effects.some(({ effect }) => effect.kind === "callback-attempt" && forArgument(effect.target) &&
      effect.args.some(input => "argument" in input && input.argument === 1)) :
    result.paths.length > 0 && result.paths.every(path => path.exit.kind === "unresolved" && path.effects.length === 0);
  const wrong = writes.some(({ effect }) => effect.kind === "write-attempt" && (!forArgument(effect.receiver) ||
    !(item.expected === "effect" || item.expected === "conditional")));
  return wrong ? "wrong-attribution" : found ? item.expected === "unknown" ? "correct-abstention" :
    item.expected === "conditional" ? "correct-conditional" : "correct-observation" : "missed";
}

for (const item of protocol.cases) {
  const files = new Map(Object.entries(item.sources).filter((entry): entry is [string, string] => entry[1] !== undefined));
  for (const [path, data] of files) {
    const parsed = ts.transpileModule(data, { fileName: path, reportDiagnostics: true });
    if (parsed.diagnostics?.length) throw new Error(`Invalid fixture ${item.id}/${path}`);
  }
  const blobs = new Map([...files].map(([path, text]) => [path,
    createHash("sha1").update(`blob ${Buffer.byteLength(text)}\0`).update(text).digest("hex")]));
  const input = { identity: (path: string) => blobs.get(path) ?? null,
    source: (path: string) => files.has(path) ? { text: files.get(path)!, blob: blobs.get(path)! } : undefined };
  const ref = { path: "root.js", name: item.entry };
  const text = files.get(ref.path)!;
  const baseline = options.hermes ? hermesFrontend(text, ref.path, options.hermes) : undefined;
  const historical = baseline && inquire(baseline.program, { path: ref.path, line: 1, text, blob: blobs.get(ref.path)! }, item.entry, pack,
    undefined, { readings: true, certify: true, identity: true, coercion: true, observe: true });
  const projections = historical?.flatMap(row => row.observations ?? []) ?? [];
  const argumentName = `${item.entry} argument ${item.target + 1} (`;
  const baselineScore = !historical ? undefined : item.expected === "return" && historical.some(row =>
    row.returns.some(value => value.startsWith(argumentName)) && row.calls.length >= item.depth) ? "correct-observation" :
    item.expected === "callback" && historical.some(row => row.calls.some(call => call.callee.startsWith(argumentName) &&
      call.args.some(arg => arg.startsWith(`${item.entry} argument 2 (`)))) ? "correct-observation" :
    item.expected === "throw" && projections.some(path => path.exit === "throw" && path.certified) ? "partial-payload-open" :
    item.expected === "unknown" && projections.some(path => path.exit === "unresolved" || !path.certified) ? "correct-abstention" : "missed";
  const arms = [
    { label: "B-call-contract-only", compose: false, callContract: cite },
    { label: "C-summaries", compose: true },
    { label: "D-summaries-and-constant-loops", compose: true, constantLoops: true },
    { label: "E-combined", compose: true, callContract: cite, constantLoops: true },
  ];
  console.log(JSON.stringify({ kind: "case", id: item.id, baseline: historical && {
    outcome: baselineScore, compileMs: baseline.compileMs, inquiries: historical.map(row => ({ calls: row.calls, returns: row.returns,
      observations: row.observations, gaps: row.facts.gaps, facts: row.facts.facts })),
  }, arms: arms.map(({ label, compose, ...settings }) => {
    const session = new SummarySession(summarySource(input, settings), compose);
    const start = performance.now(), result = session.query(ref), coldMs = performance.now() - start;
    const hits = Array.from({ length: 20 }, () => { const began = performance.now(); session.query(ref); return performance.now() - began; });
    return { label, outcome: score(item, result), coldMs, warmMedianMs: hits.sort((a,b) => a-b)[10],
      serializedBytes: Buffer.byteLength(JSON.stringify(result)), metrics: session.metrics, result };
  }) }));
}
console.log(JSON.stringify({ kind: "cost", peakRssMiB: process.resourceUsage().maxRSS / 1024 }));
