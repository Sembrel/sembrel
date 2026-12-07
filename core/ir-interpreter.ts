import type { Fact, Location } from "./conceptual-facts.ts";
import type { Evidence } from "./intelligence.ts";
import type { SemanticFacts } from "./semantic-facts.ts";
import { bundledSemanticPack, contractCitation, type KeyedOperation, type SemanticPack } from "./semantic-contracts.ts";
import type { Block, Instruction, IrFunction, IrProgram, Literal, Operand, Site, Terminator } from "./semantic-ir.ts";

/**
 * Research interpreter over the frontend-independent representation.
 *
 * It explores bounded paths of one named entry with symbolic arguments. Returned callables are then
 * invoked with symbolic arguments under unknown earlier history. Nothing is executed. Built-in
 * collection behavior comes only from the supplied contract pack. Everything else that is not modeled is
 * either opaque (may throw, reenter or mutate escaped state) or stops the path with a recorded gap.
 */

export const irAssumptions = [
  "Standard built-ins and their prototype methods are not replaced or shadowed while the entry runs (built-in integrity).",
  "Module initialization ran to completion before the entry is called. Imported bindings are opaque values.",
  "Earlier invocations may have populated persistent collections and changed bindings that other functions reassign.",
  "Opaque calls, property reads on unknown values and coercions may throw, reenter known closures, and mutate state reachable from escaped values.",
  "Unsupported constructs stop the affected path and are reported as gaps.",
];

type V =
  | { k: "prim"; v: Literal }
  | { k: "sym"; id: string; label: string }
  | { k: "ref"; ref: number }
  | { k: "builtin"; name: string }
  /** `via`: the persistent binding the receiver was read from, when known. */
  | { k: "method"; receiver: number; op: KeyedOperation; via?: string }
  | { k: "presence"; probe: number }
  | { k: "lookup"; probe: number }
  | { k: "test"; probe: number; hitWhen: boolean }
  | { k: "symtest"; sym: string; relation: "undefined" | "nullish"; when: boolean }
  | { k: "not"; value: V }
  /** One of several values. `meta[i]` says whether option i is shown realizable and whether it assumes a reentry. */
  | { k: "one"; options: V[]; meta?: OptionMeta[] };
interface OptionMeta { certified: boolean; reentry?: number }

type HeapObject =
  | { kind: "env"; scope: string; parent?: number; cells: Map<string, V> }
  /** `allocated`: a construction on this path (identity option), so it is distinct from every earlier reference. */
  | { kind: "collection"; ctor: string; site: string; at: Location; fresh: boolean; origin?: string; allocated?: boolean;
      createdEpoch?: number; createdSeq?: number; published?: boolean }
  | { kind: "object"; props: Map<string, V>; open: boolean; escaped?: boolean }
  | { kind: "function"; fn: string; env: number; props: Map<string, V> }
  | { kind: "slot"; value: V };

interface Knowledge { undef?: boolean; nullish?: boolean; truthy?: boolean; object?: boolean; string?: boolean }
interface Frame { fn: IrFunction; values: Map<string, V>; env: number; args: V[]; self: V; block: string;
  previous?: string; index: number; target?: string; owner: string; origins?: Map<string, string> }
interface Lookup { probe: number; resource: string; instance: number; key: string; at: Location; epoch: number; binding?: string; seq?: number }
interface Store { resource: string; instance: number; key: string; value: string; at: Location; epoch: number; after: Lookup[]; binding?: string; seq?: number }
/** A caller-checkable literal: a predicate on an argument of the entry or of the inquired callable. */
export interface ConditionLiteral { atom: string; holds: boolean; text: string }
interface Path {
  heap: Map<number, HeapObject>; next: number; globals: Map<string, V>; stack: Frame[];
  lookups: Lookup[]; stores: Store[]; tests: Map<number, { hit: boolean; at: Location }>;
  refined: Map<number, boolean>; known: Map<string, Knowledge>; conditions: string[];
  applications: SemanticFacts["applications"]; epochs: { epoch: number; at: Location }[]; epoch: number;
  steps: number; visits: Map<string, number>; stages: Set<string>; calls: Inquiry["calls"];
  exit?: { kind: "return" | "throw" | "unresolved"; value?: V; at: Location; reason?: string };
  /** Branch assumptions on values the analysis could not compute (imprecision), which a counterexample may not rely on. */
  imprecise: string[];
  /** Calls of cache-like methods on receivers the analysis could not resolve. */
  unresolvedCalls: { at: Location; epoch: number; seq: number; method: string; write: boolean }[];
  /** Probes tested against an undefined sentinel rather than by membership. */
  sentinel: Set<number>;
  /** Caller-checkable literals assumed on this path, including those of the inquiry prefix. */
  literals: ConditionLiteral[];
  /** Opaque-call epochs in which this path assumes a reentrant call changed persistent state. */
  reentered: number[];
  /** Persistent binding whose value a local cell holds (`${env}.${name}` → binding), for provenance through locals. */
  cellOrigins: Map<string, string>;
}

/**
 * Checkpoint 5 research options. All default to off, which reproduces the Checkpoint 4 interpreter.
 *   certify   Record unresolved cache operations and emit certified negative relations; a refutation may rely only on
 *             branch assumptions about caller-chosen values (arguments, callback results, reentry-written state).
 *   identity  Persistent-binding provenance, creation-order distinctness of allocations, allocation-site options for
 *             reassigned cells after opaque calls, observability-filtered history, and loss of knowledge about
 *             objects that escape to caller code.
 *   coercion  Split coercions of values of unknown type into primitive (deterministic, no caller code) and object cases.
 */
export interface InterpreterOptions { readings?: boolean; certify?: boolean; identity?: boolean; coercion?: boolean;
  /** Report per-path observations only; changes no interpretation and no projected fact. */
  observe?: boolean }

export type ValueKind = "literal" | "object" | "arbitrary" | "unknown" | "stored";
/** Per-path observations used by the claim layer, aligned with the path indices of the projected facts. */
export interface PathObservation {
  path: number;
  exit: "return" | "throw" | "unresolved";
  conditions: string[];
  literals: ConditionLiteral[];
  /** No branch, history option or opaque call on the path relies on something the analysis could not justify. */
  certified: boolean;
  imprecise: string[];
  /** A hit that no store of any explored call can produce, under a certified store invariant. */
  infeasible: boolean;
  returned?: { id: string; kind: ValueKind; at: Location };
  /** Persistent bindings at normal exit. */
  bindings: { binding: string; name: string; id: string; kind: ValueKind }[];
  /** Cache-like method calls on receivers the analysis could not resolve. */
  unresolvedCalls: { method: string; line: number }[];
  lookups: number;
}

export interface Inquiry {
  label: string; conditions: string[]; facts: SemanticFacts; stages: string[]; returnedCallables: string[];
  /** Ordinary calls reached on any path, with callee and argument provenance. */
  calls: { line: number; callee: string; args: string[] }[];
  /** Provenance of each normally returned value. */
  returns: string[];
  /** True when the callable is only reachable through external code that may invoke it. */
  speculative: boolean;
  /** Present when any Checkpoint 5 option is enabled. */
  observations?: PathObservation[];
}

const literalId = (value: Literal) => `literal:${value === undefined ? "undefined" : JSON.stringify(value)}`;

export function inquire(program: IrProgram, source: Evidence & { text: string }, entryName: string,
    pack: SemanticPack = bundledSemanticPack, budget = { paths: 64, steps: 6000, depth: 4, loop: 2 },
    options: InterpreterOptions = {}): Inquiry[] {
  const functions = new Map(program.functions.map(fn => [fn.id, fn]));
  /** Symbols whose value a caller can choose (arguments, callback results, caller-reachable state). */
  const arbitrary = new Set<string>();
  /** Property name read to obtain a symbolic value, for recognizing cache-like calls on unresolved receivers. */
  const propertyOf = new Map<string, string>();
  const cacheMethods = new Set(pack.collections.flatMap(item => item.operations.map(op => op.method)));
  const writeMethods = new Set(pack.collections.flatMap(item => item.operations.filter(op => op.effect === "write-key").map(op => op.method)));
  /** Heap references at or above this belong to the current inquiry; envs below it are persistent state. */
  let seedNext = 0;
  /** The function of the current inquiry, for store-invariant certification. */
  let currentFn = "";
  const extended = Boolean(options.readings || options.certify || options.identity || options.coercion);
  const observing = extended || options.observe === true;
  const isArbitrary = (value: V) => value.k === "sym" && arbitrary.has(value.id);
  const definitions = new Map(program.functions.flatMap(fn => fn.blocks.flatMap(block => block.body.flatMap(item =>
    item.id ? [[`${fn.id}:${item.id}`, item.operation.op] as const] : []))));
  const lineStarts = [0];
  for (let index = 0; index < source.text.length; index++) if (source.text[index] === "\n") lineStarts.push(index + 1);
  const at = (site?: Site): Location => site ? { path: source.path, blob: source.blob, line: site.line,
    offset: (lineStarts[site.line - 1] ?? 0) + site.column - 1 } : { path: source.path, blob: source.blob, line: 1 };
  const constructors = new Map(pack.collections.map(item => [item.constructor, item]));
  const facts = analyzeProgram(program, constructors);
  const probes = new Map<string, number>();
  const probeFor = (key: string) => probes.get(key) ?? (probes.set(key, probes.size), probes.size - 1);

  // ---- value helpers --------------------------------------------------------------------------
  const operand = (frame: Frame, value: Operand): V => value.kind === "literal" ? { k: "prim", v: value.value } :
    value.kind === "empty" ? { k: "prim", v: undefined } : frame.values.get(value.id) ?? { k: "prim", v: undefined };
  const clone = (path: Path): Path => ({ ...path,
    heap: new Map([...path.heap].map(([ref, item]) => [ref, item.kind === "env" ? { ...item, cells: new Map(item.cells) } :
      item.kind === "object" || item.kind === "function" ? { ...item, props: new Map(item.props) } : { ...item }])),
    globals: new Map(path.globals), stack: path.stack.map(frame => ({ ...frame, values: new Map(frame.values), origins: new Map(frame.origins) })),
    lookups: [...path.lookups], stores: [...path.stores], tests: new Map(path.tests), refined: new Map(path.refined),
    known: new Map([...path.known].map(([id, item]) => [id, { ...item }])), conditions: [...path.conditions], applications: [...path.applications],
    epochs: [...path.epochs], visits: new Map(path.visits), stages: new Set(path.stages), calls: [...path.calls],
    imprecise: [...path.imprecise], unresolvedCalls: [...path.unresolvedCalls], sentinel: new Set(path.sentinel),
    literals: [...path.literals], reentered: [...path.reentered], cellOrigins: new Map(path.cellOrigins) });
  const allocate = (path: Path, item: HeapObject) => { path.heap.set(path.next, item); return path.next++; };
  /** Resolve refinements so a tested lookup reads as its stored value or undefined. */
  const resolve = (path: Path, value: V): V => {
    if (value.k !== "lookup") return value;
    const hit = path.refined.get(value.probe);
    if (hit === false) return { k: "prim", v: undefined };
    if (hit !== true) return value;
    const lookup = path.lookups.find(item => item.probe === value.probe);
    const summary = lookup && collectionOf(path, lookup.instance) && facts.contents.get(collectionOf(path, lookup.instance)!.site);
    const origin = `probe:${value.probe}`;
    if (summary?.size === 1) return { k: "ref", ref: summaryObject(path, [...summary][0], origin) };
    if (summary?.size) return { k: "one", options: [...summary].map(site => ({ k: "ref", ref: summaryObject(path, site, origin) }) as V) };
    return value;
  };
  const collectionOf = (path: Path, ref: number) => { const item = path.heap.get(ref); return item?.kind === "collection" ? item : undefined; };
  /** Two references may denote one instance unless they are distinct or are two distinct fresh allocations. */
  const mayAlias = (path: Path, left: number, right: number) => {
    if (left === right) return true;
    const a = collectionOf(path, left), b = collectionOf(path, right);
    // Creation order: an allocation made during this inquiry is distinct from every reference that existed before it.
    if (options.identity && a && b && (left > right ? a : b).allocated) return false;
    return !!a && !!b && a.site === b.site && !(a.fresh && b.fresh);
  };
  /**
   * A collection obtained from earlier history. Each origin (one lookup probe, or one captured cell) gets its own
   * reference, so a store is paired with a lookup only through the same value (must-alias). Distinct origins of the
   * same allocation site may still be one instance; `mayAlias` treats them so for interference and prior writes.
   */
  const summaryObject = (path: Path, site: string, origin: string) => {
    for (const [ref, item] of path.heap) if (item.kind === "collection" && item.site === site && !item.fresh && item.origin === origin) return ref;
    const allocation = facts.allocations.get(site)!;
    return allocate(path, { kind: "collection", ctor: allocation.ctor, site, at: { ...at(allocation.site),
      contract: contractCitation(pack, constructors.get(allocation.ctor)!) }, fresh: false, origin });
  };
  const valueId = (path: Path, value: V): string => {
    const actual = resolve(path, value);
    switch (actual.k) {
      case "prim": return literalId(actual.v);
      case "sym": return actual.id;
      case "lookup": return `stored:${actual.probe}`;
      case "ref": {
        const item = path.heap.get(actual.ref);
        return item?.kind === "collection" ? item.site : item?.kind === "function" ? `closure:${item.fn}#${actual.ref}` : `object#${actual.ref}`;
      }
      default: return `value:${actual.k}`;
    }
  };
  const mayCoincide = (left: string, right: string) => left === right || !(left.startsWith("literal:") && right.startsWith("literal:"));
  /** Whether a key id is known to be a string on a path (coercion option). */
  const stringness = (path: Path, id: string): boolean | undefined => id.startsWith("literal:") ? id.startsWith('literal:"') :
    id.startsWith("alloc:") || id.startsWith("closure:") || id.startsWith("object#") ? false : path.known.get(id)?.string;
  /** Key coincidence under SameValueZero: a string never equals a non-string. Typed only with the coercion option. */
  const coincide = (path: Path, left: string, right: string, other: Path = path) => {
    if (!mayCoincide(left, right)) return false;
    if (!options.coercion || left === right && path === other) return true;
    const a = stringness(path, left), b = stringness(other, right);
    return a === undefined || b === undefined || a === b;
  };
  const isObject = (path: Path, value: V): boolean | undefined => {
    const actual = resolve(path, value);
    if (actual.k === "prim") return false;
    if (actual.k === "ref" || actual.k === "builtin") return true;
    if (actual.k === "sym") return path.known.get(actual.id)?.object;
    return undefined;
  };
  /** Record what a path learned about a symbolic value. Returns false on contradiction. */
  const learn = (path: Path, id: string, fact: Knowledge): boolean => {
    const item = { ...path.known.get(id) ?? {} };
    const derived: Knowledge = { ...fact };
    if (fact.undef) Object.assign(derived, { nullish: true });
    if (fact.undef || fact.nullish) Object.assign(derived, { truthy: false, object: false });
    if (fact.object) Object.assign(derived, { truthy: true, nullish: false, undef: false, string: false });
    if (fact.string) Object.assign(derived, { object: false, nullish: false, undef: false });
    if (fact.truthy || fact.nullish === false) Object.assign(derived, fact.truthy ? { nullish: false, undef: false } : { undef: false });
    for (const [name, value] of Object.entries(derived) as [keyof Knowledge, boolean][]) {
      if (item[name] !== undefined && item[name] !== value) return false;
      item[name] = value;
    }
    path.known.set(id, item);
    return true;
  };
  const truthy = (path: Path, value: V): boolean | undefined => {
    const actual = resolve(path, value);
    if (actual.k === "prim") return Boolean(actual.v);
    if (actual.k === "ref" || actual.k === "builtin" || actual.k === "method") return true;
    if (actual.k === "not") { const inner = truthy(path, actual.value); return inner === undefined ? undefined : !inner; }
    if (actual.k === "sym") return path.known.get(actual.id)?.truthy;
    if (actual.k === "presence" || actual.k === "test") {
      const hit = path.refined.get(actual.probe);
      return hit === undefined ? undefined : actual.k === "presence" ? hit : hit === actual.hitWhen;
    }
    if (actual.k === "lookup") return undefined;
    if (actual.k === "symtest") {
      const holds = actual.relation === "undefined" ? path.known.get(actual.sym)?.undef : path.known.get(actual.sym)?.nullish;
      return holds === undefined ? undefined : holds === actual.when;
    }
    return undefined;
  };
  /** Commit the assumption that `value` has truthiness `outcome`. Returns false when infeasible. */
  const assume = (path: Path, value: V, outcome: boolean, site: Location): boolean => {
    const actual = resolve(path, value);
    if (actual.k === "not") return assume(path, actual.value, !outcome, site);
    if (actual.k === "presence" || actual.k === "test" || actual.k === "lookup") {
      const hit = actual.k === "test" ? outcome === actual.hitWhen : outcome;
      if (path.refined.has(actual.probe)) return path.refined.get(actual.probe) === hit;
      path.refined.set(actual.probe, hit);
      path.tests.set(actual.probe, { hit, at: site });
      return true;
    }
    if (actual.k === "symtest") {
      const holds = outcome === actual.when;
      if (!learn(path, actual.sym, actual.relation === "undefined" ? { undef: holds } : { nullish: holds })) return false;
      const text = `${labelOf(actual.sym)} is ${holds ? "" : "not "}${actual.relation}`;
      path.conditions.push(text);
      if (extended) note(path, actual.sym, `${labelOf(actual.sym)} is ${actual.relation}`, holds, text, site);
      return true;
    }
    if (actual.k === "sym") {
      if (!learn(path, actual.id, { truthy: outcome })) return false;
      const text = `${actual.label} is ${outcome ? "truthy" : "falsy"}`;
      path.conditions.push(text);
      if (extended) note(path, actual.id, `${actual.label} is truthy`, outcome, text, site);
      return true;
    }
    return truthy(path, actual) === outcome;
  };
  /** Record a branch assumption: a caller-checkable literal, or imprecision when the value is not caller-chosen. */
  function note(path: Path, id: string, atom: string, holds: boolean, text: string, site: Location) {
    if (id.startsWith("arg:")) path.literals.push({ atom, holds, text });
    if (!arbitrary.has(id)) path.imprecise.push(`branch on ${labelOf(id)} at line ${site.line}`);
  }
  const describe = (path: Path, value: V): string => {
    const actual = resolve(path, value);
    if (actual.k === "sym") return actual.label;
    if (actual.k === "lookup") return `value stored under probe ${actual.probe}`;
    if (actual.k === "ref") { const item = path.heap.get(actual.ref);
      return item?.kind === "function" ? `closure ${functions.get(item.fn)?.name || "anonymous"}` : item?.kind === "collection" ? `${item.ctor} from line ${item.at.line}` : `${item?.kind ?? "object"}`; }
    if (actual.k === "prim") return literalId(actual.v);
    if (actual.k === "method") return `${actual.op.method} contract method`;
    return actual.k;
  };
  const labels = new Map<string, string>();
  const labelOf = (id: string) => labels.get(id) ?? id;
  const symbol = (id: string, label: string): Extract<V, { k: "sym" }> => { labels.set(id, label); return { k: "sym", id, label }; };

  // ---- effects --------------------------------------------------------------------------------
  /**
   * An opaque operation may reenter known code: reassigned persistent cells become unknown. `controlled` says the
   * operation runs caller-chosen code, so a counterexample may choose that it does nothing.
   */
  const opaque = (path: Path, site: Location, id: string, controlled = false) => {
    path.epoch++;
    path.epochs.push({ epoch: path.epoch, at: site });
    if (options.certify && !controlled) path.imprecise.push(`opaque operation at line ${site.line}`);
    if (options.identity) return havocIdentity(path, site, id);
    for (const item of path.heap.values()) if (item.kind === "env") for (const name of item.cells.keys())
      if (facts.reassigned.has(`${item.scope}.${name}`)) item.cells.set(name, symbol(`havoc:${id}:${item.scope}.${name}`, `${name} after an opaque call`));
  };
  /** The value a reassigned binding may hold after code reentered: allocation, literal or parameter of an observable write. */
  const historyOption = (path: Path, source: CellSource, key: string, id: string, reentry?: number): [V, OptionMeta] => {
    const meta = { certified: source.observable, ...(reentry === undefined ? {} : { reentry }) };
    if (source.kind === "site") {
      const allocation = facts.allocations.get(source.site)!;
      const ref = allocate(path, { kind: "collection", ctor: allocation.ctor, site: source.site, fresh: false, allocated: reentry !== undefined,
        createdEpoch: path.epoch, createdSeq: path.steps, origin: `${id}:${key}`,
        at: { ...at(allocation.site), contract: contractCitation(pack, constructors.get(allocation.ctor)!) } });
      return [{ k: "ref", ref }, meta];
    }
    if (source.kind === "literal") return [{ k: "prim", v: source.value }, meta];
    const value = symbol(`${id}:${key}`, `${key.split(".").pop()} as written by ${source.writer}`);
    if (source.kind === "param") arbitrary.add(value.id);
    return [value, source.kind === "param" ? meta : { ...meta, certified: false }];
  };
  const withOptions = (current: V, extra: [V, OptionMeta][]): V => {
    const values: V[] = current.k === "one" ? [...current.options] : [current];
    const meta: OptionMeta[] = current.k === "one" ? current.options.map((_, index) => current.meta?.[index] ?? { certified: true }) : [{ certified: true }];
    for (const [value, item] of extra) {
      if (value.k === "prim" && values.some(existing => existing.k === "prim" && Object.is(existing.v, value.v))) continue;
      values.push(value); meta.push(item);
    }
    return values.length === 1 ? values[0] : { k: "one", options: values, meta };
  };
  function havocIdentity(path: Path, site: Location, id: string) {
    for (const item of [...path.heap.values()]) if (item.kind === "env") for (const [name, current] of item.cells) {
      const key = `${item.scope}.${name}`;
      const summary = facts.reassigned.get(key);
      if (!summary) continue;
      item.cells.set(name, withOptions(current, summary.filter(source => source.observable)
        .map(source => historyOption(path, source, key, `havoc:${id}`, path.epoch))));
    }
    // Objects that reached caller code may have had any property replaced.
    for (const [ref, item] of path.heap) if (item.kind === "object" && item.escaped) {
      for (const prop of item.props.keys()) {
        const value = symbol(`escaped:${id}:${ref}.${prop}`, `property ${prop} after caller code ran`);
        arbitrary.add(value.id);
        item.props.set(prop, value);
      }
      item.open = true;
    }
    // A collection published where caller code can reach it is no longer known to be empty.
    const held = new Set<number>();
    const hold = (value: V) => { if (value.k === "ref") held.add(value.ref); if (value.k === "one") value.options.forEach(hold); };
    for (const item of path.heap.values()) {
      if (item.kind === "env") item.cells.forEach(hold);
      if (item.kind === "object" || item.kind === "function") item.props.forEach(hold);
    }
    for (const [ref, item] of path.heap) if (item.kind === "collection" && item.fresh && (item.published || held.has(ref))) item.fresh = false;
  }
  /** Values handed to caller code escape: objects may be mutated later, collections may be populated. */
  const expose = (path: Path, value: V, seen = new Set<number>()) => {
    const actual = resolve(path, value);
    if (actual.k !== "ref" || seen.has(actual.ref)) return;
    seen.add(actual.ref);
    const item = path.heap.get(actual.ref);
    if (item?.kind === "collection") item.published = true;
    if (item?.kind === "object") { item.escaped = true; item.props.forEach(prop => expose(path, prop, seen)); }
  };
  const gap = (path: Path, site: Location, reason: string) => { path.exit = { kind: "unresolved", at: site, reason }; };

  // ---- execution ------------------------------------------------------------------------------
  const finished: Path[] = [];
  const work: Path[] = [];
  const fork = (path: Path) => {
    if (work.length + finished.length < budget.paths) return void work.push(path);
    if (!path.exit) path.exit = { kind: "unresolved", at: path.epochs.at(-1)?.at ?? at(), reason: "The path budget was exhausted." };
    finished.push(path);
  };

  function enter(path: Path, fnRef: number, args: V[], self: V, target: string | undefined, site: Location) {
    const closure = path.heap.get(fnRef);
    if (closure?.kind !== "function") return gap(path, site, "Call to a value that is not a known closure.");
    const fn = functions.get(closure.fn)!;
    if (path.stack.length >= budget.depth || path.stack.some(frame => frame.fn.id === fn.id)) {
      opaque(path, site, `${fn.id}:${path.steps}`);
      if (path.stack.length) path.stack[path.stack.length - 1].values.set(target!, symbol(`result:${fn.id}:${path.steps}`, `${fn.name} result`));
      return;
    }
    path.stack.push({ fn, values: new Map(), env: closure.env, args, self, block: fn.blocks[0].id, index: 0, target, owner: fn.id, origins: new Map() });
    path.stages.add("body:" + fn.name);
  }

  function returnFrom(path: Path, value: V, site: Location) {
    const frame = path.stack.pop()!;
    if (!path.stack.length) { path.exit = { kind: "return", value, at: site }; return; }
    path.stack[path.stack.length - 1].values.set(frame.target!, value);
  }

  function call(path: Path, frame: Frame, item: Instruction, callee: V, receiver: V, args: V[], construct: boolean) {
    const site = at(item.site);
    if (path.calls.length < 200) path.calls.push({ line: site.line, callee: describe(path, callee), args: args.map(arg => describe(path, arg)) });
    const target = callee.k === "one" ? callee.options[0] : resolve(path, callee);
    if (target.k === "builtin" && construct) {
      const collection = constructors.get(target.name);
      if (!collection || args.length) return gap(path, site, `Construction of ${target.name} with arguments is outside the model.`);
      const allocation = facts.allocationAt.get(`${frame.fn.id}:${item.id}`);
      if (!allocation) return gap(path, site, "Collection construction outside the allocation analysis.");
      const ref = allocate(path, { kind: "collection", ctor: target.name, site: allocation, fresh: true,
        ...(options.identity ? { allocated: true, createdEpoch: path.epoch, createdSeq: path.steps } : {}),
        at: { ...site, contract: contractCitation(pack, collection) } });
      frame.values.set(item.id!, { k: "ref", ref });
      return;
    }
    if (target.k === "method") { path.stages.add("target-operation"); return applyContract(path, frame, item, target, args, site); }
    if (target.k === "ref" && path.heap.get(target.ref)?.kind === "function" && !construct)
      return enter(path, target.ref, args, receiver, item.id, site);
    if (target.k === "prim") return void (path.exit = { kind: "throw", at: site, reason: "TypeError: not callable" });
    // Built-in integrity: String(x) is the ToString conversion.
    if (options.coercion && !construct && target.k === "sym" && target.id === "global:String" && args.length === 1)
      return convert(path, frame, item, args[0], "string", site);
    const method = target.k === "sym" ? propertyOf.get(target.id) : undefined;
    if (options.certify && method !== undefined && cacheMethods.has(method))
      path.unresolvedCalls.push({ at: site, epoch: path.epoch, seq: path.steps, method, write: writeMethods.has(method) });
    if (options.identity) for (const value of [receiver, ...args]) expose(path, value);
    const controlled = isArbitrary(target);
    opaque(path, site, `${frame.fn.id}:${item.id}`, controlled);
    const result = symbol(`call:${frame.fn.id}:${item.id}`, `result of call at line ${site.line}`);
    if (controlled) arbitrary.add(result.id);
    frame.values.set(item.id!, result);
  }

  /**
   * Coercion option: a conversion of a value of unknown type is split into the string case (ToString is the identity),
   * the other primitive case (deterministic, no caller code) and the object case (caller code may run and choose the result).
   */
  function convert(path: Path, frame: Frame, item: Instruction, input: V, kind: "string" | "other", site: Location, what = "string") {
    const actual = resolve(path, input);
    const id = `${frame.fn.id}:${item.id}`;
    if (actual.k === "prim") return void frame.values.set(item.id!, kind === "string" ? { k: "prim", v: String(actual.v) } : symbol(`conv:${what}:${literalId(actual.v)}`, `${what} of a literal`));
    if (actual.k !== "sym") {
      opaque(path, site, id);
      return void frame.values.set(item.id!, symbol(`value:${id}`, `${what} at line ${site.line}`));
    }
    const known = path.known.get(actual.id) ?? {};
    const caller = actual.id.startsWith("arg:");
    const literal = (target: Path, atom: string, holds: boolean, text: string) => {
      target.conditions.push(text);
      if (caller) target.literals.push({ atom: `${actual.label} ${atom}`, holds, text });
    };
    const branches: ((target: Path) => boolean)[] = [];
    if (kind === "string" && known.object !== true && known.string !== false) branches.push(target => {
      if (!learn(target, actual.id, { string: true })) return false;
      literal(target, "is a primitive", true, `${actual.label} is a primitive`);
      literal(target, "is a string", true, `${actual.label} is a string`);
      const result = kind === "string" ? actual : symbol(`conv:${what}:${actual.id}`, `${what} of ${actual.label}`);
      target.stack[target.stack.length - 1].values.set(item.id!, result);
      return true;
    });
    if (known.object !== true && (kind === "other" || known.string !== true)) branches.push(target => {
      if (!learn(target, actual.id, kind === "string" ? { object: false, string: false } : { object: false })) return false;
      literal(target, "is a primitive", true, `${actual.label} is a primitive`);
      if (kind === "string") literal(target, "is a string", false, `${actual.label} is not a string`);
      const result = symbol(`conv:${what}:${actual.id}`, `${what} of ${actual.label}`);
      if (kind === "string") learn(target, result.id, { string: true });
      if (arbitrary.has(actual.id)) arbitrary.add(result.id);
      target.stack[target.stack.length - 1].values.set(item.id!, result);
      return true;
    });
    if (known.object !== false) branches.push(target => {
      if (!learn(target, actual.id, { object: true })) return false;
      literal(target, "is a primitive", false, `${actual.label} is an object`);
      if (kind === "string") literal(target, "is a string", false, `${actual.label} is not a string`);
      const controlled = arbitrary.has(actual.id);
      opaque(target, site, id, controlled);
      const result = symbol(`value:${id}`, `${what} of ${actual.label} at line ${site.line}`);
      if (controlled) arbitrary.add(result.id);
      if (kind === "string") learn(target, result.id, { string: true });
      target.stack[target.stack.length - 1].values.set(item.id!, result);
      return true;
    });
    for (const branch of branches.slice(1)) { const other = clone(path); if (branch(other)) fork(other); }
    if (!branches[0](path)) gap(path, site, "Contradictory type knowledge at a conversion.");
  }

  function applyContract(path: Path, frame: Frame, item: Instruction, method: Extract<V, { k: "method" }>, args: V[], site: Location) {
    const collection = collectionOf(path, method.receiver)!;
    const op = method.op;
    const key = args[0] ?? { k: "prim", v: undefined };
    const keyId = valueId(path, key);
    const evidence: Location = { ...site, contract: contractCitation(pack, op) };
    path.stages.add("contract:" + op.effect);
    const provenance = { ...(method.via ? { binding: method.via } : {}), seq: path.steps };
    const valid = op.key === "any" ? true : isObject(path, key);
    const sameKey = (entry: { instance: number; key: string }) => entry.instance === method.receiver && entry.key === keyId;
    const interfered = (epoch: number) => facts.writable.has(collection.site) && path.epoch > epoch;
    if (op.effect === "write-key") {
      if (valid === false) { path.applications.push({ source: evidence, outcome: "TypeError" }); return void (path.exit = { kind: "throw", at: site, reason: "TypeError" }); }
      if (valid === undefined) {
        const failing = clone(path);
        failing.applications.push({ source: evidence, outcome: "TypeError" });
        failing.exit = { kind: "throw", at: site, reason: "TypeError" };
        if (key.k === "sym") { learn(failing, key.id, { object: false }); learn(path, key.id, { object: true }); }
        fork(failing);
      }
      path.applications.push({ source: evidence, outcome: "normal" });
      path.stores.push({ resource: collection.site, instance: method.receiver, key: keyId, value: valueId(path, args[1] ?? { k: "prim", v: undefined }),
        at: evidence, epoch: path.epoch, after: path.lookups.filter(entry => entry.instance === method.receiver), ...provenance });
      if (options.identity) expose(path, args[1] ?? { k: "prim", v: undefined });
      frame.values.set(item.id!, { k: "ref", ref: method.receiver });
      return;
    }
    const prior = [...path.stores].reverse().find(entry => mayAlias(path, entry.instance, method.receiver) && coincide(path, entry.key, keyId));
    if (valid === false || collection.fresh && !prior) {
      path.applications.push({ source: evidence, outcome: op.effect === "has-key" ? "false" : "undefined" });
      const probe = probeFor(`${frame.fn.id}:${item.id}`);
      path.lookups.push({ probe, resource: collection.site, instance: method.receiver, key: keyId, at: evidence, epoch: path.epoch, ...provenance });
      path.refined.set(probe, false);
      path.tests.set(probe, { hit: false, at: evidence });
      frame.values.set(item.id!, op.effect === "has-key" ? { k: "prim", v: false } : { k: "prim", v: undefined });
      return;
    }
    if (prior && prior.instance === method.receiver && prior.key === keyId && !interfered(prior.epoch)) {
      path.applications.push({ source: evidence, outcome: "normal" });
      frame.values.set(item.id!, op.effect === "has-key" ? { k: "prim", v: true } : { k: "sym", id: prior.value, label: "stored value" });
      return;
    }
    if (prior) return gap(path, site, "A possibly coinciding key was written earlier on this path.");
    // Reuse the probe of an earlier same-key test when nothing could have changed the entry since.
    const earlier = [...path.lookups].reverse().find(entry => sameKey(entry) && !interfered(entry.epoch));
    const probe = earlier ? earlier.probe : probeFor(`${frame.fn.id}:${item.id}`);
    if (!earlier) path.lookups.push({ probe, resource: collection.site, instance: method.receiver, key: keyId, at: evidence, epoch: path.epoch, ...provenance });
    else path.lookups.push({ ...earlier, at: evidence });
    path.applications.push({ source: evidence, outcome: "normal" });
    frame.values.set(item.id!, op.effect === "has-key" ? { k: "presence", probe } : { k: "lookup", probe });
    if (op.effect === "read-key" && earlier && path.refined.get(probe) === false) frame.values.set(item.id!, { k: "prim", v: undefined });
  }

  function step(path: Path): "continue" | "stop" {
    const frame = path.stack[path.stack.length - 1];
    const block = frame.fn.blocks.find(candidate => candidate.id === frame.block) as Block;
    if (++path.steps > budget.steps) { gap(path, at(block.end.site), "The step budget was exhausted."); return "stop"; }
    if (frame.index < block.body.length) {
      const item = block.body[frame.index++];
      const site = at(item.site);
      const o = item.operation;
      const set = (value: V) => { if (item.id) frame.values.set(item.id, value); };
      const read = (value: Operand) => operand(frame, value);
      switch (o.op) {
        case "param": { set(frame.args[o.index] ?? { k: "prim", v: undefined }); path.stages.add("param:" + frame.fn.name); break; }
        case "this": set(frame.self); break;
        case "rest": set({ k: "ref", ref: allocate(path, { kind: "object", props: new Map(), open: true }) }); path.stages.add("rest"); break;
        case "environment": {
          const parent = read(o.parent);
          set({ k: "ref", ref: allocate(path, { kind: "env", scope: o.scope, cells: new Map(),
            ...(parent.k === "ref" ? { parent: parent.ref } : {}) }) });
          break;
        }
        case "captured": set({ k: "ref", ref: frame.env }); break;
        case "resolve": {
          let current = read(o.from);
          let ref = current.k === "ref" ? current.ref : undefined;
          while (ref !== undefined) {
            const env = path.heap.get(ref);
            if (env?.kind !== "env") { ref = undefined; break; }
            if (env.scope === o.scope) break;
            ref = env.parent;
          }
          if (ref === undefined) { gap(path, site, "Unresolved lexical scope."); return "stop"; }
          current = { k: "ref", ref };
          set(current);
          break;
        }
        case "load": case "store": {
          const env = read(o.env);
          const record = env.k === "ref" ? path.heap.get(env.ref) : undefined;
          if (record?.kind !== "env") { gap(path, site, "Binding access through an unresolved environment."); return "stop"; }
          const cell = `${(env as Extract<V, { k: "ref" }>).ref}.${o.name}`;
          if (o.op === "store") {
            record.cells.set(o.name, read(o.value));
            const origin = o.value.kind === "ref" ? frame.origins!.get(o.value.id) : undefined;
            if (origin) path.cellOrigins.set(cell, origin); else path.cellOrigins.delete(cell);
            break;
          }
          const value = record.cells.get(o.name) ?? { k: "prim", v: undefined };
          if (item.id && env.k === "ref" && env.ref < seedNext) frame.origins!.set(item.id, `${o.scope}.${o.name}`);
          else if (item.id && path.cellOrigins.has(cell)) frame.origins!.set(item.id, path.cellOrigins.get(cell)!);
          const origin = o.env.kind === "ref" ? definitions.get(`${frame.fn.id}:${o.env.id}`) : undefined;
          if (origin === "captured" || origin === "resolve") path.stages.add(`capture:${o.name}=${value.k === "sym" ? value.id.split(":")[0] : value.k}`);
          if (value.k === "one") {
            const choose = (target: Path, index: number) => {
              const meta = value.meta?.[index];
              if (meta && !meta.certified && options.certify) target.imprecise.push(`history option for ${o.name} at line ${site.line}`);
              if (meta?.reentry !== undefined) target.reentered.push(meta.reentry);
            };
            for (const [index, option] of value.options.slice(1).entries()) {
              const alternative = clone(path);
              const target = alternative.stack[alternative.stack.length - 1];
              (alternative.heap.get((env as Extract<V, { k: "ref" }>).ref) as Extract<HeapObject, { kind: "env" }>).cells.set(o.name, option);
              if (item.id) target.values.set(item.id, option);
              choose(alternative, index + 1);
              fork(alternative);
            }
            record.cells.set(o.name, value.options[0]);
            choose(path, 0);
            set(value.options[0]);
          } else set(value);
          break;
        }
        case "slot": set({ k: "ref", ref: allocate(path, { kind: "slot", value: { k: "prim", v: undefined } }) }); break;
        case "slotLoad": case "slotStore": {
          const slot = read(o.slot);
          const record = slot.k === "ref" ? path.heap.get(slot.ref) : undefined;
          if (record?.kind !== "slot") { gap(path, site, "Unresolved temporary."); return "stop"; }
          if (o.op === "slotStore") record.value = read(o.value); else set(record.value);
          break;
        }
        case "closure": {
          const env = o.env.kind === "empty" ? { k: "ref" as const, ref: allocate(path, { kind: "env", scope: "<none>", cells: new Map() }) } : read(o.env);
          if (env.k !== "ref") { gap(path, site, "Closure over an unresolved environment."); return "stop"; }
          set({ k: "ref", ref: allocate(path, { kind: "function", fn: o.fn, env: env.ref, props: new Map() }) });
          path.stages.add("closure:" + (functions.get(o.fn)?.name ?? o.fn));
          break;
        }
        case "global": {
          const known = path.globals.get(o.name);
          set(known ?? (constructors.has(o.name) ? { k: "builtin", name: o.name } : symbol(`global:${o.name}`, o.name)));
          break;
        }
        case "globalStore": path.globals.set(o.name, read(o.value)); break;
        case "allocate": set({ k: "ref", ref: allocate(path, { kind: "object", props: new Map(), open: false }) }); break;
        case "get": {
          const object = resolve(path, read(o.object));
          const key = read(o.key);
          const name = key.k === "prim" && typeof key.v === "string" ? key.v : undefined;
          if (object.k === "prim" && (object.v === undefined || object.v === null)) {
            path.exit = { kind: "throw", at: site, reason: "TypeError: property read on nullish" }; return "stop";
          }
          if (object.k === "ref") {
            const record = path.heap.get(object.ref);
            if (record?.kind === "collection") {
              const op = constructors.get(record.ctor)?.operations.find(candidate => candidate.method === name);
              const via = o.object.kind === "ref" ? frame.origins!.get(o.object.id) : undefined;
              if (op && !facts.escaped.has(record.site)) { set({ k: "method", receiver: object.ref, op, ...(via ? { via } : {}) }); path.stages.add("receiver"); break; }
              path.stages.add("receiver-unresolved");
              opaque(path, site, `${frame.fn.id}:${item.id}`);
              set(symbol(`get:${frame.fn.id}:${item.id}`, `property ${name ?? "?"}`));
              if (name !== undefined) propertyOf.set(`get:${frame.fn.id}:${item.id}`, name);
              break;
            }
            if ((record?.kind === "object" || record?.kind === "function") && name !== undefined && record.props.has(name)) { set(record.props.get(name)!); break; }
            if (record?.kind === "object" && !record.open && name !== undefined) { set({ k: "prim", v: undefined }); break; }
          }
          const controlled = isArbitrary(object);
          if (object.k === "sym" || object.k === "lookup" || object.k === "one") opaque(path, site, `${frame.fn.id}:${item.id}`, controlled);
          set(symbol(`get:${frame.fn.id}:${item.id}`, `${describe(path, object)}.${name ?? "[computed]"} (line ${site.line})`));
          if (name !== undefined) propertyOf.set(`get:${frame.fn.id}:${item.id}`, name);
          if (controlled) arbitrary.add(`get:${frame.fn.id}:${item.id}`);
          break;
        }
        case "put": {
          const object = resolve(path, read(o.object));
          const key = read(o.key);
          const record = object.k === "ref" ? path.heap.get(object.ref) : undefined;
          if ((record?.kind === "object" || record?.kind === "function") && key.k === "prim" && typeof key.v === "string") record.props.set(key.v, read(o.value));
          else if (record?.kind === "object") record.open = true;
          else if (object.k === "prim" && (object.v === undefined || object.v === null)) {
            path.exit = { kind: "throw", at: site, reason: "TypeError: property write on nullish" }; return "stop";
          } else opaque(path, site, `${frame.fn.id}:${item.id}`, isArbitrary(object));
          if (options.identity && record?.kind === "object" && record.escaped) expose(path, read(o.value));
          break;
        }
        case "call": {
          call(path, frame, item, read(o.callee), read(o.receiver), o.args.map(read), o.construct);
          return path.exit ? "stop" : "continue";
        }
        case "constructThis": set(symbol(`new:${frame.fn.id}:${item.id}`, `object constructed at line ${site.line}`)); break;
        case "constructed": {
          const result = read(o.result);
          set(result.k === "ref" ? result : result.k === "prim" ? read(o.created) : symbol(`new:${frame.fn.id}:${item.id}`, `object constructed at line ${site.line}`));
          break;
        }
        case "compare": {
          const left = resolve(path, read(o.left)), right = resolve(path, read(o.right));
          const negate = o.relation === "!==" || o.relation === "!=";
          const loose = o.relation === "==" || o.relation === "!=";
          const isNullish = (value: V) => value.k === "prim" && (value.v === undefined || loose && value.v === null);
          const [subject, constant] = isNullish(right) ? [left, right] : isNullish(left) ? [right, left] : [undefined, undefined];
          if (left.k === "prim" && right.k === "prim") {
            const equal = loose ? left.v == right.v : left.v === right.v;
            set({ k: "prim", v: negate ? !equal : equal });
          } else if (subject && constant) {
            if (subject.k === "lookup") { set({ k: "test", probe: subject.probe, hitWhen: negate }); path.sentinel.add(subject.probe); }
            else if (subject.k === "sym") set({ k: "symtest", sym: subject.id, relation: loose ? "nullish" : "undefined", when: !negate });
            else if (subject.k === "ref" || subject.k === "builtin") set({ k: "prim", v: negate });
            else set(symbol(`compare:${frame.fn.id}:${item.id}`, "comparison"));
          } else {
            set(symbol(`compare:${frame.fn.id}:${item.id}`, `comparison at line ${site.line}`));
            // A comparison of caller-chosen values can come out either way at the caller's choice.
            if ([left, right].every(value => value.k === "prim" || isArbitrary(value))) arbitrary.add(`compare:${frame.fn.id}:${item.id}`);
          }
          break;
        }
        case "not": set({ k: "not", value: read(o.value) }); break;
        case "coerce": {
          const inputs = o.inputs.map(input => resolve(path, read(input)));
          if (options.coercion && o.what !== "typeof" && !o.what.startsWith("is ")) {
            const symbolic = inputs.filter(input => input.k !== "prim");
            const empty = inputs.length === 2 && inputs.some(input => input.k === "prim" && input.v === "");
            const toString = o.what === "AddEmptyStringInst" || o.what === "BinaryAddInst" && empty;
            const what = toString ? "string" : `${o.what}(${inputs.map(input => input.k === "prim" ? literalId(input.v) : "_").join(",")})`;
            if (symbolic.length === 1) { convert(path, frame, item, symbolic[0], toString ? "string" : "other", site, what); return path.exit ? "stop" : "continue"; }
          }
          if (o.what !== "typeof" && inputs.some(input => input.k !== "prim")) opaque(path, site, `${frame.fn.id}:${item.id}`);
          set(symbol(`value:${frame.fn.id}:${item.id}`, `${o.what} at line ${site.line}`));
          break;
        }
        case "phi": {
          const incoming = o.incoming.find(entry => entry.block === frame.previous);
          if (!incoming) { gap(path, site, "Phi without a matching predecessor."); return "stop"; }
          set(read(incoming.value));
          break;
        }
        case "unsupported": gap(path, site, `Unsupported operation: ${o.what}.`); return "stop";
      }
      return "continue";
    }
    const end = block.end.terminator as Terminator;
    const site = at(block.end.site);
    const go = (target: Path, to: string) => {
      const top = target.stack[target.stack.length - 1];
      const visit = `${target.stack.length}:${top.fn.id}:${to}`;
      const count = (target.visits.get(visit) ?? 0) + 1;
      target.visits.set(visit, count);
      if (count > budget.loop) { gap(target, site, "The loop iteration bound was reached."); return false; }
      top.previous = top.block; top.block = to; top.index = 0;
      return true;
    };
    switch (end.op) {
      case "jump": return go(path, end.to) ? "continue" : "stop";
      case "branch": {
        const test = operand(frame, end.test);
        const known = truthy(path, test);
        if (known !== undefined) return go(path, known ? end.then : end.else) ? "continue" : "stop";
        const other = clone(path);
        if (assume(other, test, false, site) && go(other, end.else)) fork(other);
        else if (other.exit) finished.push(other);
        if (!assume(path, test, true, site)) return "stop";
        return go(path, end.then) ? "continue" : "stop";
      }
      case "return": returnFrom(path, operand(frame, end.value), site); return path.exit ? "stop" : "continue";
      case "throw": path.exit = { kind: "throw", at: site, reason: "explicit throw" }; return "stop";
      case "unsupported": gap(path, site, `Unsupported control flow: ${end.what}.`); return "stop";
    }
  }

  function explore(seed: Path) {
    work.length = 0; finished.length = 0;
    work.push(seed);
    while (work.length) {
      const path = work.pop()!;
      while (!path.exit && step(path) === "continue") { /* advance */ }
      if (!path.exit) gap(path, at(), "Path ended without a completion.");
      finished.push(path);
    }
    if (work.length + finished.length >= budget.paths) for (const path of finished) path.stages.add("path-budget");
    return [...finished];
  }

  // ---- inquiry driver -------------------------------------------------------------------------
  const empty = (): Path => ({ heap: new Map(), next: 1, globals: new Map(), stack: [], lookups: [], stores: [], tests: new Map(),
    refined: new Map(), known: new Map(), conditions: [], applications: [], epochs: [], epoch: 0, steps: 0, visits: new Map(), stages: new Set(), calls: [],
    imprecise: [], unresolvedCalls: [], sentinel: new Set(), literals: [], reentered: [], cellOrigins: new Map() });
  const init = empty();
  const global = allocate(init, { kind: "env", scope: "<global>", cells: new Map() });
  const moduleFn = allocate(init, { kind: "function", fn: program.entry, env: global, props: new Map() });
  enter(init, moduleFn, [], { k: "prim", v: undefined }, undefined, at());
  const modules = explore(init).filter(path => path.exit?.kind === "return").slice(0, 2);
  const inquiries: Inquiry[] = [];
  if (!modules.length) return [{ label: entryName, conditions: [], stages: ["module-unresolved"], returnedCallables: [], calls: [], returns: [], speculative: false,
    facts: { facts: [], gaps: [{ source: at(), reason: "Module initialization did not complete within the model." }],
      assumptions: irAssumptions, paths: 0, applications: [], exceptions: [], exits: [] } }];

  const findEntry = (path: Path): number | undefined => {
    const candidates: V[] = [];
    const named = path.globals.get(entryName);
    if (named) candidates.push(named);
    for (const item of path.heap.values()) if (item.kind === "env" && item.cells.has(entryName)) candidates.push(item.cells.get(entryName)!);
    for (const candidate of candidates) if (candidate.k === "ref" && path.heap.get(candidate.ref)?.kind === "function") return candidate.ref;
    for (const [ref, item] of path.heap) if (item.kind === "function" && functions.get(item.fn)?.name === entryName) return ref;
    return undefined;
  };
  const invoke = (base: Path, ref: number, label: string, prefix: string[], literals: ConditionLiteral[] = [], exposed?: V) => {
    const seed = clone(base);
    seed.exit = undefined;
    seed.lookups = []; seed.stores = []; seed.tests = new Map(); seed.refined = new Map(); seed.applications = [];
    seed.epochs = []; seed.steps = 0; seed.visits = new Map(); seed.stages = new Set(); seed.conditions = [...prefix]; seed.calls = [];
    seed.imprecise = []; seed.unresolvedCalls = []; seed.sentinel = new Set(); seed.literals = [...literals]; seed.reentered = []; seed.cellOrigins = new Map();
    for (const item of seed.heap.values()) if (item.kind === "collection") item.fresh = false;
    // Earlier calls may have reassigned bindings that other functions write.
    for (const [ref2, item] of seed.heap) if (item.kind === "env") for (const name of item.cells.keys()) {
      const summary = facts.reassigned.get(`${item.scope}.${name}`);
      if (!summary || !ref2) continue;
      if (options.identity) {
        // Only values an earlier call left observable (persisting past caller code or the end of the call) are history.
        item.cells.set(name, withOptions(item.cells.get(name)!, summary.filter(entry => entry.observable)
          .map(entry => historyOption(seed, entry, `${item.scope}.${name}`, "earlier"))));
        continue;
      }
      item.cells.set(name, { k: "one", options: [item.cells.get(name)!, ...summary.map(entry =>
        entry.kind === "site" ? { k: "ref", ref: summaryObject(seed, entry.site, `cell:${item.scope}.${name}`) } as V :
        entry.kind === "literal" ? { k: "prim", v: entry.value } as V : symbol(`earlier:${item.scope}.${name}`, `${name} as written by ${[...new Set(summary.map(entry => entry.writer))].join(", ")} in an earlier call`))] });
    }
    if (options.identity && exposed) {
      // The caller held the returned value between calls and may have replaced any property of returned objects.
      expose(seed, exposed);
      for (const [objectRef, item] of seed.heap) if (item.kind === "object" && item.escaped) {
        for (const prop of item.props.keys()) {
          const value = symbol(`escaped:invoke:${objectRef}.${prop}`, `property ${prop} as the caller left it`);
          arbitrary.add(value.id);
          item.props.set(prop, value);
        }
        item.open = true;
      }
    }
    const fn = functions.get((seed.heap.get(ref) as Extract<HeapObject, { kind: "function" }>).fn)!;
    const args = fn.parameters.map((name, index) => symbol(`arg:${label}#${index}`, `${label} argument ${index + 1} (${name})`));
    const self = symbol(`this:${label}`, `${label} receiver`);
    for (const value of [...args, self]) arbitrary.add(value.id);
    seedNext = seed.next;
    currentFn = fn.id;
    enter(seed, ref, args, self, undefined, at(fn.site));
    return explore(seed).map(path => ({ path, fn }));
  };
  const record = (label: string, conditions: string[], runs: { path: Path; fn: IrFunction }[], returned: string[], speculative = false) => {
    const infeasible = observing ? realizability(runs.map(run => run.path)) : new Set<Path>();
    inquiries.push({ label, conditions, returnedCallables: returned, stages: [...new Set(runs.flatMap(run => [...run.path.stages]))].sort(),
      calls: [...new Map(runs.flatMap(run => run.path.calls).map(item => [JSON.stringify(item), item])).values()],
      returns: [...new Set(runs.flatMap(run => run.path.exit?.kind === "return" && run.path.exit.value ? [describe(run.path, run.path.exit.value)] : []))],
      speculative, facts: project(runs.map(run => run.path)), ...(observing ? { observations: observe(runs.map(run => run.path), infeasible) } : {}) });
  };
  /** Closures created by a run that escaped into opaque code may be invoked by it later with arbitrary arguments. */
  const escapedCallables = (runs: { path: Path }[], before: number, exclude: Set<number>) => {
    const base = runs.find(run => run.path.exit?.kind === "return") ?? runs[0];
    if (!base) return [];
    return [...base.path.heap].filter(([ref, item]) => ref >= before && item.kind === "function" && !exclude.has(ref))
      .map(([ref, item]) => ({ path: base.path, ref, name: functions.get((item as Extract<HeapObject, { kind: "function" }>).fn)!.name || "anonymous" }));
  };
  for (const initialized of modules) {
    const entry = findEntry(initialized);
    if (entry === undefined) {
      inquiries.push({ label: entryName, conditions: [], stages: ["entry-not-found"], returnedCallables: [], calls: [], returns: [], speculative: false, facts: { facts: [],
        gaps: [{ source: at(), reason: `No closure named ${entryName} was found after module initialization.` }],
        assumptions: irAssumptions, paths: 0, applications: [], exceptions: [], exits: [] } });
      continue;
    }
    const runs = invoke(initialized, entry, entryName, []);
    const returned: { path: Path; ref: number; name: string }[] = [];
    for (const { path } of runs) {
      if (path.exit?.kind !== "return" || !path.exit.value) continue;
      const value = resolve(path, path.exit.value);
      if (value.k !== "ref") continue;
      const item = path.heap.get(value.ref);
      if (item?.kind === "function") returned.push({ path, ref: value.ref, name: functions.get(item.fn)!.name });
      if (item?.kind === "object") for (const [prop, field] of item.props)
        if (field.k === "ref" && path.heap.get(field.ref)?.kind === "function") returned.push({ path, ref: field.ref, name: `${entryName}().${prop}` });
    }
    record(entryName, [], runs, [...new Set(returned.map(item => item.name))]);
    const before = initialized.next;
    for (const [index, item] of returned.slice(0, 6).entries()) {
      const label = `${entryName}() → ${item.name || "anonymous"} #${index}`;
      record(label, item.path.conditions, invoke(item.path, item.ref, label, item.path.conditions, item.path.literals, item.path.exit?.value), []);
    }
    // Speculative inquiries: callables that escaped to external code, two levels deep.
    const visited = new Set<string>();
    const unseen = (items: ReturnType<typeof escapedCallables>) => items.filter(item => {
      const id = (item.path.heap.get(item.ref) as Extract<HeapObject, { kind: "function" }>).fn;
      return !visited.has(id) && visited.add(id);
    });
    let frontier = unseen(escapedCallables(runs, before, new Set(returned.map(item => item.ref))));
    for (let depth = 0, budgetLeft = 6; depth < 2 && frontier.length && budgetLeft > 0; depth++) {
      const next: typeof frontier = [];
      for (const item of frontier.slice(0, budgetLeft)) {
        budgetLeft--;
        const label = `if invoked: ${item.name}`;
        const nested = invoke(item.path, item.ref, label, item.path.conditions, item.path.literals);
        record(label, item.path.conditions, nested, [], true);
        next.push(...unseen(escapedCallables(nested, item.path.next, new Set())));
      }
      frontier = next;
    }
  }
  return inquiries;

  // ---- Checkpoint 5 projection ---------------------------------------------------------------------
  function certifiedPath(path: Path) { return options.certify === true && !path.imprecise.length; }
  /** Store invariant: only the inquired function writes the collection, nothing escaped, and every explored call is complete. */
  function invariantHolds(paths: Path[], resource: string) {
    return !facts.escaped.has(resource) && [...facts.writers.get(resource) ?? []].every(fn => fn === currentFn) &&
      paths.every(path => path.exit?.kind !== "unresolved" && !path.unresolvedCalls.some(call => call.write));
  }
  /**
   * A hit is producible when some explored call stores a key that may equal the probed key, or other code writes the
   * collection. An unproducible hit is infeasible under a certified store invariant, and otherwise not certified.
   */
  function realizability(paths: Path[]) {
    const infeasible = new Set<Path>();
    for (const path of paths) for (const [probe, test] of path.tests) {
      if (!test.hit) continue;
      const lookup = path.lookups.find(item => item.probe === probe);
      if (!lookup) continue;
      const others = [...facts.writers.get(lookup.resource) ?? []].some(fn => fn !== currentFn) || facts.escaped.has(lookup.resource);
      if (others || paths.some(other => other.stores.some(store => store.resource === lookup.resource && coincide(path, lookup.key, store.key, other)))) continue;
      if (options.coercion && invariantHolds(paths, lookup.resource)) infeasible.add(path);
      else path.imprecise.push(`hit at line ${lookup.at.line} not shown producible`);
    }
    return infeasible;
  }
  /**
   * The collection a persistent binding holds at exit. With `withoutReentry`, a binding that only reentry could have
   * changed is read as its value when caller code does nothing, which a certified counterexample may choose.
   */
  function bindingAtExit(path: Path, binding: string, withoutReentry = false) {
    const dot = binding.lastIndexOf(".");
    const scope = binding.slice(0, dot), name = binding.slice(dot + 1);
    const values = [...path.heap].flatMap(([ref, item]) => ref < seedNext && item.kind === "env" && item.scope === scope && item.cells.has(name) ?
      [resolve(path, item.cells.get(name)!)] : []);
    const [value] = values;
    if (values.length !== 1) return undefined;
    if (value.k === "ref") return value.ref;
    if (withoutReentry && value.k === "one" && value.options[0].k === "ref" && value.meta?.slice(1).every(meta => meta.reentry !== undefined))
      return value.options[0].ref;
    return undefined;
  }
  /** Binding-reading, membership and certified negative relations. Never consulted by the Checkpoint 4 rule. */
  function extendedFacts(paths: Path[], base: Fact[]): Fact[] {
    const out: Fact[] = [];
    const mayUndefined = (path: Path, id: string) => id === "literal:undefined" || id.startsWith("stored:") ||
      !/^(literal|alloc|closure|object#)/.test(id) && path.known.get(id)?.undef !== false;
    const resources = new Set(paths.flatMap(path => [...path.lookups, ...path.stores].map(item => item.resource)));
    for (const resource of resources) {
      const stores = paths.flatMap(path => path.stores.filter(store => store.resource === resource).map(store => ({ path, store })));
      const undefinedStore = stores.find(({ path, store }) => mayUndefined(path, store.value) &&
        (!options.certify || certifiedPath(path) && (store.value === "literal:undefined" || arbitrary.has(store.value))));
      if (undefinedStore) out.push({ relation: "storesUndefined", values: [resource], evidence: [undefinedStore.store.at] });
      else if (options.certify && !stores.some(({ path, store }) => mayUndefined(path, store.value)) && invariantHolds(paths, resource))
        out.push({ relation: "neverStoresUndefined", values: [resource], evidence: stores.map(({ store }) => store.at) });
    }
    for (const [index, path] of paths.entries()) {
      const certified = certifiedPath(path) && path.exit?.kind === "return";
      for (const probe of path.sentinel)
        out.push({ relation: "sentinelProbe", values: [index, probe], evidence: path.lookups.filter(item => item.probe === probe).map(item => item.at) });
      const seen = new Set<number>();
      for (const lookup of path.lookups) {
        if (seen.has(lookup.probe)) continue;
        seen.add(lookup.probe);
        const miss = path.tests.get(lookup.probe)?.hit === false;
        const after = (seq?: number) => (item: { seq?: number }) => (item.seq ?? 0) > (seq ?? 0);
        const later = path.stores.filter(after(lookup.seq));
        const instance: Fact[] = [];
        if (certified && miss && !later.some(store => mayAlias(path, store.instance, lookup.instance) && coincide(path, store.key, lookup.key)) &&
            !path.unresolvedCalls.some(call => call.write && call.seq > (lookup.seq ?? 0)) && !path.reentered.some(epoch => epoch > lookup.epoch))
          instance.push({ relation: "noStoreAfter", values: [index, lookup.probe, lookup.resource, lookup.key, "none"], evidence: [lookup.at, path.exit!.at] });
        out.push(...instance);
        const exitRef = lookup.binding ? bindingAtExit(path, lookup.binding) : undefined;
        if (!lookup.binding || exitRef === lookup.instance) {
          // Later calls reach the probed instance itself, so the identity readings coincide for this probe.
          for (const fact of [...base, ...instance]) if (fact.values[0] === index && fact.values[1] === lookup.probe &&
              (fact.relation === "storesAfter" || fact.relation === "mayStoreAfter" || fact.relation === "noStoreAfter"))
            out.push({ ...fact, relation: fact.relation === "storesAfter" ? "storesToBinding" : fact.relation === "mayStoreAfter" ? "mayStoreToBinding" : "noStoreToBinding" } as Fact);
          continue;
        }
        const binding = lookup.binding;
        for (const store of later) {
          if (store.binding !== binding && store.instance !== exitRef) continue;
          const overwritten = path.stores.some(write => after(store.seq)(write) && mayAlias(path, write.instance, store.instance) &&
            write.value !== store.value && coincide(path, write.key, store.key));
          const reentry = (facts.writable.has(store.resource) || facts.reassigned.has(binding)) && path.epochs.some(entry => entry.epoch > store.epoch);
          if (store.key === lookup.key && exitRef === store.instance && !overwritten && !reentry)
            out.push({ relation: "storesToBinding", values: [index, lookup.probe, lookup.resource, lookup.key, store.value], evidence: [store.at, path.exit!.at] });
          else if (coincide(path, store.key, lookup.key))
            out.push({ relation: "mayStoreToBinding", values: [index, lookup.probe, lookup.resource, lookup.key, store.value], evidence: [store.at] });
        }
        // Certified absence: the binding ends on a collection allocated after the probe that nothing stored into, on a path
        // whose caller code may do nothing (every opaque call is caller-controlled and no reentry is assumed after it).
        const quiet = bindingAtExit(path, binding, true);
        const bound = quiet === undefined ? undefined : collectionOf(path, quiet);
        if (certified && miss && bound?.allocated && (bound.createdSeq ?? -1) > (lookup.seq ?? 0) &&
            !path.reentered.some(epoch => epoch >= (bound.createdEpoch ?? 0)) &&
            !path.stores.some(store => mayAlias(path, store.instance, quiet!)) &&
            !path.unresolvedCalls.some(call => call.write && call.seq > (bound.createdSeq ?? 0)))
          out.push({ relation: "noStoreToBinding", values: [index, lookup.probe, lookup.resource, lookup.key, "none"], evidence: [bound.at, path.exit!.at] });
      }
    }
    return out;
  }
  function observe(paths: Path[], infeasible: Set<Path>): PathObservation[] {
    const kindOf = (path: Path, value: V): { id: string; kind: ValueKind } => {
      const actual = resolve(path, value);
      if (actual.k === "prim") return { id: literalId(actual.v), kind: "literal" };
      if (actual.k === "lookup") return { id: `stored:${actual.probe}`, kind: "stored" };
      if (actual.k === "ref" || actual.k === "builtin") return { id: valueId(path, actual), kind: "object" };
      if (actual.k === "sym") return path.known.get(actual.id)?.undef ? { id: "literal:undefined", kind: "literal" } :
        { id: actual.id, kind: arbitrary.has(actual.id) ? "arbitrary" : "unknown" };
      return { id: valueId(path, actual), kind: "unknown" };
    };
    return paths.map((path, index) => {
      const exit = path.exit!;
      const bindings = exit.kind !== "return" ? [] : [...path.heap].flatMap(([ref, item]) => ref < seedNext && item.kind === "env" ?
        [...item.cells].map(([name, value]) => ({ binding: `${item.scope}.${name}`, name, ...kindOf(path, value) })) : []);
      return { path: index, exit: exit.kind, conditions: [...path.conditions], literals: [...path.literals],
        certified: certifiedPath(path), imprecise: [...new Set(path.imprecise)], infeasible: infeasible.has(path),
        ...(exit.kind === "return" && exit.value ? { returned: { ...kindOf(path, exit.value), at: exit.at } } : {}),
        bindings, unresolvedCalls: path.unresolvedCalls.map(call => ({ method: call.method, line: call.at.line })), lookups: path.lookups.length };
    });
  }

  // ---- fact projection (same relations and conventions as the source evaluator) ----------------
  function project(paths: Path[]): SemanticFacts {
    const out: Fact[] = [];
    const allProbes = new Set(paths.flatMap(path => path.lookups.map(item => item.probe)));
    for (const [index, path] of paths.entries()) {
      const seen = new Set<string>();
      for (const item of path.lookups) {
        const key = `${item.probe}`;
        if (seen.has(key)) continue;
        seen.add(key);
        out.push({ relation: "lookup", values: [index, item.probe, item.resource, item.key, `stored:${item.probe}`],
          evidence: path.lookups.filter(entry => entry.probe === item.probe).map(entry => entry.at) });
      }
      for (const [probe, test] of path.tests) out.push({ relation: test.hit ? "hit" : "miss", values: [index, probe], evidence: [test.at] });
      for (const [position, store] of path.stores.entries()) {
        const later = path.stores.slice(position + 1).filter(write => mayAlias(path, write.instance, store.instance));
        if (later.some(write => write.instance === store.instance && write.key === store.key)) continue;
        const interfering = later.filter(write => write.value !== store.value && mayCoincide(write.key, store.key));
        const reentry = facts.writable.has(store.resource) && path.epochs.some(entry => entry.epoch > store.epoch);
        for (const previous of store.after) {
          const evidence = [store.at, ...interfering.map(write => write.at)];
          const relation = !interfering.length && !reentry && previous.key === store.key ? "storesAfter" : "mayStoreAfter";
          if (relation === "storesAfter" || mayCoincide(previous.key, store.key))
            out.push({ relation, values: [index, previous.probe, store.resource, relation === "storesAfter" ? store.key : previous.key, store.value], evidence });
        }
      }
      const exit = path.exit!;
      if (exit.kind === "unresolved") {
        for (const probe of allProbes) if (!path.tests.has(probe)) out.push({ relation: "miss", values: [index, probe], evidence: [exit.at] });
      } else out.push({ relation: "complete", values: [index], evidence: [exit.at] });
      if (exit.kind === "return" && exit.value) {
        const value = resolve(path, exit.value);
        out.push({ relation: "returns", values: [index, value.k === "lookup" ? `stored:${value.probe}` : valueId(path, value)], evidence: [exit.at] });
      }
    }
    if (extended) out.push(...extendedFacts(paths, out));
    return { facts: out, paths: paths.length, assumptions: irAssumptions,
      applications: [...new Map(paths.flatMap(path => path.applications).map(item => [`${item.source.offset}:${item.outcome}`, item])).values()],
      exceptions: paths.flatMap(path => path.exit?.kind === "throw" ? [path.exit.at] : []),
      exits: paths.map((path, index) => ({ path: index, kind: path.exit!.kind === "unresolved" ? "unresolved" as const : path.exit!.kind })),
      gaps: paths.flatMap(path => path.exit?.kind === "unresolved" ? [{ reason: path.exit.reason!, source: path.exit.at }] : []) };
  }
}

// ---- flow-insensitive program facts -----------------------------------------------------------
/**
 * A write to a binding by a function other than its owner. `observable`: the written value can be seen by other code,
 * because caller code may run, or the call may end, before the same function overwrites it.
 */
type CellSource = ({ kind: "site"; site: string } | { kind: "literal"; value: Literal } | { kind: "param" } | { kind: "other" }) &
  { writer: string; observable: boolean };

/**
 * Allocation-site escape and binding-reassignment facts. A collection allocation is private when every
 * use is a contract method call on it, a binding or temporary store, a phi, a nullish comparison or a branch
 * test. A binding is reassigned when a function other than its scope's owner writes it.
 */
export function analyzeProgram(program: IrProgram, constructors: ReadonlyMap<string, SemanticPack["collections"][number]>) {
  const defs = new Map<string, { fn: IrFunction; item: Instruction }>();
  const node = (fn: IrFunction, value: Operand) => value.kind === "ref" ? `${fn.id}:${value.id}` : undefined;
  for (const fn of program.functions) for (const block of fn.blocks) for (const item of block.body) if (item.id) defs.set(`${fn.id}:${item.id}`, { fn, item });
  const globalName = (id: string | undefined) => { const def = id && defs.get(id); return def && def.item.operation.op === "global" ? def.item.operation.name : undefined; };
  const allocations = new Map<string, { ctor: string; site?: Site }>();
  const allocationAt = new Map<string, string>();
  for (const [id, { fn, item }] of defs) {
    const o = item.operation;
    if (o.op !== "call" || !o.construct) continue;
    const ctor = globalName(node(fn, o.callee));
    if (ctor && constructors.has(ctor)) {
      const site = `alloc:${item.site?.line ?? 0}:${item.site?.column ?? 0}:${ctor}`;
      allocations.set(site, { ctor, site: item.site });
      allocationAt.set(id, site);
    }
  }
  const carriers = new Map([...allocations.keys()].map(site => [site, new Set<string>()]));
  for (const [id, site] of allocationAt) carriers.get(site)!.add(id);
  const cells = new Map([...allocations.keys()].map(site => [site, new Set<string>()]));
  const contents = new Map([...allocations.keys()].map(site => [site, new Set<string>()]));
  const escaped = new Set<string>();
  const writable = new Set<string>();
  /** Functions containing a resolved write-key call on each allocation site. */
  const writers = new Map<string, Set<string>>();
  const methods = new Map<string, string>();
  const owner = new Map<string, string>();
  for (const fn of program.functions) for (const block of fn.blocks) for (const item of block.body)
    if (item.operation.op === "environment" && !owner.has(item.operation.scope)) owner.set(item.operation.scope, fn.id);
  const siteOf = (id: string | undefined) => { if (!id) return; for (const [site, set] of carriers) if (set.has(id)) return site; };
  let changed = true;
  while (changed) {
    changed = false;
    const add = (site: string, id: string) => { const set = carriers.get(site)!; if (!set.has(id)) { set.add(id); changed = true; } };
    const escape = (site: string) => { if (!escaped.has(site)) { escaped.add(site); changed = true; } };
    for (const fn of program.functions) for (const block of fn.blocks) {
      for (const item of block.body) {
        const o = item.operation;
        const id = item.id && `${fn.id}:${item.id}`;
        const uses: [Operand, string][] = [];
        switch (o.op) {
          case "store": {
            const site = siteOf(node(fn, o.value));
            if (site && !cells.get(site)!.has(`${o.scope}.${o.name}`)) { cells.get(site)!.add(`${o.scope}.${o.name}`); changed = true; }
            uses.push([o.env, "env"]);
            break;
          }
          case "load": for (const [site, set] of cells) if (set.has(`${o.scope}.${o.name}`) && id) add(site, id); uses.push([o.env, "env"]); break;
          case "slotStore": { const site = siteOf(node(fn, o.value)); if (site) { const slot = node(fn, o.slot)!; if (!cells.get(site)!.has(slot)) { cells.get(site)!.add(slot); changed = true; } } break; }
          case "slotLoad": { const slot = node(fn, o.slot); for (const [site, set] of cells) if (slot && set.has(slot) && id) add(site, id); break; }
          case "phi": for (const entry of o.incoming) { const site = siteOf(node(fn, entry.value)); if (site && id) add(site, id); } break;
          case "constructed": { const site = siteOf(node(fn, o.result)); if (site && id) add(site, id); break; }
          case "get": {
            const site = siteOf(node(fn, o.object));
            const name = o.key.kind === "literal" ? o.key.value : undefined;
            if (site) {
              const op = constructors.get(allocations.get(site)!.ctor)!.operations.find(candidate => candidate.method === name);
              if (op && id) methods.set(id, `${site}|${op.effect}`); else escape(site);
            }
            uses.push([o.key, "key"]);
            break;
          }
          case "call": {
            const method = methods.get(node(fn, o.callee) ?? "");
            const [receiverSite, effect] = method ? method.split("|") : [];
            const receiver = siteOf(node(fn, o.receiver));
            if (method && receiver === receiverSite) {
              if (effect === "write-key") {
                writable.add(receiverSite);
                writers.set(receiverSite, new Set([...writers.get(receiverSite) ?? [], fn.id]));
                if (id) add(receiverSite, id);
                const valueSite = siteOf(node(fn, o.args[1] ?? { kind: "empty" }));
                if (valueSite && !contents.get(receiverSite)!.has(valueSite)) { contents.get(receiverSite)!.add(valueSite); changed = true; }
                if (o.args[1]) uses.push([o.args[1], valueSite ? "stored" : "value"]);
              }
              if (effect === "read-key" && id) for (const stored of contents.get(receiverSite)!) add(stored, id);
              uses.push([o.args[0] ?? { kind: "empty" }, "key"]);
            } else {
              uses.push([o.callee, "escape"], [o.receiver, "escape"], ...o.args.map(arg => [arg, "escape"] as [Operand, string]));
            }
            break;
          }
          case "compare": case "not": break;
          case "put": uses.push([o.object, "escape"], [o.value, "escape"], [o.key, "escape"]); break;
          case "globalStore": uses.push([o.value, "escape"]); break;
          case "coerce": uses.push(...o.inputs.map(input => [input, "escape"] as [Operand, string])); break;
          case "closure": case "environment": case "resolve": break;
          default: break;
        }
        for (const [value, role] of uses) if (role === "escape") { const site = siteOf(node(fn, value)); if (site) escape(site); }
      }
      const end = block.end.terminator;
      if (end.op === "return" || end.op === "throw") { const site = siteOf(node(fn, end.value)); if (site) escape(site); }
    }
    for (const site of escaped) for (const stored of contents.get(site) ?? []) escape(stored);
    // A method value used anywhere other than as its receiver's callee exposes the collection.
    for (const fn of program.functions) for (const block of fn.blocks) for (const item of block.body) {
      const o = item.operation;
      const operands: Operand[] = o.op === "call" ? [o.receiver, ...o.args] : o.op === "store" ? [o.value] : o.op === "put" ? [o.value, o.object] :
        o.op === "phi" ? o.incoming.map(entry => entry.value) : o.op === "coerce" ? o.inputs : [];
      for (const value of operands) { const method = methods.get(node(fn, value) ?? ""); if (method) escape(method.split("|")[0]); }
      const end = block.end.terminator;
      if (end.op === "return") { const method = methods.get(node(fn, end.value) ?? ""); if (method) escape(method.split("|")[0]); }
    }
  }
  const reassigned = new Map<string, CellSource[]>();
  // Operations after which other code may observe a binding: anything that may run caller code.
  const effectful = new Set(["call", "get", "put", "coerce", "constructed", "globalStore", "unsupported"]);
  for (const fn of program.functions) {
    const parameter = (value: Operand): boolean => {
      const def = value.kind === "ref" ? defs.get(`${fn.id}:${value.id}`)?.item.operation : undefined;
      if (def?.op === "param") return true;
      if (def?.op !== "load" || owner.get(def.scope) !== fn.id) return false;
      // A local binding written only from parameters (or its undefined initializer) holds a parameter value.
      const writes = fn.blocks.flatMap(block => block.body).flatMap(item => item.operation.op === "store" &&
        item.operation.scope === def.scope && item.operation.name === def.name ? [item.operation.value] : []);
      return writes.some(write => write.kind === "ref") && writes.every(write => write.kind === "literal" && write.value === undefined ||
        write.kind === "ref" && defs.get(`${fn.id}:${write.id}`)?.item.operation.op === "param");
    };
    for (const block of fn.blocks) for (const [index, item] of block.body.entries()) {
      const o = item.operation;
      if (o.op !== "store" || owner.get(o.scope) === fn.id) continue;
      const key = `${o.scope}.${o.name}`;
      const site = siteOf(node(fn, o.value));
      let observable = true;
      for (const next of block.body.slice(index + 1)) {
        if (effectful.has(next.operation.op)) break;
        if (next.operation.op === "store" && next.operation.scope === o.scope && next.operation.name === o.name) { observable = false; break; }
      }
      const source: CellSource = { ...(site ? { kind: "site" as const, site } : o.value.kind === "literal" ? { kind: "literal" as const, value: o.value.value } :
        parameter(o.value) ? { kind: "param" as const } : { kind: "other" as const }), writer: fn.name || "anonymous", observable };
      reassigned.set(key, [...reassigned.get(key) ?? [], source]);
    }
  }
  return { allocations, allocationAt, escaped, writable, contents, reassigned, writers };
}
