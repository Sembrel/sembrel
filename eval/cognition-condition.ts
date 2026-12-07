import { buildPackage, inquire, type AnalyzerFinding, type PackageLayers } from "../core/hybrid-cognition.ts";
import { learnContract, validated, type KnowledgeStore } from "../core/general-knowledge.ts";
import { buildSsr, referenceContracts } from "../core/semantic-representation.ts";
import type { ModelIdentity } from "../core/local-model.ts";
import { coldWorkspace } from "./cold-start.ts";
import type { Task } from "./hybrid-tasks.ts";
import type { ResearchModel } from "./cognition-inference.ts";
import type { Condition } from "./cognition-plan.ts";

// Baseline adapter carried forward from the frozen eval/hybrid-cognition.ts comparator.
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

export async function evaluateCondition(model: ResearchModel, identity: ModelIdentity, task: Task, text: string, condition: Condition, rounds: number) {
  const kind = condition[0];
  const deterministic = ["A", "E", "F", "G"].includes(kind) ? analyzer(task, text) : undefined;
  if (kind === "A") {
    const answer = deterministic?.probe?.answer ?? "insufficient";
    return { answer, ...score(task, answer, deterministic?.probe?.lines ?? []), status: "answered", symbolCovered: deterministic?.covered };
  }
  let contracts = referenceContracts;
  let contractCandidates = 0;
  let acceptedContracts = 0;
  if (kind === "G") {
    // Task-local contracts make a G case independent of execution order, shards, and resumed work.
    const store: KnowledgeStore = { entries: [] };
    const apis = [...new Set(buildSsr(task.source.path, text).functions.flatMap(fn => fn.ops
      .filter(op => op.kind === "method-call" && op.receiver?.type)
      .map(op => `${op.receiver!.type}.prototype.${/\.(\w+)\(/.exec(op.text.replace(/^.*?CALL_METHOD /, ""))?.[1]}`)))].sort();
    contractCandidates = apis.length;
    for (const api of apis.slice(0, 4)) {
      if (model.caseSignal?.aborted) break;
      await learnContract(model, store, api, identity);
    }
    contracts = validated(store);
    acceptedContracts = contracts.length;
  }
  const layers: PackageLayers = { source: kind !== "C", ssr: kind !== "B", derived: Boolean(deterministic),
    analyzer: deterministic?.findings, contracts, tools: kind === "F" || kind === "G" };
  const pack = buildPackage(task.source.path, text, task.symbol, layers);
  const result = await inquire(model, task.statement, pack, pack.ssr, text.split(/\r?\n/), {
    tools: layers.tools, rounds, formalize: condition.endsWith("f"), signal: model.caseSignal,
  });
  const validAnswer = (answer: string | undefined) => answer === "yes" || answer === "no" || answer === "insufficient";
  const final = result.final;
  const answer = validAnswer(final?.answer) ? final?.answer : undefined;
  const decided = result.decided === "true" || result.decided === "false";
  const engineAnswer = decided ? (result.decided === "true" ? "yes" : "no") : answer;
  const engineLines = decided ? result.investigations.filter(item => (item.request as { decisive?: boolean }).decisive)
    .flatMap(item => Array.from(item.text.matchAll(/\b(L|op-)(\d+)\b/g), match => match[1] === "L"
      ? Number(match[2]) : pack.ops.get(`op-${match[2]}`)?.source.line ?? 0)) : result.final?.lines ?? [];
  const engine = score(task, engineAnswer, engineLines);
  const strict = result.decided === "unknown" ? score(task, "insufficient", []) : engine;
  const replies = [...result.rounds.map(round => round.reply), ...(result.formalization ? [result.formalization.reply] : [])];
  return { answer: answer ?? null, ...score(task, answer, result.final?.lines ?? []),
    status: answer ? "answered" : model.attempts.findLast(status => status !== "answered") ??
      (result.rounds.some(round => round.reply.ok && !validAnswer(round.answer)) ? "malformed" : "unanswered"),
    validRefs: result.final?.valid.length ?? 0, invalidRefs: result.final?.invalid.length ?? 0,
    rounds: result.rounds.map(round => ({ answer: validAnswer(round.answer) ? round.answer : null,
      valid: round.reply.ok && validAnswer(round.answer) })),
    promptTokens: replies.reduce((sum, reply) => sum + reply.promptTokens, 0),
    outputTokens: replies.reduce((sum, reply) => sum + reply.outputTokens, 0),
    decided: result.decided ?? null, engine, strict, contractCandidates, acceptedContracts };
}
