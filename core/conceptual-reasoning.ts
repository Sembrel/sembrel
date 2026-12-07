import type { composeEffects } from "./effect-composition.ts";
import type { Evidence } from "./intelligence.ts";

type Report = ReturnType<typeof composeEffects>;
type Relation = "write" | "assumes" | "opposes" | "complete";
type Value = string | number | boolean;
type Bindings = Record<string, Value>;
interface Clause { relation: Relation; variables: readonly string[] }
interface Fact {
  relation: Relation;
  values: readonly Value[];
  evidence: Evidence[];
}
interface Match { bindings: Bindings; evidence: Evidence[] }
interface Obligation {
  scope: Clause;
  complete: Clause;
  forbidden: readonly Clause[];
}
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

type Sort = "path" | "resource" | "input" | "polarity";
const signature: Record<Relation, readonly Sort[]> = {
  write: ["path", "resource"], assumes: ["path", "input", "polarity"],
  opposes: ["path", "input", "polarity"], complete: ["path"],
};
function validate(rule: ConceptRule) {
  const clauses = [...rule.match, ...rule.obligations.flatMap(item => [item.scope, item.complete, ...item.forbidden])];
  const sorts = new Map<string, Sort>();
  if (!rule.match.length || !rule.roles.length || new Set(rule.roles).size !== rule.roles.length ||
      clauses.some(clause => !Object.hasOwn(signature, clause.relation) || signature[clause.relation].length !== clause.variables.length))
    throw new Error("Invalid concept relation or variable.");
  for (const { relation, variables } of clauses) for (const [index, name] of variables.entries()) {
    const sort = signature[relation][index], previous = sorts.get(name);
    if (!/^[a-z][a-zA-Z0-9]*$/.test(name) || Object.hasOwn(Object.prototype, name) || previous && previous !== sort)
      throw new Error("Invalid concept variable name or sort.");
    sorts.set(name, sort);
  }
  const bound = new Set(rule.match.flatMap(clause => clause.variables));
  if (rule.roles.some(role => !bound.has(role))) throw new Error("Unbound concept role.");
  for (const obligation of rule.obligations) {
    const known = new Set([...rule.roles, ...obligation.scope.variables]);
    if (!obligation.forbidden.length || [obligation.complete, ...obligation.forbidden]
      .some(clause => clause.variables.some(variable => !known.has(variable))))
      throw new Error("Unbound proof obligation.");
  }
}

const uniqueEvidence = (evidence: Evidence[]) => [...new Map(evidence.map(item => [JSON.stringify(item), item])).values()];

/** Experimental typed rule evaluation over one revision-scoped, bounded report. */
export function evaluateConcept(report: Report, rule: ConceptRule = guardedMutation) {
  validate(rule);
  const initialization = projectScenarios(report);
  const byRelation = new Map(Object.keys(signature).map(relation => [relation, initialization.filter(fact => fact.relation === relation)]));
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
    witness: Evidence[]; supportingScope: Evidence[]; opposingScope: Evidence[]; unresolvedScope: Evidence[] }>();
  for (const match of solve(rule.match, { bindings: {}, evidence: [] })) {
    const roles = Object.fromEntries(rule.roles.map(role => [role, match.bindings[role]]));
    const key = JSON.stringify(roles);
    if (findings.has(key)) continue;
    const binding = { bindings: roles, evidence: [] };
    let unknown = false;
    const supportingScope: Evidence[] = [], opposingScope: Evidence[] = [], unresolvedScope: Evidence[] = [];
    for (const obligation of rule.obligations) {
      const alternatives = solve([obligation.scope], binding);
      if (!alternatives.length) unknown = true;
      for (const alternative of alternatives) {
        const complete = solve([obligation.complete], alternative)[0];
        if (!complete) {
          unknown = true;
          unresolvedScope.push(...alternative.evidence);
          continue;
        }
        const opposing = solve(obligation.forbidden, complete)[0];
        if (opposing) opposingScope.push(...opposing.evidence);
        else supportingScope.push(...complete.evidence);
      }
    }
    findings.set(key, { roles, verdict: opposingScope.length ? "contradicted" : unknown || remaining < 0 ? "unknown" : "supported",
      witness: uniqueEvidence(match.evidence), supportingScope: uniqueEvidence(supportingScope),
      opposingScope: uniqueEvidence(opposingScope), unresolvedScope: uniqueEvidence(unresolvedScope) });
    if (remaining < 0) break;
  }
  return { rule: rule.id, version: rule.version, inference: "derived" as const, source: report.source,
    assumptions: report.assumptions, dependencies: report.dependencies, exhausted: remaining < 0, findings: [...findings.values()] };
}
