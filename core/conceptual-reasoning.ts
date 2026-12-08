import type { composeEffects } from "./effect-composition.ts";
import { relations, type Fact, type Location, type Relation } from "./conceptual-facts.ts";
import type { SemanticFacts } from "./semantic-facts.ts";

type Report = ReturnType<typeof composeEffects>;
type Value = string | number | boolean;
type Bindings = Record<string, Value>;
export interface Clause { relation: Relation; variables: readonly string[] }
interface Match { bindings: Bindings; evidence: Location[] }
export interface Obligation {
  scope: Clause;
  complete: Clause;
  /** Positive evidence of a violation. */
  forbidden?: readonly Clause[];
  /** Positive evidence that the obligation is met. */
  required?: readonly Clause[];
  /** Evidence that the outcome may go either way. */
  uncertain?: readonly Clause[];
  /** Certified evidence that `required` cannot hold on this alternative (a valid counterexample). */
  refuting?: readonly Clause[];
  /** Certified evidence that `forbidden` cannot hold on this alternative. */
  excluded?: readonly Clause[];
}

/**
 * How the engine treats an alternative with neither positive nor certified negative evidence.
 * `closed` (Checkpoint 4 behaviour): a missing required relation is a counterexample, a missing forbidden relation
 * discharges the obligation. `open`: both are missing evidence, and the finding stays unknown.
 */
export type World = "closed" | "open";
export interface ConceptRule {
  id: string;
  version: number;
  roles: readonly string[];
  match: readonly Clause[];
  obligations: readonly Obligation[];
}

export const guardedMutation: ConceptRule = {
  id: "guarded-mutation",
  version: 1,
  roles: ["resource", "input", "polarity"],
  match: [
    { relation: "write", variables: ["witness", "resource"] },
    { relation: "assumes", variables: ["witness", "input", "polarity"] },
    { relation: "complete", variables: ["witness"] },
  ],
  obligations: [{
    scope: { relation: "opposes", variables: ["alternative", "input", "polarity"] },
    complete: { relation: "complete", variables: ["alternative"] },
    forbidden: [{ relation: "write", variables: ["alternative", "resource"] }],
  }],
};

/** The Checkpoint 4 rule, kept unchanged for regression and as architecture A. */
export const storedReuse: ConceptRule = {
  id: "stored-value-reuse", version: 1, roles: ["probe", "resource", "key"],
  match: [
    { relation: "lookup", variables: ["witness", "probe", "resource", "key", "stored"] },
    { relation: "hit", variables: ["witness", "probe"] },
    { relation: "returns", variables: ["witness", "stored"] },
    { relation: "complete", variables: ["witness"] },
  ],
  obligations: [{
    scope: { relation: "miss", variables: ["alternative", "probe"] },
    complete: { relation: "complete", variables: ["alternative"] },
    required: [
      { relation: "storesAfter", variables: ["alternative", "probe", "resource", "key", "produced"] },
      { relation: "returns", variables: ["alternative", "produced"] },
    ],
    uncertain: [
      { relation: "mayStoreAfter", variables: ["alternative", "probe", "resource", "key", "produced"] },
      { relation: "returns", variables: ["alternative", "produced"] },
    ],
  }],
};

const parameterWrite: ConceptRule = {
  id: "parameter-property-write", version: 1, roles: ["resource", "key"],
  match: [
    { relation: "parameter", variables: ["resource"] },
    { relation: "propertyWrite", variables: ["path", "resource", "key"] },
  ],
  obligations: [],
};

const reuseThroughAlias: ConceptRule = {
  id: "stored-value-reuse-through-alias", version: 1, roles: ["resource", "key"],
  match: [
    { relation: "reuse", variables: ["probe", "resource", "key"] },
    { relation: "lookup", variables: ["path", "probe", "resource", "key", "stored"] },
    { relation: "alias", variables: ["path", "probe", "resource"] },
  ],
  obligations: [],
};

export function interpretConcepts(semantic: SemanticFacts, world: World = "closed") {
  const reuse = evaluateConceptFacts(semantic.facts, storedReuse, world);
  const supportedReuse: Fact[] = reuse.findings.filter(item => item.verdict === "supported").map(item => ({
    relation: "reuse", values: [Number(item.roles.probe), String(item.roles.resource), String(item.roles.key)],
    evidence: [...item.witness, ...item.supportingScope],
  }));
  const composed = evaluateConceptFacts([...semantic.facts, ...supportedReuse], reuseThroughAlias, world);
  return { assumptions: semantic.assumptions, gaps: semantic.gaps, paths: semantic.paths,
    concepts: [reuse, evaluateConceptFacts(semantic.facts, parameterWrite, world), composed] };
}

function projectScenarios(report: Report): Fact[] {
  const inputs = [...new Set(report.scenarios.flatMap(scenario => scenario.inputs.flatMap(input =>
    input.parameter === null ? [] : [input.parameter])))];
  return report.scenarios.flatMap((scenario, path) => {
    const facts: Fact[] = [];
    const conditions = scenario.conditions.flatMap(condition => [condition.source,
      ...(condition.via ? [condition.via] : []), ...(condition.returnedFrom ? [condition.returnedFrom] : [])]);
    const scope = [...conditions, scenario.exit.source, ...scenario.unknown.map(gap => gap.source)];
    if (scenario.feasibility === "proven-within-model")
      facts.push({ relation: "complete", values: [path], evidence: scope });
    for (const input of inputs) {
      const assumption = scenario.inputs.find(item => item.parameter === input);
      if (assumption) {
        facts.push({ relation: "assumes", values: [path, input, assumption.truthy], evidence: conditions });
        facts.push({ relation: "opposes", values: [path, input, !assumption.truthy], evidence: scope });
      } else {
        // The path can oppose either polarity when it did not constrain the input.
        for (const polarity of [false, true]) facts.push({ relation: "opposes", values: [path, input, polarity], evidence: scope });
      }
    }
    for (const effect of scenario.effects) {
      // A stable module slot has identity in Analyzer 5. Filesystem operands can alias at runtime.
      if (effect.kind !== "state-write" || !effect.target || effect.tentative) continue;
      facts.push({ relation: "write", values: [path, JSON.stringify([effect.source.path, effect.target])],
        evidence: [effect.source, ...(effect.callChain ?? [])] });
    }
    return facts;
  });
}

function validate(rule: ConceptRule) {
  const clauses = [...rule.match, ...rule.obligations.flatMap(item => [item.scope, item.complete,
    ...item.forbidden ?? [], ...item.required ?? [], ...item.uncertain ?? [], ...item.refuting ?? [], ...item.excluded ?? []])];
  const sorts = new Map<string, string>();
  if (!rule.match.length || !rule.roles.length || new Set(rule.roles).size !== rule.roles.length ||
      clauses.some(clause => !Object.hasOwn(relations, clause.relation) || relations[clause.relation].length !== clause.variables.length))
    throw new Error("Invalid concept relation or variable.");
  for (const { relation, variables } of clauses) for (const [index, name] of variables.entries()) {
    const sort = relations[relation][index], previous = sorts.get(name);
    if (!/^[a-z][a-zA-Z0-9]*$/.test(name) || Object.hasOwn(Object.prototype, name) || previous && previous !== sort)
      throw new Error("Invalid concept variable name or sort.");
    sorts.set(name, sort);
  }
  const bound = new Set(rule.match.flatMap(clause => clause.variables));
  if (rule.roles.some(role => !bound.has(role))) throw new Error("Unbound concept role.");
  for (const obligation of rule.obligations) {
    const known = new Set([...rule.roles, ...obligation.scope.variables]);
    if (Boolean(obligation.forbidden?.length) === Boolean(obligation.required?.length) ||
        obligation.complete.variables.some(variable => !known.has(variable)))
      throw new Error("Unbound proof obligation.");
  }
}

const uniqueEvidence = (evidence: Location[]) => [...new Map(evidence.map(item => [JSON.stringify(item), item])).values()];

/** Experimental typed rule evaluation over one revision-scoped, bounded report. */
export function evaluateConcept(report: Report, rule: ConceptRule = guardedMutation) {
  return { ...evaluateConceptFacts(projectScenarios(report), rule), source: report.source,
    assumptions: report.assumptions, dependencies: report.dependencies };
}

export function evaluateConceptFacts(facts: readonly Fact[], rule: ConceptRule, world: World = "closed") {
  validate(rule);
  const byRelation = new Map(Object.keys(relations).map(relation => [relation, facts.filter(fact => fact.relation === relation)]));
  let remaining = 50_000;
  const solve = (clauses: readonly Clause[], seed: Match) => {
    let matches = [seed];
    for (const clause of clauses) {
      const next: Match[] = [];
      for (const match of matches) for (const fact of byRelation.get(clause.relation) ?? []) {
        if (--remaining < 0) return [];
        const bindings = { ...match.bindings };
        const fits = clause.variables.every((variable, index) => {
          if (Object.hasOwn(bindings, variable)) return bindings[variable] === fact.values[index];
          bindings[variable] = fact.values[index];
          return true;
        });
        if (fits) next.push({ bindings, evidence: [...match.evidence, ...fact.evidence] });
      }
      matches = next;
    }
    return matches;
  };
  const findings = new Map<string, { roles: Bindings; verdict: "supported" | "contradicted" | "unknown";
    witness: Location[]; supportingScope: Location[]; opposingScope: Location[]; unresolvedScope: Location[];
    inquiries: { status: "no-alternative" | "coverage-gap" | "unresolved-relation" | "counterexample" | "discharged" | "missing-evidence";
      relations: Relation[]; evidence: Location[]; path?: number }[] }>();
  let findingLimit = false;
  for (const match of solve(rule.match, { bindings: {}, evidence: [] })) {
    const roles = Object.fromEntries(rule.roles.map(role => [role, match.bindings[role]]));
    const key = JSON.stringify(roles);
    if (findings.has(key)) continue;
    if (findings.size >= 64) { findingLimit = true; break; }
    const binding = { bindings: roles, evidence: [] };
    let unknown = false, contradicted = false;
    const supportingScope: Location[] = [], opposingScope: Location[] = [], unresolvedScope: Location[] = [];
    const inquiries: NonNullable<ReturnType<typeof findings.get>>["inquiries"] = [];
    for (const obligation of rule.obligations) {
      const requiredRelations = (obligation.forbidden ?? obligation.required ?? []).map(clause => clause.relation);
      const alternatives = solve([obligation.scope], binding);
      if (!alternatives.length) {
        unknown = true;
        inquiries.push({ status: "no-alternative", relations: [obligation.scope.relation], evidence: uniqueEvidence(match.evidence) });
      }
      for (const alternative of alternatives) {
        const path = typeof alternative.bindings.alternative === "number" ? alternative.bindings.alternative : undefined;
        const at = path === undefined ? {} : { path };
        const complete = solve([obligation.complete], alternative)[0];
        if (!complete) {
          unknown = true;
          unresolvedScope.push(...alternative.evidence);
          inquiries.push({ status: "coverage-gap", relations: [obligation.complete.relation], evidence: uniqueEvidence(alternative.evidence), ...at });
          continue;
        }
        const opposing = obligation.forbidden && solve(obligation.forbidden, complete)[0];
        const required = obligation.required && solve(obligation.required, complete)[0];
        const uncertain = obligation.uncertain && solve(obligation.uncertain, complete)[0];
        const refuted = world === "open" && obligation.refuting && solve(obligation.refuting, complete)[0];
        const absent = world === "open" && obligation.excluded && solve(obligation.excluded, complete)[0];
        if (opposing || refuted) {
          const evidence = (opposing || refuted as Match).evidence;
          contradicted = true;
          opposingScope.push(...evidence);
          inquiries.push({ status: "counterexample", relations: requiredRelations, evidence: uniqueEvidence(evidence), ...at });
        } else if (required || absent || (world === "closed" && obligation.forbidden && !uncertain && remaining >= 0)) {
          const evidence = (required || absent || complete).evidence;
          supportingScope.push(...evidence);
          inquiries.push({ status: "discharged", relations: requiredRelations, evidence: uniqueEvidence(evidence), ...at });
        }
        else if (uncertain || remaining < 0) {
          unknown = true;
          const evidence = (uncertain || alternative).evidence;
          unresolvedScope.push(...evidence);
          inquiries.push({ status: "unresolved-relation", relations: requiredRelations, evidence: uniqueEvidence(evidence), ...at });
        } else if (world === "open") {
          // Open world: no positive evidence and no certified counterexample. Absence of a fact is not evidence.
          unknown = true;
          unresolvedScope.push(...complete.evidence);
          inquiries.push({ status: "missing-evidence", relations: requiredRelations, evidence: uniqueEvidence(complete.evidence), ...at });
        } else {
          contradicted = true;
          opposingScope.push(...complete.evidence);
          inquiries.push({ status: "counterexample", relations: requiredRelations, evidence: uniqueEvidence(complete.evidence), ...at });
        }
      }
    }
    findings.set(key, { roles, verdict: contradicted ? "contradicted" : unknown || remaining < 0 ? "unknown" : "supported",
      witness: uniqueEvidence(match.evidence), supportingScope: uniqueEvidence(supportingScope),
      opposingScope: uniqueEvidence(opposingScope), unresolvedScope: uniqueEvidence(unresolvedScope), inquiries });
    if (remaining < 0) break;
  }
  return { rule: rule.id, version: rule.version, inference: "derived" as const,
    exhausted: remaining < 0 || findingLimit, findings: [...findings.values()] };
}
