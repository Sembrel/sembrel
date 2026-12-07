import { createHash } from "node:crypto";
import { readFileSync, statSync } from "node:fs";
import { cpus, totalmem } from "node:os";
import { join } from "node:path";
import { parseArgs } from "node:util";
import ts from "typescript";
import { interpretConcepts } from "../core/conceptual-reasoning.ts";
import { inquire, type Inquiry } from "../core/ir-interpreter.ts";
import { baselineSemanticPack, type SemanticPack } from "../core/semantic-contracts.ts";
import { semanticFacts, type SemanticFacts } from "../core/semantic-facts.ts";
import type { CallableScenario } from "../core/callable-perception.ts";
import { acquireSemanticContracts } from "./acquire-semantic-contracts.ts";
import { memoizer } from "./callable-fixture.ts";
import { hermesFrontend, hermesPin } from "./frontends/hermes-ir.ts";
import diagnostics from "./cognition-callable-transfer.json" with { type: "json" };
import holdout from "./cognition-ir-transfer.json" with { type: "json" };

/**
 * Checkpoint 4 comparison. Conditions:
 *   A  Checkpoint 3 source evaluator with a generic scenario (unknown arguments, earlier calls)
 *   B  TypeScript ES5-lowered source fed to the same evaluator
 *   C  Hermes IR (-O0) through the frontend-independent interpreter, autonomous inquiry
 *   Co Hermes IR (-O) through the same interpreter
 * each with the reviewed baseline pack and with the pack acquired from the pinned specification.
 * `--set holdout` runs the frozen holdout once and scores it against the manifest labels.
 */
const { values } = parseArgs({ options: { hermes: { type: "string" }, spec: { type: "string" }, holdout: { type: "string" },
  transfer: { type: "string" }, set: { type: "string" }, measure: { type: "boolean" } } });
if (!values.hermes || !values.spec || !values.set) throw new Error("Supply --hermes, --spec and --set development|diagnostic|holdout.");
const bounded = (path: string, limit: number) => {
  if (statSync(path).size > limit) throw new Error("Input exceeds the evaluation byte budget.");
  return readFileSync(path);
};
const sha256 = (data: string | Buffer) => createHash("sha256").update(data).digest("hex");
const specBytes = bounded(values.spec, 4_000_000);
const acquired = acquireSemanticContracts(specBytes.toString("utf8"), ["Map", "WeakMap"], true);
const packs: [string, SemanticPack][] = [["baseline", baselineSemanticPack], ["acquired", acquired]];
const implementation = ["../core/semantic-ir.ts", "../core/ir-interpreter.ts", "./frontends/hermes-ir.ts", "../core/semantic-facts.ts",
  "../core/conceptual-reasoning.ts", "../core/semantic-contracts.ts", "./acquire-semantic-contracts.ts", "./cognition-ir.ts"];
console.log(JSON.stringify({ kind: "metadata", experiment: "ir-transfer-1", set: values.set, hermes: { ...hermesPin, binarySha256: sha256(bounded(values.hermes, 200_000_000)) },
  typescript: ts.version, specSha256: sha256(specBytes), manifest: sha256(JSON.stringify(holdout)),
  packs: Object.fromEntries(packs.map(([name, pack]) => [name, sha256(JSON.stringify(pack))])),
  implementation: Object.fromEntries(implementation.map(path => [path, sha256(readFileSync(new URL(path, import.meta.url), "utf8").replaceAll("\r\n", "\n"))])),
  node: process.version, platform: process.platform, cpu: cpus()[0]?.model, cores: cpus().length, memoryBytes: totalmem() }));

type Outcome = { verdicts: { verdict: string; conditions: string[]; speculative: boolean }[]; applications: number; contractLines: number[];
  discharged: number; reached: boolean; operationLines?: number[]; gaps: string[]; stages?: string[]; calls?: Inquiry["calls"]; returns?: string[]; ms: number };

const normalScope = (facts: SemanticFacts) => {
  const normal = new Set((facts.exits ?? []).filter(exit => exit.kind !== "throw").map(exit => exit.path));
  return facts.exits ? { ...facts, facts: facts.facts.filter(fact => normal.has(Number(fact.values[0]))) } : facts;
};
const summarize = (facts: SemanticFacts, conditions: string[], speculative: boolean) => {
  const findings = interpretConcepts(normalScope(facts)).concepts[0].findings;
  return { verdicts: findings.map(finding => ({ verdict: finding.verdict, conditions, speculative })),
    discharged: findings.reduce((sum, finding) => sum + finding.inquiries.filter(item => item.status === "discharged").length, 0) };
};

function sourceArm(path: string, text: string, entry: string, pack: SemanticPack, lower: boolean): Outcome {
  const started = performance.now();
  let input = text;
  if (lower) input = ts.transpileModule(text, { fileName: path, compilerOptions: { target: ts.ScriptTarget.ES5, module: ts.ModuleKind.CommonJS,
    downlevelIteration: true } }).outputText;
  const unknown = { kind: "unknown" } as const;
  const scenario: CallableScenario = { context: path, arguments: [unknown, unknown, unknown], invoke: { arguments: [unknown, unknown, unknown], history: "prior-calls" } };
  const facts = semanticFacts({ path, line: 1, blob: "evaluation" }, entry, input, pack, "receiver-uses", scenario);
  const { verdicts, discharged } = summarize(facts, [], false);
  return { verdicts, discharged, applications: facts.applications.length, contractLines: [...new Set(facts.applications.map(item => item.source.line))],
    reached: (facts.callable ?? []).some(event => event.stage === "operation"),
    operationLines: [...new Set((facts.callable ?? []).filter(event => event.stage === "operation" || event.stage === "invoke").map(event => event.source.line))], gaps: facts.gaps.map(item => `${item.source.line}: ${item.reason}`),
    stages: [...new Set((facts.callable ?? []).map(event => event.stage))], ms: performance.now() - started };
}

const compiled = new Map<string, ReturnType<typeof hermesFrontend>>();
function irArm(path: string, text: string, entry: string, pack: SemanticPack, optimize: boolean): Outcome & { compileMs: number; unsupported: number } {
  const key = `${sha256(text)}:${optimize}`;
  const front = compiled.get(key) ?? hermesFrontend(text, path.endsWith(".ts") ? "input.ts" : "input.js", values.hermes!, optimize);
  compiled.set(key, front);
  const started = performance.now();
  const inquiries = inquire(front.program, { path, line: 1, blob: "evaluation", text }, entry, pack);
  const all = inquiries.map(item => ({ item, ...summarize(item.facts, item.conditions, item.speculative) }));
  return { verdicts: all.flatMap(entry => entry.verdicts), discharged: all.reduce((sum, entry) => sum + entry.discharged, 0),
    applications: inquiries.reduce((sum, item) => sum + item.facts.applications.length, 0),
    contractLines: [...new Set(inquiries.flatMap(item => item.facts.applications.map(application => application.source.line)))],
    reached: inquiries.some(item => item.stages.includes("target-operation")),
    gaps: [...new Set(inquiries.flatMap(item => item.facts.gaps.map(gap => `${gap.source.line}: ${gap.reason}`)))].slice(0, 12),
    stages: [...new Set(inquiries.flatMap(item => item.stages))].sort(), calls: inquiries.flatMap(item => item.calls.map(call => ({ ...call, inquiry: item.label }))).slice(0, 40),
    returns: inquiries.flatMap(item => item.returns.map(value => `${item.label}: ${value}`)), ms: performance.now() - started,
    compileMs: front.compileMs, unsupported: front.unsupported.length };
}

function arms(path: string, text: string, entry: string) {
  const rows: Record<string, Outcome> = {};
  for (const [name, pack] of packs) {
    rows[`A-${name}`] = sourceArm(path, text, entry, pack, false);
    rows[`B-${name}`] = sourceArm(path, text, entry, pack, true);
    rows[`C-${name}`] = irArm(path, text, entry, pack, false);
  }
  rows["Co-acquired"] = irArm(path, text, entry, acquired, true);
  return rows;
}

type Label = "supported" | "conditional" | "not-supported";
function score(label: Label, outcome: Outcome, contradictionExpected: boolean) {
  const decided = outcome.verdicts.filter(item => !item.speculative);
  const supported = decided.filter(item => item.verdict === "supported");
  const unconditional = supported.filter(item => !item.conditions.some(condition => / is undefined$/.test(condition)));
  if (label === "not-supported") {
    if (supported.length) return "incorrect";
    return contradictionExpected && decided.some(item => item.verdict === "contradicted") ? "correct-complete" : "correct-abstention";
  }
  if (decided.some(item => item.verdict === "contradicted") && !supported.length) return "incorrect";
  if (label === "conditional") return unconditional.length ? "incorrect" : supported.length ? "correct-complete" : "missed";
  return supported.length ? "correct-complete" : "missed";
}

if (values.set === "development") {
  console.log(JSON.stringify({ kind: "development", name: "memoizer", arms: arms("fixture.js", memoizer, "createMemoizer") }));
}
if (values.set === "diagnostic") {
  if (!values.transfer) throw new Error("Supply --transfer with the Checkpoint 3 pinned sources.");
  for (const item of diagnostics) {
    const bytes = bounded(join(values.transfer, item.file), 96_000);
    if (sha256(bytes) !== item.sha256) throw new Error(`Changed diagnostic source for ${item.repository}.`);
    const rows = arms(item.path, bytes.toString("utf8"), item.entry);
    const target = Object.fromEntries(Object.entries(rows).map(([arm, row]) => [arm, {
      targetLineReached: row.calls ? row.calls.some(call => call.line === item.targetLine) : row.operationLines?.includes(item.targetLine) ?? false,
      targetCalls: row.calls?.filter(call => call.line === item.targetLine) }]));
    console.log(JSON.stringify({ kind: "diagnostic", repository: item.repository, question: item.question, targetLine: item.targetLine, target, arms: rows }));
  }
}
if (values.set === "holdout") {
  if (!values.holdout) throw new Error("Supply --holdout with the frozen sources.");
  const sources = new Map<string, string>();
  for (const item of holdout.cases) {
    const bytes = bounded(join(values.holdout, item.file), 96_000);
    if (sha256(bytes) !== item.sha256) throw new Error(`Changed frozen source for ${item.repository}.`);
    sources.set(item.id, bytes.toString("utf8"));
  }
  const cases = [...holdout.cases.map(item => ({ ...item, text: sources.get(item.id)!, mutant: false })),
    ...holdout.mutants.map(mutant => {
      const base = holdout.cases.find(item => item.id === mutant.base)!;
      const original = sources.get(base.id)!;
      if (original.split(mutant.replace[0]).length !== 2) throw new Error(`Mutant anchor for ${mutant.id} is not unique.`);
      return { ...base, ...mutant, text: original.replace(mutant.replace[0], mutant.replace[1]), mutant: true };
    })];
  const totals: Record<string, Record<string, number>> = {};
  for (const item of cases) {
    const rows = arms(item.path, item.text, item.entry);
    const contradiction = /contradicted/.test(("note" in item && item.note) || "");
    const scores = Object.fromEntries(Object.entries(rows).map(([arm, row]) => [arm, score(item.label as Label, row, contradiction)]));
    for (const [arm, outcome] of Object.entries(scores)) { totals[arm] ??= {}; totals[arm][outcome] = (totals[arm][outcome] ?? 0) + 1; }
    console.log(JSON.stringify({ kind: "holdout", id: item.id, mutant: item.mutant, label: item.label, scores, arms: rows }));
  }
  console.log(JSON.stringify({ kind: "totals", totals }));
}
if (values.measure) {
  // Compiler process cost, measured separately from the cached comparison above.
  const samples: number[] = [];
  for (let round = 0; round < 12; round++) samples.push(hermesFrontend(memoizer, "input.js", values.hermes!).compileMs);
  samples.sort((a, b) => a - b);
  console.log(JSON.stringify({ kind: "cost", hermesSpawnMedianMs: (samples[5] + samples[6]) / 2, hermesSpawnMaxMs: samples.at(-1),
    peakRssMiB: process.resourceUsage().maxRSS / 1024 }));
}
