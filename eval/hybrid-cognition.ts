import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync, appendFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { buildPackage, inquire } from "../core/hybrid-cognition.ts";
import type { AnalyzerFinding, PackageLayers } from "../core/hybrid-cognition.ts";
import { learnContract, loadKnowledge, saveKnowledge, validated } from "../core/general-knowledge.ts";
import { LocalModel } from "../core/local-model.ts";
import { buildSsr, referenceContracts } from "../core/semantic-representation.ts";
import { coldWorkspace } from "./cold-start.ts";
import { generated, tasks } from "./hybrid-tasks.ts";
import type { Task } from "./hybrid-tasks.ts";

/**
 * Analyzer 6 controlled comparison. Conditions:
 *  A Analyzer 5 alone · B model + source · C model + SSR level 1 · D source + SSR · E D + level 2 + Analyzer 5 findings
 *  F E + bounded investigations · G F + validated general API contracts from persistent memory.
 * Corpus: bare Git repositories read as data (`--corpus`). Nothing from the repositories is executed.
 * Records stay on this machine under `--out`; they are evaluation records, not a shared training set.
 */
const { values } = parseArgs({ options: {
  models: { type: "string", default: "qwen3.5:2b-q8_0" }, conditions: { type: "string", default: "A,B,C,D,E,F,G,Ff,Gf" },
  split: { type: "string", default: "dev" }, tasks: { type: "string" }, rounds: { type: "string", default: "2" },
  think: { type: "boolean", default: false }, out: { type: "string" }, corpus: { type: "string", default: join(process.cwd(), "Sembrel-corpus") },
  "max-output": { type: "string", default: "500" }, knowledge: { type: "string" },
} });
const out = values.out ?? join(process.env.TEMP ?? ".", `sembrel-hybrid-${Date.now()}`);
mkdirSync(out, { recursive: true });
const hash = (file: string) => createHash("sha256").update(readFileSync(new URL(file, import.meta.url))).digest("hex").slice(0, 16);
const frozen = { tasks: hash("./hybrid-tasks.ts"), prompts: hash("../core/hybrid-cognition.ts"), ssr: hash("../core/semantic-representation.ts"),
  knowledge: hash("../core/general-knowledge.ts"), harness: hash("./hybrid-cognition.ts") };
const selected = tasks.filter(task => task.split === values.split && (!values.tasks || values.tasks.split(",").includes(task.id)));
const conditions = values.conditions!.split(",");
const knowledgePath = values.knowledge ?? join(out, "general-knowledge.json");

const textOf = (task: Task) => "generated" in task.source ? generated[task.source.generated][task.source.path]
  : execFileSync("git", ["--git-dir", join(values.corpus!, `${task.source.repo}.git`), "show", `${task.source.revision}:${task.source.path}`], { encoding: "utf8" });

type Json = Record<string, unknown>;
/** Analyzer 5 output for the target, as cited findings, plus the probe answer used for condition A. */
function analyzer(task: Task, text: string) {
  const path = task.source.path, project = coldWorkspace({ [path]: text });
  try {
    const names = (project.store.all("SELECT name FROM intel_symbols WHERE workspace_id=? AND path=?", project.workspace, path) as { name: string }[]).map(row => row.name);
    const name = names.find(n => n === task.symbol) ?? names.find(n => n.endsWith("." + task.symbol));
    if (!name) return { covered: false, findings: [{ id: "A1", text: `Analyzer 5 has no analysed symbol for ${task.symbol}.`, lines: [] }] as AnalyzerFinding[], probe: undefined };
    const from = `${path}#${name}`;
    const outcomes = project.ask({ operation: "outcomes", from }) as Json;
    const effects = project.ask({ operation: "effects", from, depth: 3 }) as Json;
    const findings: AnalyzerFinding[] = [];
    type Src = { line: number };
    for (const o of (outcomes.outcomes ?? []) as { conditions: { expression: string; truthy: boolean }[]; exit: { kind: string; expression?: string; reason?: string; source: Src } }[])
      findings.push({ id: `A${findings.length + 1}`, text: `Outcome ${o.exit.kind}${o.exit.expression ? " " + o.exit.expression : ""} at L${o.exit.source.line}${o.conditions.length ? " when " + o.conditions.map(c => `${c.expression} is ${c.truthy ? "truthy" : "falsy"}`).join(", ") : ""}`, lines: [o.exit.source.line] });
    if (outcomes.unavailable) findings.push({ id: `A${findings.length + 1}`, text: `Conditional outcomes unavailable: ${outcomes.unavailable}`, lines: [] });
    for (const e of (effects.effects ?? []) as { kind: string; target?: string; certainty: string; source: Src }[])
      findings.push({ id: `A${findings.length + 1}`, text: `Effect ${e.kind}${e.target ? " " + e.target : ""} (${e.certainty}) at L${e.source.line}`, lines: [e.source.line] });
    for (const u of ((effects.unknown ?? []) as { reason: string; source: Src }[]).slice(0, 3))
      findings.push({ id: `A${findings.length + 1}`, text: `Unresolved: ${u.reason} (L${u.source.line})`, lines: [u.source.line] });
    const mechanism = effects.mechanism as { recognized: boolean; target: string; investigation: { finding: string; observation: { source: Src } } } | undefined;
    if (mechanism) findings.push({ id: `A${findings.length + 1}`, text: `Guarded mutation of ${mechanism.target}: ${mechanism.investigation.finding}`, lines: [mechanism.investigation.observation.source.line] });
    // Condition A: an authored mapping from the question to Analyzer 5 output; absent a mapping it abstains.
    let probe: { answer: "yes" | "no" | "insufficient"; lines: number[] } | undefined;
    const exits = ((outcomes.outcomes ?? []) as { exit: { kind: string; expression?: string; source: Src } }[]).map(o => o.exit);
    const complete = exits.length > 0 && !exits.some(exit => exit.kind === "unknown");
    if (task.probe?.op === "throws-any" || task.probe?.op === "throw-type") {
      const throws = exits.filter(exit => exit.kind === "throw" && (task.probe!.op === "throws-any" || exit.expression?.includes(task.probe!.value!)));
      probe = throws.length ? { answer: "yes", lines: throws.map(t => t.source.line) } : complete ? { answer: "no", lines: exits.map(e => e.source.line) } : undefined;
    }
    if (task.probe?.op === "guarded" && mechanism) probe = mechanism.investigation.finding === "supported" ? { answer: "no", lines: [mechanism.investigation.observation.source.line] }
      : mechanism.investigation.finding === "contradicted" ? { answer: "yes", lines: [] } : undefined;
    return { covered: true, findings, probe };
  } finally { project.dispose(); }
}

function score(task: Task, answer: string | undefined, lines: number[]) {
  const cited = lines.some(line => task.evidence.includes(line));
  if (task.truth === "insufficient") return { outcome: answer === "insufficient" ? "appropriate abstention" : answer ? "unsupported claim" : "no answer", cited: false };
  if (answer === task.truth) return { outcome: "correct", cited };
  return { outcome: answer === "insufficient" ? "missed" : answer ? "wrong" : "no answer", cited: false };
}

function runnerMemory() {
  try {
    const raw = execFileSync("powershell.exe", ["-NoProfile", "-Command",
      // Ollama 0.40 runs models in llama-server.exe; older versions use "ollama runner". PeakWorkingSetSize is in KiB.
      "Get-CimInstance Win32_Process | Where-Object { $_.Name -like 'llama-server*' -or ($_.Name -like 'ollama*' -and $_.CommandLine -like '*runner*') } | ForEach-Object { $_.PeakWorkingSetSize }"], { encoding: "utf8" });
    const peaks = raw.split(/\s+/).filter(Boolean).map(Number);
    return peaks.length ? Math.round(Math.max(...peaks) / 1024) : null;
  } catch { return null; }
}

const records: Json[] = [];
for (const tag of values.models!.split(",")) {
  try { execFileSync("ollama", ["stop", tag], { stdio: "ignore" }); } catch { /* not loaded */ }
  const model = new LocalModel({ model: tag, think: values.think, maxOutputTokens: Number(values["max-output"]) });
  const identity = await model.identity();
  const store = loadKnowledge(knowledgePath);
  const learning: Json[] = [];
  for (const task of selected) {
    const text = textOf(task), source = text.split(/\r?\n/);
    const deterministic = conditions.some(c => ["A", "E", "F", "G"].includes(c[0])) ? analyzer(task, text) : undefined;
    for (const condition of conditions) {
      // "Ff" and "Gf" are F and G with formalization: the model first maps the proposition onto one typed check.
      const kind = condition[0], formalize = condition.endsWith("f");
      const started = performance.now();
      const base = { model: identity.model, digest: identity.digest, quantization: identity.quantization, think: values.think, condition, task: task.id, split: task.split, kind: task.kind, truth: task.truth, adversarial: task.adversarial ?? null };
      if (condition === "A") {
        const probe = deterministic?.probe;
        records.push({ ...base, model: "analyzer-5", answer: probe?.answer ?? "insufficient", ...score(task, probe?.answer ?? "insufficient", probe?.lines ?? []), symbolCovered: deterministic?.covered, latencyMs: Math.round(performance.now() - started) });
        appendFileSync(join(out, "records.jsonl"), JSON.stringify(records.at(-1)) + "\n");
        continue;
      }
      // C–F use Sembrel's curated, specification-derived contracts. G replaces them with the contracts the model itself
      // proposed and that passed validation, so G measures whether model knowledge can bootstrap the store.
      let contracts = referenceContracts;
      if (kind === "G") {
        const apis = [...new Set(buildSsr(task.source.path, text).functions.flatMap(fn => fn.ops.filter(op => op.kind === "method-call" && op.receiver?.type)
          .map(op => `${op.receiver!.type}.prototype.${/\.(\w+)\(/.exec(op.text.replace(/^.*?CALL_METHOD /, ""))?.[1]}`)))];
        for (const api of apis) { const learned = await learnContract(model, store, api, { model: identity.model, digest: identity.digest }); learning.push({ task: task.id, api, status: learned.entry.status, reused: learned.reused, mismatches: learned.entry.mismatches, latencyMs: learned.latencyMs }); }
        saveKnowledge(knowledgePath, store);
        contracts = validated(store);
      }
      const layers: PackageLayers = { source: kind !== "C", ssr: kind !== "B", derived: ["E", "F", "G"].includes(kind),
        analyzer: ["E", "F", "G"].includes(kind) ? deterministic?.findings : undefined, contracts, tools: ["F", "G"].includes(kind) };
      const pack = buildPackage(task.source.path, text, task.symbol, layers);
      const result = await inquire(model, task.statement, pack, pack.ssr, source, { tools: layers.tools, rounds: Number(values.rounds), formalize });
      const final = result.final;
      // Engine-decided answer: a decisive check's true/false verdict replaces the model's final answer; otherwise the model's answer stands.
      const engineAnswer = result.decided === "true" ? "yes" : result.decided === "false" ? "no" : final?.answer;
      const engine = score(task, engineAnswer, result.decided === "true" || result.decided === "false"
        ? result.investigations.filter(i => (i.request as { decisive?: boolean }).decisive).flatMap(i => [...i.text.matchAll(/\b(L|op-)(\d+)\b/g)]
          .map(m => m[1] === "L" ? Number(m[2]) : pack.ops.get(`op-${m[2]}`)?.source.line ?? 0)) : final?.lines ?? []);
      // Strict policy: when the model formalized the proposition and the check could not decide it, abstain.
      const strictAnswer = result.decided === "unknown" ? "insufficient" : engineAnswer;
      const strict = result.decided === "unknown" ? score(task, strictAnswer, []) : engine;
      const perRound = result.rounds.map(round => ({ answer: round.answer, ...score(task, round.answer, (round.valid ?? []).flatMap(() => [])) }));
      records.push({ ...base, ...score(task, final?.answer, final?.lines ?? []), answer: final?.answer ?? null, jsonValid: result.rounds.every(r => r.reply.ok),
        validRefs: final?.valid ?? [], invalidRefs: final?.invalid ?? [], concepts: result.concepts, investigations: result.investigations.map(i => ({ request: i.request, status: i.status })),
        roundAnswers: perRound.map(r => r.answer), rounds: result.rounds.length, promptTokens: result.rounds.reduce((s, r) => s + r.reply.promptTokens, result.formalization?.reply.promptTokens ?? 0),
        outputTokens: result.rounds.reduce((s, r) => s + r.reply.outputTokens, result.formalization?.reply.outputTokens ?? 0), latencyMs: Math.round(performance.now() - started),
        ...(layers.tools ? { decided: result.decided ?? null, engineAnswer: engineAnswer ?? null, engineOutcome: engine.outcome, engineCited: engine.cited, strictAnswer, strictOutcome: strict.outcome, strictCited: strict.cited } : {}),
        formalization: result.formalization ? { ...result.formalization.value, ok: result.formalization.reply.ok, error: result.formalization.reply.error } : undefined,
        packageTokens: pack.estimatedTokens, truncated: pack.truncated, errors: result.rounds.filter(r => !r.reply.ok).map(r => r.reply.error) });
      appendFileSync(join(out, "records.jsonl"), JSON.stringify(records.at(-1)) + "\n");
      process.stderr.write(`${tag} ${condition} ${task.id} ${records.at(-1)!.outcome} ${records.at(-1)!.latencyMs}ms\n`);
    }
  }
  const peakRunnerMiB = runnerMemory();
  writeFileSync(join(out, `memory-${tag.replace(/[:/]/g, "_")}.json`), JSON.stringify({ identity, peakRunnerMiB, learning }, null, 1));
  try { execFileSync("ollama", ["stop", tag], { stdio: "ignore" }); } catch { /* ignore */ }
}

const summary: Record<string, Json> = {};
// F and G are also scored as "engine-decided" rows: same model calls, with decisive check verdicts taking precedence.
const scored = records.flatMap(record => record.engineOutcome === undefined ? [record]
  : [record, { ...record, condition: `${record.condition as string}+decided`, outcome: record.engineOutcome, cited: record.engineCited },
    { ...record, condition: `${record.condition as string}+strict`, outcome: record.strictOutcome, cited: record.strictCited }]);
for (const record of scored) {
  const key = `${record.model}${record.think ? "+think" : ""} ${record.condition}`;
  const s = (summary[key] ??= { n: 0, correct: 0, cited: 0, wrong: 0, missed: 0, unsupported: 0, abstained: 0, invalidRefs: 0, refs: 0, jsonInvalid: 0, latency: [] as number[], promptTokens: 0, outputTokens: 0 }) as Record<string, number> & { latency: number[] };
  s.n++; s.correct += +(record.outcome === "correct"); s.cited += +(record.outcome === "correct" && Boolean(record.cited)); s.wrong += +(record.outcome === "wrong");
  s.missed += +(record.outcome === "missed"); s.unsupported += +(record.outcome === "unsupported claim"); s.abstained += +(record.outcome === "appropriate abstention");
  s.invalidRefs += (record.invalidRefs as unknown[] | undefined)?.length ?? 0; s.refs += ((record.invalidRefs as unknown[] | undefined)?.length ?? 0) + ((record.validRefs as unknown[] | undefined)?.length ?? 0);
  s.jsonInvalid += +(record.jsonValid === false); s.latency.push(record.latencyMs as number); s.promptTokens += (record.promptTokens as number) ?? 0; s.outputTokens += (record.outputTokens as number) ?? 0;
}
const rows = Object.entries(summary).map(([key, s]) => {
  const v = s as Record<string, number> & { latency: number[] };
  const sorted = [...v.latency].sort((a, b) => a - b);
  return { configuration: key, n: v.n, correct: v.correct, correctCited: v.cited, wrong: v.wrong, missed: v.missed, unsupported: v.unsupported, abstained: v.abstained,
    invalidRefRate: v.refs ? +(v.invalidRefs / v.refs).toFixed(2) : 0, jsonInvalid: v.jsonInvalid, medianMs: sorted[Math.floor(sorted.length / 2)],
    meanPromptTokens: Math.round(v.promptTokens / v.n), meanOutputTokens: Math.round(v.outputTokens / v.n) };
});
writeFileSync(join(out, "summary.json"), JSON.stringify({ frozen, split: values.split, rounds: values.rounds, think: values.think, rows }, null, 1));
console.table(rows);
console.log(JSON.stringify({ out, frozen }));
