import { createHash } from "node:crypto";
import { readFileSync, statSync } from "node:fs";
import { cpus, totalmem } from "node:os";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { architectures, evaluateClaim, type Architecture, type ClaimResult, type Condition, type Proposition, type Verdict } from "../core/claims.ts";
import { inquire } from "../core/ir-interpreter.ts";
import { baselineSemanticPack, type SemanticPack } from "../core/semantic-contracts.ts";
import { acquireSemanticContracts } from "./acquire-semantic-contracts.ts";
import { hermesFrontend, hermesPin } from "./frontends/hermes-ir.ts";

/**
 * Checkpoint 5 claim comparison. Architectures A–E (core/claims.ts) with the pack acquired from the pinned
 * specification, and E with the reviewed baseline pack as an ablation. Nothing is executed: Hermes only compiles.
 *
 *   --set dev     eval/cognition-claims-dev.json, used during development
 *   --set frozen  eval/cognition-claims-1.json, pre-registered; verified against the preregistration hashes first
 *   --set diagnostic --holdout <dir>  the Checkpoint 4 ir-transfer-1 holdout, now a known diagnostic and regression set.
 *                 Scored against the adjudicated labels (holds/violated/conditional). It is not a fresh evaluation.
 *
 * Scoring follows the manifest rules. Two harness interpretations are not in the frozen manifest and are recorded here
 * before the frozen run: an "ambiguous" verdict on a case with a single label is scored like "possible" and counted as a
 * spurious ambiguity; for a conditional label, the stated necessity is reported separately (agree, disagree, unknown).
 */
const { values } = parseArgs({ options: { hermes: { type: "string" }, spec: { type: "string" }, set: { type: "string" },
  arms: { type: "string" }, holdout: { type: "string" } } });
if (!values.hermes || !values.spec || !values.set) throw new Error("Supply --hermes, --spec and --set dev|frozen.");
const here = (path: string) => new URL(path, import.meta.url);
const sha256 = (data: string | Buffer) => createHash("sha256").update(data).digest("hex");
const normalized = (text: string) => sha256(text.replaceAll("\r\n", "\n"));
const bounded = (path: string | URL, limit: number) => {
  if (statSync(path).size > limit) throw new Error("Input exceeds the evaluation byte budget.");
  return readFileSync(path);
};
type Case = Proposition & { id: string; label: Label; text?: string };
const manifestUrl = here(values.set === "frozen" ? "./cognition-claims-1.json" : values.set === "diagnostic" ? "./cognition-ir-transfer.json" : "./cognition-claims-dev.json");
const manifestText = bounded(manifestUrl, 200_000).toString("utf8");
const manifest = values.set === "diagnostic" ? diagnosticManifest(manifestText) : JSON.parse(manifestText) as { directory: string; cases: Case[] };

/** The Checkpoint 4 holdout as claims: stored-value reuse on the returned callable, labelled with the adjudicated set. */
function diagnosticManifest(text: string): { directory: string; cases: Case[] } {
  if (!values.holdout) throw new Error("Supply --holdout with the frozen Checkpoint 4 sources.");
  const holdout = JSON.parse(text);
  const adjudicated = JSON.parse(readFileSync(here("./cognition-ir-adjudicated.json"), "utf8")) as { cases: { id: string; adjudicated: string }[] };
  const truth = (id: string): Label | undefined => {
    const label = adjudicated.cases.find(item => item.id === id)?.adjudicated;
    return label === "supported" ? "holds" : label === "not-supported" ? "violated" : label === "conditional" ?
      { conditional: { condition: "adjudicated condition", conditionPattern: ".", sufficient: true, necessary: false, outside: "violated" } } : undefined;
  };
  const sources = new Map<string, string>();
  for (const item of holdout.cases) {
    const bytes = bounded(join(values.holdout, item.file), 96_000);
    if (sha256(bytes) !== item.sha256) throw new Error(`Changed frozen source for ${item.repository}.`);
    sources.set(item.id, bytes.toString("utf8"));
  }
  const cases: Case[] = [];
  for (const item of [...holdout.cases, ...holdout.mutants]) {
    const base = holdout.cases.find((entry: { id: string }) => entry.id === (item.base ?? item.id));
    const original = sources.get(base.id)!;
    const label = truth(item.id);
    if (!label) continue;
    cases.push({ id: item.id, family: "stored-value-reuse", entry: base.entry, target: "returned", label,
      text: item.replace ? original.replace(item.replace[0], item.replace[1]) : original });
  }
  return { directory: "", cases };
}
if (values.set === "frozen") {
  const prereg = JSON.parse(readFileSync(here("./research/checkpoint-5/preregistration.json"), "utf8"));
  if (normalized(manifestText) !== prereg.manifest.sha256) throw new Error("The frozen manifest changed after preregistration.");
  for (const item of manifest.cases) {
    const text = readFileSync(here(`../${manifest.directory}/${item.id}.js`), "utf8");
    if (normalized(text) !== prereg.cases[item.id]) throw new Error(`Frozen case ${item.id} changed after preregistration.`);
  }
}
const specBytes = bounded(values.spec, 4_000_000);
const acquired = acquireSemanticContracts(specBytes.toString("utf8"), ["Map", "WeakMap"], true);
const arms: [string, Architecture, SemanticPack][] = [
  ...["A", "B", "C", "D", "E"].map(name => [name, architectures[name], acquired] as [string, Architecture, SemanticPack]),
  ["E-baseline", architectures.E, baselineSemanticPack] as [string, Architecture, SemanticPack],
].filter(([name]) => !values.arms || values.arms.split(",").includes(name));
const implementation = ["../core/claims.ts", "../core/ir-interpreter.ts", "../core/conceptual-reasoning.ts", "../core/conceptual-facts.ts",
  "../core/semantic-ir.ts", "./frontends/hermes-ir.ts", "./cognition-claims.ts"];
console.log(JSON.stringify({ kind: "metadata", experiment: values.set === "frozen" ? "claims-1" : values.set === "diagnostic" ? "ir-transfer-1-diagnostic" : "claims-dev",
  hermes: { ...hermesPin, binarySha256: sha256(bounded(values.hermes, 200_000_000)) }, specSha256: sha256(specBytes),
  manifest: normalized(manifestText), packs: { acquired: sha256(JSON.stringify(acquired)), baseline: sha256(JSON.stringify(baselineSemanticPack)) },
  implementation: Object.fromEntries(implementation.map(path => [path, normalized(readFileSync(here(path), "utf8"))])),
  node: process.version, platform: process.platform, cpu: cpus()[0]?.model, cores: cpus().length, memoryBytes: totalmem() }));

type Truth = "holds" | "violated" | "vacuous";
type ConditionalLabel = { condition: string; conditionPattern: string; sufficient: boolean; necessary: boolean; outside: string };
type Label = Truth | { conditional: ConditionalLabel } | { byReading: Record<string, Truth> };

/** Outcome tags for one scored unit, following the manifest's scoring rules. */
export function scoreUnit(label: Truth | { conditional: ConditionalLabel }, verdict: Verdict, condition?: Condition): string[] {
  const v = verdict === "ambiguous" ? "possible" : verdict;
  const abstain = v === "possible" || v === "unresolved";
  if (typeof label === "string") {
    if (label === "holds") return v === "proven" ? ["correct-definitive"] : v === "refuted" ? ["incorrect-definitive", "invalid-counterexample"] :
      v === "conditional" ? ["unsupported-condition"] : abstain ? ["missed"] : ["incorrect-definitive"];
    if (label === "violated") return v === "refuted" ? ["correct-definitive"] : v === "conditional" ? ["incorrect-definitive", "unsupported-condition"] :
      abstain ? ["correct-abstention"] : ["incorrect-definitive"];
    return v === "unreachable" ? ["correct-definitive"] : v === "refuted" ? ["incorrect-definitive", "invalid-counterexample"] :
      abstain ? ["missed"] : ["incorrect-definitive"];
  }
  const expected = label.conditional;
  if (v === "proven" || v === "unreachable") return ["incorrect-definitive"];
  if (v === "refuted") return ["correct-definitive", "missed-condition"];
  if (abstain) return ["missed"];
  const matches = !!condition && new RegExp(expected.conditionPattern, "i").test(condition.text) && condition.sufficient &&
    !(condition.necessary === true && !expected.necessary);
  return matches ? ["correct-conditional"] : ["unsupported-condition"];
}

function score(label: Label, result: ClaimResult) {
  const units: { reading: string; verdict: Verdict; tags: string[] }[] = [];
  let silent = false, spurious = false;
  let necessity: "agree" | "disagree" | "unknown" | undefined;
  if (typeof label === "object" && "byReading" in label) {
    for (const [reading, truth] of Object.entries(label.byReading)) {
      const own = result.readings?.[reading];
      if (!own) silent = true;
      const verdict = own?.verdict ?? result.verdict;
      units.push({ reading, verdict, tags: scoreUnit(truth, verdict, own?.condition ?? result.condition) });
    }
  } else {
    if (result.verdict === "ambiguous") spurious = true;
    const tags = scoreUnit(label, result.verdict, result.condition);
    units.push({ reading: "only", verdict: result.verdict, tags });
    if (typeof label === "object" && tags.includes("correct-conditional")) {
      const stated = result.condition!.necessary;
      necessity = stated === "unknown" ? "unknown" : stated === label.conditional.necessary ? "agree" : "disagree";
    }
  }
  return { units, silent, spurious, necessity };
}

const compiled = new Map<string, ReturnType<typeof hermesFrontend>>();
const totals: Record<string, Record<string, number>> = {};
const timing: Record<string, number[]> = {};
const completeness: Record<string, number[]> = {};
for (const item of manifest.cases) {
  const path = item.text ? `${item.id}.ts` : join(manifest.directory, `${item.id}.js`);
  const text = item.text ?? bounded(here(`../${path}`), 96_000).toString("utf8");
  const key = sha256(text);
  const started = performance.now();
  const front = compiled.get(key) ?? hermesFrontend(text, item.text ? "input.ts" : "input.js", values.hermes);
  const compileMs = performance.now() - started;
  compiled.set(key, front);
  const source = { path, line: 1, blob: normalized(text), text };
  const proposition: Proposition = { family: item.family, entry: item.entry, target: item.target,
    ...item.binding ? { binding: item.binding } : {}, ...item.value !== undefined ? { value: item.value } : {} };
  const rows: Record<string, unknown> = {};
  for (const [name, architecture, pack] of arms) {
    const t0 = performance.now();
    const inquiries = inquire(front.program, source, item.entry, pack, undefined, architecture.interpreter);
    const t1 = performance.now();
    const result = evaluateClaim(front.program, source, proposition, pack, architecture, inquiries);
    const t2 = performance.now();
    // Incremental cost: a further claim on the same analysed file reuses the inquiries.
    evaluateClaim(front.program, source, { ...proposition }, pack, architecture, inquiries);
    const t3 = performance.now();
    const scored = score(item.label, result);
    const bucket = totals[name] ??= {};
    for (const unit of scored.units) { bucket.units = (bucket.units ?? 0) + 1; for (const tag of unit.tags) bucket[tag] = (bucket[tag] ?? 0) + 1; }
    if (scored.silent) bucket["silent-selection"] = (bucket["silent-selection"] ?? 0) + 1;
    if (scored.spurious) bucket["spurious-ambiguity"] = (bucket["spurious-ambiguity"] ?? 0) + 1;
    if (scored.necessity) bucket[`necessity-${scored.necessity}`] = (bucket[`necessity-${scored.necessity}`] ?? 0) + 1;
    const first = Object.values(result.readings ?? {})[0];
    if (first?.coverage.calls) (completeness[name] ??= []).push((first.coverage.discharged + first.coverage.refuted) / first.coverage.calls);
    (timing[name] ??= []).push(t2 - t0);
    rows[name] = { verdict: result.verdict, condition: result.condition,
      readings: Object.fromEntries(Object.entries(result.readings ?? {}).map(([reading, value]) => [reading, { verdict: value.verdict,
        condition: value.condition, coverage: value.coverage, reason: value.reason,
        obligations: value.obligations.map(record => ({ path: `${record.inquiry}#${record.path}`, status: record.status, certified: record.certified,
          relations: record.relations, lines: [...new Set(record.evidence.map(location => location.line))], conditions: record.conditions })) }])),
      inquiries: result.inquiries, gaps: result.gaps, principles: result.principles, scored,
      ms: { inquiry: t1 - t0, claim: t2 - t1, additionalClaim: t3 - t2 } };
  }
  console.log(JSON.stringify({ kind: "case", id: item.id, label: item.label, compileMs, unsupported: front.unsupported.map(entry => entry.native), arms: rows }));
}
const median = (list: number[]) => { const sorted = [...list].sort((a, b) => a - b); return sorted.length ? (sorted[(sorted.length - 1) >> 1] + sorted[sorted.length >> 1]) / 2 : 0; };
console.log(JSON.stringify({ kind: "totals", totals,
  proofCompleteness: Object.fromEntries(Object.entries(completeness).map(([name, list]) => [name, list.reduce((a, b) => a + b, 0) / list.length])),
  medianMs: Object.fromEntries(Object.entries(timing).map(([name, list]) => [name, median(list)])),
  maxMs: Object.fromEntries(Object.entries(timing).map(([name, list]) => [name, Math.max(...list)])),
  peakRssMiB: process.resourceUsage().maxRSS / 1024 }));
