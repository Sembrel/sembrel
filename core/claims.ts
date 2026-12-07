import { evaluateConceptFacts, storedReuse, type Clause, type ConceptRule, type World } from "./conceptual-reasoning.ts";
import type { Fact, Location, Relation } from "./conceptual-facts.ts";
import { inquire, type ConditionLiteral, type Inquiry, type InterpreterOptions, type PathObservation } from "./ir-interpreter.ts";
import type { SemanticPack } from "./semantic-contracts.ts";
import type { IrProgram } from "./semantic-ir.ts";
import type { Evidence } from "./intelligence.ts";

/**
 * Checkpoint 5 research: structured behavioural claims over the IR interpreter.
 *
 * A claim is a proposition about one target callable, quantified over its normally completing calls under stated
 * assumptions. It may have materially different readings; each reading is evaluated separately and disagreement is
 * reported as ambiguity, never resolved silently. Verdicts are a lattice of epistemic states:
 *   proven       every call in scope is shown to satisfy every obligation
 *   refuted      a certified counterexample exists (a realizable call that violates it)
 *   conditional  a caller-checkable condition is shown sufficient (necessity reported separately)
 *   possible     some call may violate it, but no counterexample is certified
 *   unresolved   evidence is missing or a call in scope could not be analysed
 *   unreachable  no call in scope completes normally (the proposition is vacuous)
 *   ambiguous    readings disagree
 * Nothing here is executed, and nothing here changes approved knowledge.
 */

export type Verdict = "proven" | "refuted" | "conditional" | "possible" | "unresolved" | "unreachable" | "ambiguous";
export type Family = "stored-value-reuse" | "binding-postcondition" | "return-postcondition";
export type Primitive = string | number | boolean | null;
export interface Proposition {
  family: Family;
  entry: string;
  /** "entry", "returned" (the returned closure) or "returned.<property>" (a function property of the returned object). */
  target: string;
  binding?: string;
  value?: Primitive;
}
export interface Architecture {
  name: string;
  world: World;
  interpreter: InterpreterOptions;
  /** Evaluate the identity and hit readings of stored-value reuse separately. */
  readings: boolean;
  /** Report a vacuous proposition as unreachable instead of leaving it without findings. */
  vacuity: boolean;
  /** "prefix": the Checkpoint 4 convention (conditions of the entry path that returned the callable). "literals": discovery. */
  conditions: "prefix" | "literals";
  /** "checkpoint-4": the unchanged Checkpoint 4 reuse rule. "obligations": hit, miss and membership obligations. */
  reuse: "checkpoint-4" | "obligations";
  /** Count unresolved cache operations as unanalysed calls in scope. */
  coverage: boolean;
}

export const architectures: Record<string, Architecture> = {
  A: { name: "A: Checkpoint 4 rules, closed world", world: "closed", interpreter: { observe: true }, readings: false, vacuity: false,
    conditions: "prefix", reuse: "checkpoint-4", coverage: false },
  B: { name: "B: A with readings, vacuity and obligations, closed world", world: "closed", interpreter: { readings: true }, readings: true,
    vacuity: true, conditions: "prefix", reuse: "obligations", coverage: false },
  C: { name: "C: open world, certified counterexamples, coverage and condition discovery", world: "open",
    interpreter: { readings: true, certify: true }, readings: true, vacuity: true, conditions: "literals", reuse: "obligations", coverage: true },
  D: { name: "D: A with identity, state and coercion modelling, closed world", world: "closed", interpreter: { observe: true, identity: true, coercion: true },
    readings: false, vacuity: false, conditions: "prefix", reuse: "checkpoint-4", coverage: false },
  E: { name: "E: all of the above", world: "open", interpreter: { readings: true, certify: true, identity: true, coercion: true },
    readings: true, vacuity: true, conditions: "literals", reuse: "obligations", coverage: true },
};

/** Reasoning principles applied by the evaluation, as data with their sources. */
export const principles = [
  { id: "open-world", statement: "A missing observation is not evidence that an operation did not occur. Only a certified negative fact refutes.",
    source: "Reiter, On closed world data bases (1978)" },
  { id: "certified-counterexample", statement: "A counterexample is reported only for a path whose branch assumptions concern caller-chosen values, whose history options are observable, and whose opaque operations run caller-chosen code.",
    source: "O'Hearn, Incorrectness logic (POPL 2020), doi:10.1145/3371078; Clarke et al., counterexample-guided abstraction refinement (JACM 2003), doi:10.1145/876638.876643" },
  { id: "caller-choice", statement: "The caller chooses arguments and callbacks. A counterexample may choose a callback that does nothing; a proof must allow any callback, including reentry.",
    source: "Kristensen and Møller, reasonably-most-general clients for JavaScript library analysis" },
  { id: "creation-order", statement: "An allocation made during a call is distinct from every reference that existed before it.",
    source: "Balakrishnan and Reps, recency abstraction (SAS 2006), doi:10.1007/11823230_15" },
  { id: "observable-history", statement: "An earlier call leaves a binding value only if the value persists past caller code or the end of that call.", source: "this work" },
  { id: "escape", statement: "A value handed to caller code may be changed whenever caller code runs, including between calls.", source: "this work" },
  { id: "store-invariant", statement: "A private collection written only by the inquired function holds only what its explored calls store, when every explored call is complete.", source: "this work" },
  { id: "sufficiency", statement: "A condition is sufficient when every analysed call consistent with it satisfies the proposition, and necessary when every call violating it is refuted.",
    source: "Cousot, Cousot, Fähndrich and Logozzo, automatic inference of necessary preconditions (VMCAI 2013), doi:10.1007/978-3-642-35873-9_10" },
  { id: "vacuity", statement: "A proposition with no normally completing call in scope is vacuous and is reported as unreachable, not proven.",
    source: "Beer, Ben-David, Eisner and Rodeh, efficient detection of vacuity (1997)" },
] as const;

type Status = "discharged" | "refuted" | "uncertain" | "unresolved";
export interface ObligationRecord {
  reading: string; inquiry: string; path: number; obligation: string; status: Status | "missing-evidence";
  relations: Relation[]; evidence: Location[]; certified: boolean; conditions: string[];
}
export interface Condition { text: string; sufficient: true; necessary: boolean | "unknown" }
export interface ReadingResult {
  verdict: Exclude<Verdict, "ambiguous">;
  condition?: Condition;
  coverage: { calls: number; discharged: number; refuted: number; uncertain: number; unresolved: number };
  obligations: ObligationRecord[];
  reason: string;
}
export interface ClaimResult {
  proposition: Proposition;
  architecture: string;
  verdict: Verdict;
  condition?: Condition;
  readings?: Record<string, ReadingResult>;
  inquiries: string[];
  assumptions: string[];
  gaps: string[];
  principles: string[];
}

const c = (relation: Relation, ...variables: string[]): Clause => ({ relation, variables });
const stores = { instance: ["storesAfter", "mayStoreAfter", "noStoreAfter"], binding: ["storesToBinding", "mayStoreToBinding", "noStoreToBinding"] } as const;

/** Stored-value reuse under one identity reading, optionally with the membership reading of a hit. */
export function reuseRule(identity: "instance" | "binding", membership: boolean): ConceptRule {
  const [positive, possible, negative] = stores[identity];
  const complete = c("complete", "alternative");
  return {
    id: `stored-value-reuse/${identity}${membership ? "/membership" : ""}`, version: 2, roles: ["probe", "resource", "key", "stored"],
    match: [c("lookup", "witness", "probe", "resource", "key", "stored"), c("hit", "witness", "probe"), c("returns", "witness", "stored"), c("complete", "witness")],
    obligations: [
      { scope: c("hit", "alternative", "probe"), complete, required: [c("returns", "alternative", "stored")],
        uncertain: [c("mayReturn", "alternative", "stored")], refuting: [c("returnsNot", "alternative", "stored")] },
      // The collection and key are those of this call's own lookup at the probe: one probe site may consult different
      // allocations on different calls (a rebound binding), and the finding's witness names only one of them.
      { scope: c("miss", "alternative", "probe"), complete,
        required: [c(positive, "alternative", "probe", "probed", "probedKey", "produced"), c("returns", "alternative", "produced")],
        uncertain: [c(possible, "alternative", "probe", "probed", "probedKey", "produced"), c("returns", "alternative", "produced")],
        refuting: [c(negative, "alternative", "probe", "probed", "probedKey", "none")] },
      ...membership ? [{ scope: c("sentinelProbe", "alternative", "probe"), complete,
        forbidden: [c("lookup", "alternative", "probe", "probed", "probedKey", "found"), c("storesUndefined", "probed")],
        excluded: [c("lookup", "alternative", "probe", "probed", "probedKey", "found"), c("neverStoresUndefined", "probed")] }] : [],
    ],
  };
}
export const bindingPostcondition: ConceptRule = {
  id: "binding-postcondition", version: 1, roles: ["resource", "value"], match: [c("asserts", "resource", "value")],
  obligations: [{ scope: c("quantified", "alternative"), complete: c("complete", "alternative"),
    required: [c("exitValue", "alternative", "resource", "value")], uncertain: [c("mayExitValue", "alternative", "resource", "value")],
    refuting: [c("exitNotValue", "alternative", "resource", "value")] }],
};
export const returnPostcondition: ConceptRule = {
  id: "return-postcondition", version: 1, roles: ["value"], match: [c("assertsReturn", "value")],
  obligations: [{ scope: c("quantified", "alternative"), complete: c("complete", "alternative"),
    required: [c("returns", "alternative", "value")], uncertain: [c("mayReturn", "alternative", "value")],
    refuting: [c("returnsNot", "alternative", "value")] }],
};

const literalId = (value: Primitive) => `literal:${JSON.stringify(value)}`;

/** Select the inquiries of a target. Speculative inquiries are never in scope. */
export function selectInquiries(inquiries: Inquiry[], proposition: Proposition) {
  const { entry, target } = proposition;
  return inquiries.filter(item => !item.speculative && (target === "entry" ? item.label === entry :
    target === "returned" ? item.label.startsWith(`${entry}() → `) && !item.label.includes(`→ ${entry}().`) :
    item.label.startsWith(`${entry}() → ${entry}().${target.slice("returned.".length)} #`)));
}

interface Unit { key: string; inquiry: number; path: number; status: Status; certified: boolean; literals: ConditionLiteral[]; conditions: string[] }

/** Facts the claim layer derives from per-path observations: postcondition evidence, normal scope, and returns for hits. */
function claimFacts(inquiry: Inquiry, proposition: Proposition, world: World): { facts: Fact[]; dropped: Set<number> } {
  const observations = inquiry.observations ?? [];
  const exits = inquiry.facts.exits ?? [];
  // An infeasible call still shows which lookup the code treats as its cache (the witness), so its facts stay for
  // subject identification; its obligations are not counted (see evaluateReading).
  const dropped = new Set(observations.filter(item => item.infeasible).map(item => item.path));
  const normal = (path: number) => exits.find(exit => exit.path === path)?.kind !== "throw";
  const kept = (path: number) => !dropped.has(path) && normal(path);
  const facts: Fact[] = inquiry.facts.facts.filter(fact => !relationHasPath(fact.relation) || normal(Number(fact.values[0])));
  for (const exit of exits) if (exit.kind !== "throw" && !dropped.has(exit.path))
    facts.push({ relation: "quantified", values: [exit.path], evidence: [] });
  const certainlyDiffers = (observation: PathObservation, id: string, kind: string, asserted: string) =>
    observation.certified && (kind === "literal" ? id !== asserted : kind === "arbitrary" || kind === "object" && asserted.startsWith("literal:"));
  const byPath = new Map(observations.map(item => [item.path, item]));
  if (proposition.family === "return-postcondition" && proposition.value !== undefined) {
    const asserted = literalId(proposition.value);
    facts.push({ relation: "assertsReturn", values: [asserted], evidence: [] });
    for (const observation of observations) {
      if (!kept(observation.path) || !observation.returned) continue;
      const { id, kind, at } = observation.returned;
      if (id === asserted) continue;
      if (world === "open" && certainlyDiffers(observation, id, kind, asserted)) facts.push({ relation: "returnsNot", values: [observation.path, asserted], evidence: [at] });
      if (kind !== "literal") facts.push({ relation: "mayReturn", values: [observation.path, asserted], evidence: [at] });
    }
  }
  if (proposition.family === "binding-postcondition" && proposition.binding && proposition.value !== undefined) {
    const asserted = literalId(proposition.value);
    facts.push({ relation: "asserts", values: [proposition.binding, asserted], evidence: [] });
    for (const observation of observations) {
      if (!kept(observation.path) || observation.exit !== "return") continue;
      const held = observation.bindings.filter(item => item.name === proposition.binding);
      if (!held.length) continue;
      const at = observation.returned?.at ? [observation.returned.at] : [];
      if (held.every(item => item.kind === "literal" && item.id === asserted))
        facts.push({ relation: "exitValue", values: [observation.path, proposition.binding, asserted], evidence: at });
      else if (world === "open" && held.length === 1 && certainlyDiffers(observation, held[0].id, held[0].kind, asserted))
        facts.push({ relation: "exitNotValue", values: [observation.path, proposition.binding, asserted], evidence: at });
      if (held.some(item => item.kind !== "literal")) facts.push({ relation: "mayExitValue", values: [observation.path, proposition.binding, asserted], evidence: at });
    }
  }
  if (proposition.family === "stored-value-reuse") {
    // A hit returning a different stored value (a later lookup of the same key) may still be the same value.
    for (const fact of inquiry.facts.facts) {
      if (fact.relation !== "hit" || !kept(fact.values[0])) continue;
      const observation = byPath.get(fact.values[0]);
      const stored = `stored:${fact.values[1]}`;
      if (observation?.returned && observation.returned.id !== stored)
        facts.push({ relation: "mayReturn", values: [fact.values[0], stored], evidence: [observation.returned.at] });
    }
  }
  return { facts, dropped };
}
const relationHasPath = (relation: Relation) => !["storesUndefined", "neverStoresUndefined", "asserts", "assertsReturn", "reuse"].includes(relation);

/** Evaluate one reading (rule) across the selected inquiries and return per-call units and obligation records. */
function evaluateReading(selected: Inquiry[], proposition: Proposition, architecture: Architecture, rule: ConceptRule, reading: string) {
  const units: Unit[] = [];
  const records: ObligationRecord[] = [];
  let findings = 0;
  for (const [index, inquiry] of selected.entries()) {
    const { facts, dropped } = claimFacts(inquiry, proposition, architecture.world);
    const observations = new Map((inquiry.observations ?? []).map(item => [item.path, item]));
    const result = evaluateConceptFacts(facts, rule, architecture.world);
    findings += result.findings.length;
    const statuses = new Map<number, Status>();
    const rank: Status[] = ["discharged", "uncertain", "unresolved", "refuted"];
    const merge = (path: number, status: Status) => {
      const previous = statuses.get(path);
      if (!previous || rank.indexOf(status) > rank.indexOf(previous)) statuses.set(path, status);
    };
    for (const finding of result.findings) for (const item of finding.inquiries) {
      if (item.path === undefined || dropped.has(item.path)) continue;
      const status: Status = item.status === "discharged" ? "discharged" : item.status === "counterexample" ? "refuted" :
        item.status === "unresolved-relation" ? "uncertain" : "unresolved";
      merge(item.path, status);
      const observation = observations.get(item.path);
      records.push({ reading, inquiry: inquiry.label, path: item.path, obligation: `${rule.id}#${item.relations.join("+")}`,
        status: item.status === "missing-evidence" ? "missing-evidence" : status, relations: item.relations, evidence: item.evidence,
        certified: observation?.certified ?? false, conditions: [...inquiry.conditions, ...observation?.conditions.slice(inquiry.conditions.length) ?? []] });
    }
    if (architecture.coverage) for (const observation of observations.values())
      if (!dropped.has(observation.path) && observation.exit !== "throw" && observation.unresolvedCalls.length && !statuses.has(observation.path))
        merge(observation.path, "unresolved");
    for (const [path, status] of statuses) {
      const observation = observations.get(path);
      units.push({ key: `${index}:${path}`, inquiry: index, path, status, certified: observation?.certified ?? false,
        literals: observation?.literals ?? [], conditions: observation?.conditions ?? inquiry.conditions });
    }
    // Calls of an inquiry that complete (or stop unresolved) but on which the subject was never identified are not
    // covered by any obligation, so no proof may claim them.
    const reached = (inquiry.facts.exits ?? []).filter(exit => exit.kind !== "throw" && !dropped.has(exit.path));
    if (reached.length && !statuses.size) {
      const all = [...observations.values()].filter(item => reached.some(exit => exit.path === item.path));
      const common = (all[0]?.literals ?? []).filter(literal => all.every(item => item.literals.some(other => other.atom === literal.atom && other.holds === literal.holds)));
      units.push({ key: `${index}:*`, inquiry: index, path: -1, status: "unresolved", certified: false, literals: common, conditions: inquiry.conditions });
    }
  }
  return { units, records, findings };
}

/** Choose the weakest single caller-checkable literal that is sufficient, and classify its necessity. */
function discover(units: Unit[]): Condition | undefined {
  const candidates = new Map<string, ConditionLiteral>();
  for (const unit of units) for (const literal of unit.literals) candidates.set(`${literal.atom}|${literal.holds}`, literal);
  let best: { condition: Condition; size: number } | undefined;
  for (const literal of candidates.values()) {
    const consistent = (unit: Unit, holds: boolean) => !unit.literals.some(item => item.atom === literal.atom && item.holds !== holds);
    const within = units.filter(unit => consistent(unit, literal.holds));
    if (!within.length || within.some(unit => unit.status !== "discharged")) continue;
    if (!within.some(unit => unit.literals.some(item => item.atom === literal.atom && item.holds === literal.holds))) continue;
    const outside = units.filter(unit => consistent(unit, !literal.holds));
    if (!outside.length) continue;
    // Not necessary only when a certified call that explicitly violates the condition satisfies the proposition. A call
    // that never tested the condition does not show that a violating call is realizable on it (post-freeze correction).
    const necessary = outside.every(unit => unit.status === "refuted") ? true :
      outside.some(unit => unit.status === "discharged" && unit.certified &&
        unit.literals.some(item => item.atom === literal.atom && item.holds !== literal.holds)) ? false : "unknown" as const;
    const condition: Condition = { text: literal.text, sufficient: true, necessary };
    if (!best || within.length > best.size || within.length === best.size && necessary === true && best.condition.necessary !== true)
      best = { condition, size: within.length };
  }
  return best?.condition;
}

function decide(selected: Inquiry[], proposition: Proposition, architecture: Architecture, rule: ConceptRule, reading: string): ReadingResult {
  const { units, records, findings } = evaluateReading(selected, proposition, architecture, rule, reading);
  const count = (status: Status) => units.filter(unit => unit.status === status).length;
  const coverage = { calls: units.length, discharged: count("discharged"), refuted: count("refuted"), uncertain: count("uncertain"), unresolved: count("unresolved") };
  const base = { coverage, obligations: records };
  const exits = selected.flatMap(item => (item.facts.exits ?? []).filter(exit =>
    !(item.observations ?? []).some(observation => observation.path === exit.path && observation.infeasible)));
  if (architecture.vacuity && exits.length && exits.every(exit => exit.kind === "throw"))
    return { verdict: "unreachable", reason: "Every analysed call throws; no call in scope completes normally.", ...base };
  if (!selected.length) return { verdict: "unresolved", reason: "The target callable was not reached.", ...base };
  if (!findings || !units.length) return { verdict: "unresolved", reason: "The proposition's subject was not identified on any analysed call.", ...base };
  if (units.every(unit => unit.status === "discharged")) return { verdict: "proven", reason: "Every call in scope discharged every obligation.", ...base };
  if (architecture.conditions === "literals") {
    const condition = discover(units);
    if (condition) return { verdict: "conditional", condition, reason: "A caller-checkable condition is sufficient.", ...base };
  } else {
    // Checkpoint 4 convention: an inquiry whose own calls all discharge, entered under conditions of the entry path.
    const proven = selected.map((item, index) => ({ item, own: units.filter(unit => unit.inquiry === index) }))
      .filter(entry => entry.own.length && entry.own.every(unit => unit.status === "discharged") && entry.item.conditions.length);
    if (proven.length) return { verdict: "conditional", condition: { text: proven[0].item.conditions.join(" and "), sufficient: true, necessary: "unknown" },
      reason: "Calls of the callable returned under these entry conditions discharge every obligation.", ...base };
  }
  if (units.some(unit => unit.status === "refuted"))
    return { verdict: "refuted", reason: architecture.world === "open" ? "A certified counterexample exists." : "An obligation lacks supporting evidence (closed world).", ...base };
  if (units.some(unit => unit.status === "uncertain")) return { verdict: "possible", reason: "Some call may violate the proposition; no counterexample is certified.", ...base };
  return { verdict: "unresolved", reason: "Evidence is missing for some call in scope.", ...base };
}

/** Evaluate a proposition with one architecture. */
export function evaluateClaim(program: IrProgram, source: Evidence & { text: string }, proposition: Proposition, pack: SemanticPack,
    architecture: Architecture, inquiries?: Inquiry[]): ClaimResult {
  const all = inquiries ?? inquire(program, source, proposition.entry, pack, undefined, architecture.interpreter);
  const selected = selectInquiries(all, proposition);
  const common = { proposition, architecture: architecture.name, inquiries: selected.map(item => item.label),
    assumptions: [...new Set(all.flatMap(item => item.facts.assumptions))],
    gaps: [...new Set(selected.flatMap(item => item.facts.gaps.map(gap => `${gap.source.line}: ${gap.reason}`)))],
    principles: [architecture.world === "open" ? "open-world" : "", architecture.interpreter.certify ? "certified-counterexample" : "",
      architecture.interpreter.certify ? "caller-choice" : "", architecture.interpreter.identity ? "creation-order" : "",
      architecture.interpreter.identity ? "observable-history" : "", architecture.interpreter.identity ? "escape" : "",
      architecture.interpreter.coercion && architecture.interpreter.certify ? "store-invariant" : "",
      architecture.conditions === "literals" ? "sufficiency" : "", architecture.vacuity ? "vacuity" : ""].filter(Boolean) };
  if (proposition.family !== "stored-value-reuse") {
    const rule = proposition.family === "binding-postcondition" ? bindingPostcondition : returnPostcondition;
    const result = decide(selected, proposition, architecture, rule, "only");
    return { ...common, verdict: result.verdict, ...result.condition ? { condition: result.condition } : {}, readings: { only: result } };
  }
  if (architecture.reuse === "checkpoint-4" || !architecture.readings) {
    const result = decide(selected, proposition, architecture, architecture.reuse === "checkpoint-4" ? storedReuse : reuseRule("instance", false), "only");
    return { ...common, verdict: result.verdict, ...result.condition ? { condition: result.condition } : {}, readings: { only: result } };
  }
  const instance = decide(selected, proposition, architecture, reuseRule("instance", false), "identity:instance");
  const binding = decide(selected, proposition, architecture, reuseRule("binding", false), "identity:binding");
  const membership = decide(selected, proposition, architecture, reuseRule("instance", true), "hit:membership");
  const readings = { "identity:instance": instance, "identity:binding": binding, "hit:operational": instance, "hit:membership": membership };
  const same = (a: ReadingResult, b: ReadingResult) => a.verdict === b.verdict && a.condition?.text === b.condition?.text;
  if (same(instance, binding) && same(instance, membership))
    return { ...common, verdict: instance.verdict, ...instance.condition ? { condition: instance.condition } : {}, readings };
  return { ...common, verdict: "ambiguous", readings };
}
