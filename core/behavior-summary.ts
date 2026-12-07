import type { Evidence } from "./intelligence.ts";
import type { ContractCitation } from "./semantic-contracts.ts";

export type Reference = { path: string; name: string };
export type Value = { argument: number } | { literal: string | number | boolean | null } | { literal: undefined; kind: "undefined" };
export type Expression = { value: Value } | { local: string } |
  { target: Reference | Expression; args: Expression[]; source: Evidence; receiver?: Expression; contract?: ContractCitation } |
  { unknown: string; source: Evidence };
export type Step = { bind: string; expression: Expression; source: Evidence; reassign?: boolean } |
  { write: string; receiver: Expression; expression: Expression; source: Evidence } |
  { guard: Expression; yes: Step[]; no: Step[]; source: Evidence } |
  { complete: "return" | "throw" | "evaluate"; expression: Expression; source: Evidence };
export interface Procedure { parameters: readonly string[]; steps: Step[]; source: Evidence }
type Grounding = { source: Evidence; calls: Evidence[]; contracts: ContractCitation[]; derivedFrom?: Evidence[] };
type Condition = Grounding & { argument: number; truthy: boolean };
type Effect = Grounding & ({ kind: "write-attempt"; receiver: Value; key: string; value: Value } |
  { kind: "callback-attempt"; target: Value; args: Value[] });
type Exit = Grounding & ({ kind: "return" | "throw"; value: Value } | { kind: "unresolved"; reason: string });
interface Path { conditions: Condition[]; effects: Effect[]; exit: Exit }
export interface BehaviorSummary { procedure: Reference; source: Evidence; paths: Path[]; dependencies: { path: string; blob: string | null }[] }
export interface SummaryFrontend {
  identity(path: string): string | null;
  lower(ref: Reference, depend: (path: string) => void): Procedure | undefined;
}

export const absentValue: Value = { literal: undefined, kind: "undefined" };
const absent = absentValue;
const cite = (source: Evidence): Grounding => ({ source, calls: [], contracts: [] });
const unresolved = (source: Evidence, reason: string): Exit => ({ ...cite(source), kind: "unresolved", reason });
const substitute = (value: Value, args: Value[]) => "argument" in value ? args[value.argument] ?? absent : value;
const summaryKey = (ref: Reference) => JSON.stringify([ref.path, ref.name]);
type GroundedValue = { value: Value; origin?: Grounding };
type Running = { locals: Map<string, GroundedValue>; conditions: Condition[]; effects: Effect[]; exit?: Exit };
type Evaluated = GroundedValue & { state: Running };

/** Snapshot-local memo. Dependencies include failed resolutions. The same frontend supplies identity and bytes. */
export class SummarySession {
  private memo = new Map<string, BehaviorSummary>();
  private frontend: SummaryFrontend;
  private compose: boolean;
  readonly metrics = { reused: 0, derived: 0, invalidated: 0 };
  constructor(frontend: SummaryFrontend, compose = true) {
    this.frontend = frontend;
    this.compose = compose;
  }

  query(ref: Reference) {
    return this.derive(ref, new Set(), { steps: 300, paths: 32, procedures: 24 });
  }

  private derive(ref: Reference, chain: Set<string>, budget: { steps: number; paths: number; procedures: number }): BehaviorSummary {
    const key = summaryKey(ref), dependencies = new Map<string, string | null>();
    const depend = (path: string) => dependencies.set(path, this.frontend.identity(path));
    depend(ref.path);
    const fallback = { path: ref.path, line: 1, blob: dependencies.get(ref.path) ?? "" };
    const report = (source: Evidence, paths: Path[]): BehaviorSummary => ({ procedure: ref, source, paths,
      dependencies: [...dependencies].map(([path, blob]) => ({ path, blob })) });
    const open = (reason: string) => report(fallback, [{ conditions: [], effects: [], exit: unresolved(fallback, reason) }]);
    if (chain.has(key)) return open("Recursive summary requires a fixed point.");
    const prior = this.memo.get(key);
    if (prior) {
      if (prior.dependencies.every(({ path, blob }) => this.frontend.identity(path) === blob)) {
        this.metrics.reused++;
        return prior;
      }
      this.metrics.invalidated++;
      this.memo.delete(key);
    }
    if (--budget.procedures < 0 || chain.size >= 6) return open("Summary dependency budget reached.");
    const body = this.frontend.lower(ref, depend);
    if (!body) return open("The selected stable synchronous procedure is unavailable.");
    this.metrics.derived++;
    const stack = new Set(chain).add(key);
    const impose = (state: Running, item: Condition): Running | undefined => {
      const prior = state.conditions.find(condition => condition.argument === item.argument);
      if (prior) return prior.truthy === item.truthy ? state : undefined;
      return { ...state, conditions: [...state.conditions, item] };
    };
    const evaluate = (value: Expression, state: Running): Evaluated[] => {
      if (state.exit) return [{ state, value: absent }];
      if ("value" in value) return [{ state, value: value.value }];
      if ("local" in value) {
        const result = state.locals.get(value.local);
        return result ? [{ state, ...result }] : [{ state: { ...state, exit: unresolved(body.source, "A local binding is unavailable.") }, value: absent }];
      }
      if (--budget.steps < 0 || "unknown" in value) return [{ state: { ...state, exit: unresolved(value.source,
        "unknown" in value ? value.unknown : "Summary expression budget reached.") }, value: absent }];
      const direct = "path" in value.target ? value.target : undefined;
      const targets = direct ? [{ state, value: absent }] : evaluate(value.target as Expression, state);
      return targets.flatMap(target => {
        const initial: { state: Running; args: Value[] }[] = (value.receiver ? evaluate(value.receiver, target.state) : [target])
          .map(({ state }) => ({ state, args: [] }));
        const combinations = value.args.reduce((results, arg) => results.flatMap(current => evaluate(arg, current.state)
          .map(next => ({ state: next.state, args: [...current.args, next.value] }))), initial);
        return combinations.flatMap(({ state, args }) => {
          if (state.exit) return [{ state, value: absent }];
          if (!direct) {
            const effects: Effect[] = "argument" in target.value ? [...state.effects,
              { ...cite(value.source), kind: "callback-attempt", target: target.value, args }] : state.effects;
            return [{ state: { ...state, effects, exit: unresolved(value.source, "Callback or external effects and completion are open.") }, value: absent }];
          }
          if (!this.compose) return [{ state: { ...state, exit: { ...unresolved(value.source, "Callee composition is disabled."),
            contracts: value.contract ? [value.contract] : [] } }, value: absent }];
          const callee = this.derive(direct, stack, budget);
          for (const dep of callee.dependencies) dependencies.set(dep.path, dep.blob);
          const via = <T extends Grounding>(item: T) => ({ ...item, calls: [value.source, ...item.calls],
            contracts: [...(value.contract ? [value.contract] : []), ...item.contracts] });
          if (callee.paths.length > 1 && (budget.paths -= callee.paths.length - 1) < 0)
            return [{ state: { ...state, exit: unresolved(value.source, "Summary branch budget reached.") }, value: absent }];
          return callee.paths.flatMap<Evaluated>(path => {
            let next: Running | undefined = state;
            for (const condition of path.conditions) {
              const operand = substitute({ argument: condition.argument }, args);
              next = "literal" in operand ? Boolean(operand.literal) === condition.truthy ? next : undefined :
                impose(next!, { ...via(condition), argument: operand.argument });
              if (!next) return [];
            }
            const effects = path.effects.map(effect => effect.kind === "write-attempt" ? { ...via(effect), receiver: substitute(effect.receiver, args),
              value: substitute(effect.value, args) } : { ...via(effect), target: substitute(effect.target, args), args: effect.args.map(arg => substitute(arg, args)) });
            next = { ...next, effects: [...next.effects, ...effects] };
            if (path.exit.kind === "return") return [{ state: next, value: substitute(path.exit.value, args), origin: via(path.exit) }];
            return [{ state: { ...next, exit: path.exit.kind === "throw" ? { ...via(path.exit), value: substitute(path.exit.value, args) } : via(path.exit) }, value: absent }];
          });
        });
      });
    };
    const run = (steps: Step[], start: Running): Running[] => steps.reduce<Running[]>((states, step) => states.flatMap(state => {
      if (state.exit) return [state];
      if (--budget.steps < 0) return [{ ...state, exit: unresolved(step.source, "Summary statement budget reached.") }];
      if ("guard" in step) return evaluate(step.guard, state).flatMap(result => {
        if (result.state.exit) return [result.state];
        if ("literal" in result.value) return run(result.value.literal ? step.yes : step.no, result.state);
        if (--budget.paths < 0) return [{ ...result.state, exit: unresolved(step.source, "Summary branch budget reached.") }];
        const { argument } = result.value;
        return [true, false].flatMap(truthy => {
          const branch = impose(result.state, { ...cite(step.source), argument, truthy });
          return branch ? run(truthy ? step.yes : step.no, branch) : [];
        });
      });
      if ("write" in step) return evaluate(step.receiver, state).flatMap(receiver => evaluate(step.expression, receiver.state).map(result => {
        if (result.state.exit) return result.state;
        if ("literal" in receiver.value) return { ...result.state, exit: unresolved(step.source, "Assignment receiver is not a proven object.") };
        const effect: Effect = { ...cite(step.source), kind: "write-attempt", receiver: receiver.value, key: step.write, value: result.value,
          ...(receiver.origin ? { calls: receiver.origin.calls, contracts: receiver.origin.contracts,
            derivedFrom: [receiver.origin.source, ...receiver.origin.derivedFrom ?? []] } : {}) };
        // Continuing through an assignment would imply an unproven absence of setters, proxies and throws.
        return { ...result.state, effects: [...result.state.effects, effect], exit: unresolved(step.source, "Assignment completion and heap effects are open.") };
      }));
      return evaluate(step.expression, state).map(result => {
        if (result.state.exit) return result.state;
        if ("bind" in step) return step.reassign && !result.state.locals.has(step.bind) ?
          { ...result.state, exit: unresolved(step.source, "The assignment target may be uninitialized.") } :
          { ...result.state, locals: new Map(result.state.locals).set(step.bind, { value: result.value, origin: result.origin }) };
        return step.complete === "evaluate" ? result.state : { ...result.state,
          exit: { ...cite(step.source), ...(result.origin ? { calls: result.origin.calls, contracts: result.origin.contracts,
            derivedFrom: [result.origin.source, ...result.origin.derivedFrom ?? []] } : {}),
            kind: step.complete, value: result.value } };
      });
    }), [start]);
    const locals = new Map(body.parameters.map((name, argument) => [name, { value: { argument } }] as const));
    const paths = run(body.steps, { locals, conditions: [], effects: [] }).map(({ conditions, effects, exit }) => ({ conditions, effects,
      exit: exit ?? { ...cite(body.source), kind: "return" as const, value: absent } }));
    const result = report(body.source, paths);
    if (!paths.some(path => path.exit.kind === "unresolved" && /budget|fixed point/.test(path.exit.reason))) {
      if (this.memo.size >= 64) this.memo.delete(this.memo.keys().next().value!);
      this.memo.set(key, result);
    }
    return result;
  }
}
