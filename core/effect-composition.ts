import type { EffectExpression, EffectInstruction, EffectKind, EffectProgram, EffectSite } from "./effect-program.ts";
import { symbolId } from "./intelligence.ts";
import type { Evidence, Intelligence, SymbolRef } from "./intelligence.ts";

type Truth = boolean | { parameter: number; negated?: true };
interface Value { truth?: Truth; returnedFrom?: Evidence }
interface Condition { expression: string; truthy: boolean; source: Evidence; via?: Evidence; returnedFrom?: Evidence }
interface Effect { kind: EffectKind; target?: string; source: Evidence; via?: Evidence; callChain?: Evidence[]; tentative: boolean; inference: "derived" }
interface Gap { certainty: "unknown"; reason: string; source: Evidence; via?: Evidence }
interface Completion { kind: "return" | "throw" | "fallthrough" | "unknown"; source: Evidence; value?: Value; via?: Evidence; callChain?: Evidence[] }
interface Flow {
  assumptions: (boolean | undefined)[];
  conditions: Condition[];
  effects: Effect[];
  gaps: Gap[];
  handledThrows?: Evidence[];
  completion?: Completion;
}
interface Evaluated { flow: Flow; value: Value }
interface Context { ref: SymbolRef; program: EffectProgram; arguments: Value[]; via?: Evidence; ancestry: string[]; callChain: Evidence[]; protected?: boolean }

const maxForks = 15, maxInstructions = 240, maxTargets = 8, maxSites = 64;
const assumptions = "Scenarios begin in the selected body after module initialization. Standard synchronous Node operations are modeled as attempts and assumed to complete normally when analysis continues past them. Values carry truthiness only.";

const truthOf = (value: Value, flow: Flow) => {
  const truth = value.truth;
  if (typeof truth !== "object") return truth;
  const assumed = flow.assumptions[truth.parameter];
  return assumed === undefined ? undefined : truth.negated ? !assumed : assumed;
};
const writes = new Map<EffectKind, string>([["fs-write", "filesystem write"], ["state-write", "module-state write"]]);

class Composition {
  private remaining = maxInstructions;
  private forks = maxForks;
  private targets = new Map<string, Context | null>();
  private memo = new Map<string, { flow: Flow; chain: Evidence[] }>();
  readonly metrics = { calls: 0, cacheHits: 0, cacheEntries: 0, instructions: 0, forks: 0 };
  readonly infeasible: { feasibility: "infeasible"; source: Evidence; truthy: boolean; expression: string; assumptions: (boolean | undefined)[] }[] = [];
  private intel: Intelligence;
  readonly dependencies = new Map<string, Evidence>();
  private depth: number;
  constructor(intel: Intelligence, depth: number) { this.intel = intel; this.depth = depth; }
  private at(context: Context, line: number) { return this.intel.evidence(context.ref.path, line); }
  private cite(context: Context, line: number) {
    return { source: this.at(context, line), ...(context.via ? { via: context.via, callChain: context.callChain } : {}) };
  }
  private gap(context: Context, flow: Flow, line: number, reason: string): Flow {
    return { ...flow, gaps: [...flow.gaps, { certainty: "unknown", reason, ...this.cite(context, line) }] };
  }
  private stopped(context: Context, flow: Flow, line: number, reason: string): Flow {
    return { ...this.gap(context, flow, line, reason), completion: { kind: "unknown", ...this.cite(context, line) } };
  }
  private distinct = new Set<string>();
  private resolve(context: Context, name: string, line: number) {
    const key = JSON.stringify([symbolId(context.ref), line, name]);
    if (this.targets.has(key)) return this.targets.get(key);
    if (this.targets.size >= maxSites) return undefined;
    const candidates = this.intel.outgoing(context.ref).filter(edge => edge.kind === "calls" && edge.line === line &&
      edge.resolution === "resolved" && edge.detail === name);
    const ids = new Map(candidates.map(edge => [symbolId({ path: edge.targetPath, name: edge.target }), edge]));
    const edge = ids.size === 1 ? ids.values().next().value : undefined;
    const ref = edge && { path: edge.targetPath, name: edge.target };
    // The budget counts distinct callees, so a helper reused at many sites resolves once and stays cheap.
    if (ref && !this.distinct.has(symbolId(ref)) && this.distinct.size >= maxTargets) return undefined;
    if (ref) this.distinct.add(symbolId(ref));
    const symbol = ref && this.intel.symbol(ref);
    if (ref && symbol) this.dependencies.set(symbolId(ref), this.intel.evidence(ref.path, symbol.line));
    const program = symbol?.effectProgram;
    const target = ref && program?.stableTarget && program.positional ? { ref, program, arguments: [], ancestry: [], callChain: [] } : null;
    this.targets.set(key, target);
    return target;
  }
  private inputs(context: Context, expressions: EffectExpression[], flow: Flow) {
    let results: { flow: Flow; values: Value[] }[] = [{ flow, values: [] }];
    for (const expression of expressions) {
      results = results.flatMap(result => result.flow.completion ? [result] :
        this.evaluate(context, expression, result.flow).map(item => ({ flow: item.flow, values: [...result.values, item.value] })));
    }
    return results;
  }
  private evaluate(context: Context, expression: EffectExpression, flow: Flow): Evaluated[] {
    switch (expression.kind) {
      case "value": return [{ flow, value: { truth: expression.truthy } }];
      case "parameter": return [{ flow, value: context.arguments[expression.index] ?? { truth: false } }];
      case "not": return this.evaluate(context, expression.value, flow).map(({ flow, value }) => ({
        flow, value: { ...value, truth: typeof value.truth === "boolean" ? !value.truth : value.truth &&
          { parameter: value.truth.parameter, ...(value.truth.negated ? {} : { negated: true }) } },
      }));
      case "opaque": return [{ flow: this.gap(context, flow, expression.line, expression.reason), value: {} }];
      case "and": case "or": return this.evaluate(context, expression.left, flow).flatMap(item => {
        if (item.flow.completion) return [item];
        return this.choose(context, item.flow, item.value, expression.line, expression.text).flatMap(choice => {
          if (choice.flow.completion) return [{ flow: choice.flow, value: {} }];
          return choice.truthy === (expression.kind === "and") ? this.evaluate(context, expression.right, choice.flow)
            : [{ flow: choice.flow, value: { ...item.value, truth: choice.truthy } }];
        });
      });
      case "effect": return this.inputs(context, expression.inputs, flow).map(item => {
        if (item.flow.completion) return { flow: item.flow, value: {} };
        const observed = { ...item.flow, effects: [...item.flow.effects, this.effect(context, expression.site, item.flow)] };
        return { flow: context.protected && !expression.site.kind.startsWith("state-")
          ? this.gap(context, observed, expression.site.line, "Native failure could change the protected control flow.") : observed,
          value: expression.site.kind === "state-write" ? item.values[0] : {} };
      });
      case "call": return this.inputs(context, expression.inputs, flow).flatMap(item => {
        if (item.flow.completion) return [{ flow: item.flow, value: {} }];
        const atLimit = context.callChain.length >= this.depth;
        const target = atLimit ? undefined : this.resolve(context, expression.name, expression.line);
        if (!target) return [{ flow: this.gap(context, item.flow, expression.line, atLimit
          ? "The call exceeds the composition depth." : target === undefined
            ? "The callee budget was reached." : "The call has no supported stable resolved target."), value: {} }];
        const id = symbolId(target.ref), via = this.at(context, expression.line);
        if (context.ancestry.includes(id)) return [{ flow: this.gap(context, item.flow, expression.line, "Recursive call revisits an active symbol."), value: {} }];
        const callee: Context = { ...target, arguments: item.values, via, ancestry: [...context.ancestry, id], callChain: [...context.callChain, via], protected: context.protected };
        return this.expand(callee, item.flow).map(result => {
          const completion = result.completion!;
          if (completion.kind === "throw" || completion.kind === "unknown") return { flow: result, value: {} };
          return { flow: { ...result, completion: undefined }, value: { ...completion.value, returnedFrom: completion.source } };
        });
      });
    }
  }
  private expand(context: Context, flow: Flow) {
    this.metrics.calls++;
    const concrete = context.arguments.every(value => typeof value.truth === "boolean");
    if (!concrete || flow.gaps.length) return this.run(context, flow);
    // Only gap-free, single-path concrete results are replayed. The key holds everything that can change the
    // callee's behaviour: active symbols (recursion cuts), remaining depth, argument truthiness and exception context.
    // Call-site evidence is not part of the key; a replay rebases every citation onto the current call chain.
    const key = JSON.stringify([context.ancestry, context.callChain.length, context.arguments, context.protected]);
    const cached = this.memo.get(key);
    if (cached) {
      this.metrics.cacheHits++;
      const from = cached.chain, to = context.callChain;
      const rebase = <T extends { via?: Evidence; callChain?: Evidence[] }>(item: T): T => {
        if (!item.callChain) return item;
        const callChain = [...to, ...item.callChain.slice(from.length)];
        return { ...item, callChain, via: callChain[callChain.length - 1] };
      };
      return [{ ...flow, effects: [...flow.effects, ...cached.flow.effects.map(rebase)], conditions: [...flow.conditions, ...cached.flow.conditions.map(rebase)],
        handledThrows: [...(flow.handledThrows ?? []), ...(cached.flow.handledThrows ?? [])], completion: cached.flow.completion && rebase(cached.flow.completion) }];
    }
    const results = this.run(context, { ...flow, conditions: [], effects: [], handledThrows: [] });
    if (results.length === 1 && complete(results[0]) && this.memo.size < 32) {
      this.memo.set(key, { flow: results[0], chain: context.callChain });
      this.metrics.cacheEntries = this.memo.size;
    }
    return results.map(result => ({ ...result, effects: [...flow.effects, ...result.effects], conditions: [...flow.conditions, ...result.conditions],
      handledThrows: [...(flow.handledThrows ?? []), ...(result.handledThrows ?? [])] }));
  }
  private effect(context: Context, site: EffectSite, flow: Flow): Effect {
    return { kind: site.kind, target: site.target, ...this.cite(context, site.line), tentative: flow.gaps.length > 0, inference: "derived" };
  }
  private choose(context: Context, flow: Flow, value: Value, line: number, expression: string) {
      const known = truthOf(value, flow);
      if (known === undefined && this.forks-- <= 0) return [{ flow: this.stopped(context, flow, line, "Scenario budget reached."), truthy: false }];
      if (known === undefined) this.metrics.forks++;
      else if (this.infeasible.length < 16) this.infeasible.push({ feasibility: "infeasible", source: this.at(context, line), truthy: !known, expression, assumptions: flow.assumptions });
      return (known === undefined ? [true, false] : [known]).flatMap(truthy => {
        let branch = flow;
        if (known === undefined && typeof value.truth === "object") {
          const assumptions = flow.assumptions.slice();
          assumptions[value.truth.parameter] = value.truth.negated ? !truthy : truthy;
          branch = { ...flow, assumptions };
        } else if (known === undefined) branch = this.gap(context, flow, line, "The condition could not be tied to a stable input or return.");
        const condition = { expression, truthy, ...this.cite(context, line),
          ...(value.returnedFrom ? { returnedFrom: value.returnedFrom } : {}) };
        return [{ truthy, flow: { ...branch, conditions: [...branch.conditions, condition] } }];
      });
  }
  private branch(context: Context, instruction: Extract<EffectInstruction, { kind: "if" }>, flow: Flow): Flow[] {
    return this.evaluate(context, instruction.test, flow).flatMap(item => {
      if (item.flow.completion) return [item.flow];
      return this.choose(context, item.flow, item.value, instruction.line, instruction.text).flatMap(choice =>
        this.walk(context, choice.truthy ? instruction.yes : instruction.no, choice.flow));
    });
  }
  private walk(context: Context, instructions: EffectInstruction[], start: Flow): Flow[] {
    let flows = [start];
    for (const step of instructions) {
      if (flows.every(flow => flow.completion)) break;
      flows = flows.flatMap(flow => {
        if (flow.completion) return [flow];
        const line = "line" in step ? step.line : context.program.end;
        if (--this.remaining < 0) return [this.stopped(context, flow, line, "Composition instruction budget reached.")];
        this.metrics.instructions++;
        if (step.kind === "stop") return [this.stopped(context, flow, step.line, step.reason)];
        if (step.kind === "if") return this.branch(context, step, flow);
        if (step.kind === "try") {
          const tried = this.walk({ ...context, protected: true }, step.body, flow);
          const handled = tried.flatMap(result => result.completion?.kind === "throw" && step.handler
            ? this.walk({ ...context, protected: context.protected || Boolean(step.cleanup) }, step.handler, { ...result, completion: undefined,
              handledThrows: [...(result.handledThrows ?? []), result.completion.source] }) : [result]);
          return step.cleanup ? handled.flatMap(result => result.completion?.kind === "unknown" ? [result] :
            this.walk(context, step.cleanup!, { ...result, completion: undefined })
              .map(cleaned => cleaned.completion ? cleaned : { ...cleaned, completion: result.completion })) : handled;
        }
        if (step.kind === "evaluate") return this.evaluate(context, step.expression, flow).map(item => item.flow);
        return this.evaluate(context, step.value, flow).map(item => item.flow.completion ? item.flow : {
          ...item.flow, completion: { kind: step.kind, value: item.value, ...this.cite(context, step.line) },
        });
      });
    }
    return flows;
  }
  run(context: Context, flow: Flow): Flow[] {
    return this.walk(context, context.program.instructions, flow).map(item => item.completion ? item : {
      ...item, completion: { kind: "fallthrough" as const, value: { truth: false }, ...this.cite(context, context.program.end) },
    });
  }
}

const complete = (flow: Flow) => flow.gaps.length === 0 && flow.completion?.kind !== "unknown";
const same = (effect: Effect) => JSON.stringify([effect.kind, effect.target ?? null, effect.kind.startsWith("state-") ? effect.source.path : null]);
function aggregate(flows: Flow[]) {
  const effects = new Map<string, Effect>();
  for (const flow of flows) for (const effect of flow.effects) {
    if (!effects.has(same(effect)) || (effects.get(same(effect))?.tentative && !effect.tentative)) effects.set(same(effect), effect);
  }
  return [...effects].map(([key, effect]) => {
    const paths = flows.filter(flow => flow.effects.some(item => same(item) === key && !item.tentative));
    const fullyCovered = flows.every(complete);
    const certainty = !fullyCovered || !paths.length ? "possible" : paths.length === flows.length ? "unconditional" : "conditional";
    return { kind: effect.kind, target: effect.target, source: effect.source, via: effect.via, callChain: effect.callChain, certainty, inference: effect.inference } as const;
  });
}

function inquiry(flows: Flow[], parameters: EffectProgram["parameters"], site?: Effect, parameterIndex?: number) {
  // A positive path proposes a requirement. A separate pass checks every modeled alternative, including earlier writes.
  const matches = (effect: Effect) => site ? same(effect) === same(site) : writes.has(effect.kind);
  const candidate = flows.find(flow => (parameterIndex === undefined ? flow.assumptions.some(v => v !== undefined) :
    flow.assumptions[parameterIndex] !== undefined) && flow.effects.some(matches));
  if (!candidate) return undefined;
  const observation = candidate.effects.find(matches)!;
  const kind = observation.kind;
  const reaches = (flow: Flow) => flow.effects.some(effect => site ? matches(effect) : effect.kind === kind);
  const couldAlias = (flow: Flow) => Boolean(site && kind === "fs-write" &&
    flow.effects.some(effect => effect.kind === kind && !matches(effect)));
  const index = parameterIndex ?? candidate.assumptions.findIndex(value => value !== undefined);
  const required = candidate.assumptions[index]!, parameter = parameters[index]!;
  const opposite = flows.map((flow, scenario) => ({ flow, scenario })).filter(({ flow }) => flow.assumptions[index] !== required);
  const supports = flows.findIndex(flow => flow.assumptions[index] === required && complete(flow) && reaches(flow));
  const contradicts = opposite.find(({ flow }) => complete(flow) && reaches(flow));
  const covered = opposite.length > 0 && opposite.every(({ flow }) => complete(flow) && !reaches(flow) && !couldAlias(flow));
  const finding = contradicts ? "contradicted" : supports >= 0 && covered ? "supported" : "inconclusive";
  return { inference: "derived" as const, effect: kind, parameter, truthy: required, finding,
    observation: { source: observation.source, callChain: observation.callChain },
    question: `Does every modeled ${writes.get(kind)}${site ? " for " + JSON.stringify(site.target) : ""} require ${parameter} to be ${required ? "truthy" : "falsy"}?`,
    supportingScenarios: supports < 0 ? [] : [supports, ...(covered ? opposite.map(item => item.scenario) : [])],
    opposingScenarios: contradicts ? [contradicts.scenario] : [],
    unresolvedScenarios: flows.flatMap((flow, index) => complete(flow) && !couldAlias(flow) ? [] : [index]),
    examinedScenarios: flows.length };
}

export function composeEffects(intel: Intelligence, ref: SymbolRef, depth = 1) {
  const symbol = intel.symbol(ref);
  if (!symbol) throw new Error("No analysed symbol has that id.");
  const source = intel.evidence(ref.path, symbol.line), program = symbol.effectProgram;
  const composition = new Composition(intel, Math.max(1, Math.min(4, depth)));
  const base = { symbol: symbolId(ref), source, scope: depth === 1 ? "function-and-one-resolved-call-depth" : "bounded-resolved-call-depth", depth, assumptions, inference: "derived" as const };
  const flow: Flow = { assumptions: [], conditions: [], effects: [], gaps: [] };
  if (!program?.positional) {
    const gap = { certainty: "unknown" as const, source, reason: "A supported synchronous body with simple positional parameters is unavailable." };
    return { ...base, effects: [], unknown: [gap], dependencies: [], scenarios: [], infeasible: [], metrics: composition.metrics, inquiry: undefined, mechanism: undefined };
  }
  const context: Context = { ref, program, arguments: program.parameters.map((_, parameter) => ({ truth: { parameter } })),
    ancestry: [symbolId(ref)], callChain: [] };
  const flows = composition.run(context, flow);
  const scenarios = flows.map(flow => ({
    inputs: flow.assumptions.flatMap((truthy, index) => truthy === undefined ? [] : [{ parameter: program.parameters[index], truthy }]),
    conditions: flow.conditions,
    effects: flow.effects,
    unknown: flow.gaps,
    feasibility: complete(flow) ? "proven-within-model" : flow.gaps.every(gap => gap.reason.startsWith("The condition")) ? "potential" : "unknown",
    handledThrows: flow.handledThrows ?? [],
    exit: { ...flow.completion!, value: undefined,
      ...(flow.completion?.value && flow.completion.kind !== "throw"
        ? { returnTruthy: truthOf(flow.completion.value, flow), returnedFrom: flow.completion.value.returnedFrom } : {}) },
  }));
  const unknown = [...new Map(flows.flatMap(flow => flow.gaps).map(gap => [JSON.stringify(gap), gap])).values()];
  const dependencies = [...composition.dependencies].map(([symbol, source]) => ({ symbol, source }));
  const candidate = flows.flatMap(flow => flow.effects.filter(effect => writes.has(effect.kind) && effect.target && flow.assumptions.some(value => value !== undefined)))[0];
  const attempts = candidate ? program.parameters.flatMap((_, index) => {
    const investigation = inquiry(flows, program.parameters, candidate, index);
    return investigation ? [investigation] : [];
  }) : [];
  const investigation = attempts.find(item => item.finding === "supported") ?? attempts[0];
  const mechanism = candidate && investigation && {
    kind: "guarded-mutation" as const, inference: "derived" as const, target: candidate.target!, effect: candidate.kind,
    recognized: investigation.finding === "supported", investigation, scope: base.scope, assumptions, dependencies,
  };
  return { ...base, effects: aggregate(flows), unknown, dependencies, scenarios, mechanism,
    infeasible: composition.infeasible, metrics: composition.metrics, inquiry: inquiry(flows, program.parameters) };
}
