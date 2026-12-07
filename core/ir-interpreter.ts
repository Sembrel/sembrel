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
  | { k: "method"; receiver: number; op: KeyedOperation }
  | { k: "presence"; probe: number }
  | { k: "lookup"; probe: number }
  | { k: "test"; probe: number; hitWhen: boolean }
  | { k: "symtest"; sym: string; relation: "undefined" | "nullish"; when: boolean }
  | { k: "not"; value: V }
  | { k: "one"; options: V[] };

type HeapObject =
  | { kind: "env"; scope: string; parent?: number; cells: Map<string, V> }
  | { kind: "collection"; ctor: string; site: string; at: Location; fresh: boolean; origin?: string }
  | { kind: "object"; props: Map<string, V>; open: boolean }
  | { kind: "function"; fn: string; env: number; props: Map<string, V> }
  | { kind: "slot"; value: V };

interface Knowledge { undef?: boolean; nullish?: boolean; truthy?: boolean; object?: boolean }
interface Frame { fn: IrFunction; values: Map<string, V>; env: number; args: V[]; self: V; block: string;
  previous?: string; index: number; target?: string; owner: string }
interface Lookup { probe: number; resource: string; instance: number; key: string; at: Location; epoch: number }
interface Store { resource: string; instance: number; key: string; value: string; at: Location; epoch: number; after: Lookup[] }
interface Path {
  heap: Map<number, HeapObject>; next: number; globals: Map<string, V>; stack: Frame[];
  lookups: Lookup[]; stores: Store[]; tests: Map<number, { hit: boolean; at: Location }>;
  refined: Map<number, boolean>; known: Map<string, Knowledge>; conditions: string[];
  applications: SemanticFacts["applications"]; epochs: { epoch: number; at: Location }[]; epoch: number;
  steps: number; visits: Map<string, number>; stages: Set<string>; calls: Inquiry["calls"];
  exit?: { kind: "return" | "throw" | "unresolved"; value?: V; at: Location; reason?: string };
}

export interface Inquiry {
  label: string; conditions: string[]; facts: SemanticFacts; stages: string[]; returnedCallables: string[];
  /** Ordinary calls reached on any path, with callee and argument provenance. */
  calls: { line: number; callee: string; args: string[] }[];
  /** Provenance of each normally returned value. */
  returns: string[];
  /** True when the callable is only reachable through external code that may invoke it. */
  speculative: boolean;
}

const literalId = (value: Literal) => `literal:${value === undefined ? "undefined" : JSON.stringify(value)}`;

export function inquire(program: IrProgram, source: Evidence & { text: string }, entryName: string,
    pack: SemanticPack = bundledSemanticPack, budget = { paths: 64, steps: 6000, depth: 4, loop: 2 }): Inquiry[] {
  const functions = new Map(program.functions.map(fn => [fn.id, fn]));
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
    globals: new Map(path.globals), stack: path.stack.map(frame => ({ ...frame, values: new Map(frame.values) })),
    lookups: [...path.lookups], stores: [...path.stores], tests: new Map(path.tests), refined: new Map(path.refined),
    known: new Map([...path.known].map(([id, item]) => [id, { ...item }])), conditions: [...path.conditions], applications: [...path.applications],
    epochs: [...path.epochs], visits: new Map(path.visits), stages: new Set(path.stages), calls: [...path.calls] });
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
    if (fact.object) Object.assign(derived, { truthy: true, nullish: false, undef: false });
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
      path.conditions.push(`${labelOf(actual.sym)} is ${holds ? "" : "not "}${actual.relation}`);
      return true;
    }
    if (actual.k === "sym") {
      if (!learn(path, actual.id, { truthy: outcome })) return false;
      path.conditions.push(`${actual.label} is ${outcome ? "truthy" : "falsy"}`);
      return true;
    }
    return truthy(path, actual) === outcome;
  };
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
  const symbol = (id: string, label: string): V => { labels.set(id, label); return { k: "sym", id, label }; };

  // ---- effects --------------------------------------------------------------------------------
  /** An opaque operation may reenter known code: reassigned persistent cells become unknown. */
  const opaque = (path: Path, site: Location, id: string) => {
    path.epoch++;
    path.epochs.push({ epoch: path.epoch, at: site });
    for (const item of path.heap.values()) if (item.kind === "env") for (const name of item.cells.keys())
      if (facts.reassigned.has(`${item.scope}.${name}`)) item.cells.set(name, symbol(`havoc:${id}:${item.scope}.${name}`, `${name} after an opaque call`));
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
    path.stack.push({ fn, values: new Map(), env: closure.env, args, self, block: fn.blocks[0].id, index: 0, target, owner: fn.id });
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
        at: { ...site, contract: contractCitation(pack, collection) } });
      frame.values.set(item.id!, { k: "ref", ref });
      return;
    }
    if (target.k === "method") { path.stages.add("target-operation"); return applyContract(path, frame, item, target, args, site); }
    if (target.k === "ref" && path.heap.get(target.ref)?.kind === "function" && !construct)
      return enter(path, target.ref, args, receiver, item.id, site);
    if (target.k === "prim") return void (path.exit = { kind: "throw", at: site, reason: "TypeError: not callable" });
    opaque(path, site, `${frame.fn.id}:${item.id}`);
    frame.values.set(item.id!, symbol(`call:${frame.fn.id}:${item.id}`, `result of call at line ${site.line}`));
  }

  function applyContract(path: Path, frame: Frame, item: Instruction, method: Extract<V, { k: "method" }>, args: V[], site: Location) {
    const collection = collectionOf(path, method.receiver)!;
    const op = method.op;
    const key = args[0] ?? { k: "prim", v: undefined };
    const keyId = valueId(path, key);
    const evidence: Location = { ...site, contract: contractCitation(pack, op) };
    path.stages.add("contract:" + op.effect);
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
        at: evidence, epoch: path.epoch, after: path.lookups.filter(entry => entry.instance === method.receiver) });
      frame.values.set(item.id!, { k: "ref", ref: method.receiver });
      return;
    }
    const prior = [...path.stores].reverse().find(entry => mayAlias(path, entry.instance, method.receiver) && mayCoincide(entry.key, keyId));
    if (valid === false || collection.fresh && !prior) {
      path.applications.push({ source: evidence, outcome: op.effect === "has-key" ? "false" : "undefined" });
      const probe = probeFor(`${frame.fn.id}:${item.id}`);
      path.lookups.push({ probe, resource: collection.site, instance: method.receiver, key: keyId, at: evidence, epoch: path.epoch });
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
    if (!earlier) path.lookups.push({ probe, resource: collection.site, instance: method.receiver, key: keyId, at: evidence, epoch: path.epoch });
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
          if (o.op === "store") { record.cells.set(o.name, read(o.value)); break; }
          const value = record.cells.get(o.name) ?? { k: "prim", v: undefined };
          const origin = o.env.kind === "ref" ? definitions.get(`${frame.fn.id}:${o.env.id}`) : undefined;
          if (origin === "captured" || origin === "resolve") path.stages.add(`capture:${o.name}=${value.k === "sym" ? value.id.split(":")[0] : value.k}`);
          if (value.k === "one") {
            for (const option of value.options.slice(1)) {
              const alternative = clone(path);
              const target = alternative.stack[alternative.stack.length - 1];
              (alternative.heap.get((env as Extract<V, { k: "ref" }>).ref) as Extract<HeapObject, { kind: "env" }>).cells.set(o.name, option);
              if (item.id) target.values.set(item.id, option);
              fork(alternative);
            }
            record.cells.set(o.name, value.options[0]);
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
              if (op && !facts.escaped.has(record.site)) { set({ k: "method", receiver: object.ref, op }); path.stages.add("receiver"); break; }
              path.stages.add("receiver-unresolved");
              opaque(path, site, `${frame.fn.id}:${item.id}`);
              set(symbol(`get:${frame.fn.id}:${item.id}`, `property ${name ?? "?"}`));
              break;
            }
            if ((record?.kind === "object" || record?.kind === "function") && name !== undefined && record.props.has(name)) { set(record.props.get(name)!); break; }
            if (record?.kind === "object" && !record.open && name !== undefined) { set({ k: "prim", v: undefined }); break; }
          }
          if (object.k === "sym" || object.k === "lookup" || object.k === "one") opaque(path, site, `${frame.fn.id}:${item.id}`);
          set(symbol(`get:${frame.fn.id}:${item.id}`, `${describe(path, object)}.${name ?? "[computed]"} (line ${site.line})`));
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
          } else opaque(path, site, `${frame.fn.id}:${item.id}`);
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
            if (subject.k === "lookup") set({ k: "test", probe: subject.probe, hitWhen: negate });
            else if (subject.k === "sym") set({ k: "symtest", sym: subject.id, relation: loose ? "nullish" : "undefined", when: !negate });
            else if (subject.k === "ref" || subject.k === "builtin") set({ k: "prim", v: negate });
            else set(symbol(`compare:${frame.fn.id}:${item.id}`, "comparison"));
          } else set(symbol(`compare:${frame.fn.id}:${item.id}`, `comparison at line ${site.line}`));
          break;
        }
        case "not": set({ k: "not", value: read(o.value) }); break;
        case "coerce": {
          const inputs = o.inputs.map(input => resolve(path, read(input)));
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
    refined: new Map(), known: new Map(), conditions: [], applications: [], epochs: [], epoch: 0, steps: 0, visits: new Map(), stages: new Set(), calls: [] });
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
  const invoke = (base: Path, ref: number, label: string, prefix: string[]) => {
    const seed = clone(base);
    seed.exit = undefined;
    seed.lookups = []; seed.stores = []; seed.tests = new Map(); seed.refined = new Map(); seed.applications = [];
    seed.epochs = []; seed.steps = 0; seed.visits = new Map(); seed.stages = new Set(); seed.conditions = [...prefix]; seed.calls = [];
    for (const item of seed.heap.values()) if (item.kind === "collection") item.fresh = false;
    // Earlier calls may have reassigned bindings that other functions write.
    for (const [ref2, item] of seed.heap) if (item.kind === "env") for (const name of item.cells.keys()) {
      const summary = facts.reassigned.get(`${item.scope}.${name}`);
      if (summary && ref2) item.cells.set(name, { k: "one", options: [item.cells.get(name)!, ...summary.map(entry =>
        entry.kind === "site" ? { k: "ref", ref: summaryObject(seed, entry.site, `cell:${item.scope}.${name}`) } as V :
        entry.kind === "literal" ? { k: "prim", v: entry.value } as V : symbol(`earlier:${item.scope}.${name}`, `${name} as written by ${[...new Set(summary.map(entry => entry.writer))].join(", ")} in an earlier call`))] });
    }
    const fn = functions.get((seed.heap.get(ref) as Extract<HeapObject, { kind: "function" }>).fn)!;
    const args = fn.parameters.map((name, index) => symbol(`arg:${label}#${index}`, `${label} argument ${index + 1} (${name})`));
    enter(seed, ref, args, symbol(`this:${label}`, `${label} receiver`), undefined, at(fn.site));
    return explore(seed).map(path => ({ path, fn }));
  };
  const record = (label: string, conditions: string[], runs: { path: Path; fn: IrFunction }[], returned: string[], speculative = false) => {
    inquiries.push({ label, conditions, returnedCallables: returned, stages: [...new Set(runs.flatMap(run => [...run.path.stages]))].sort(),
      calls: [...new Map(runs.flatMap(run => run.path.calls).map(item => [JSON.stringify(item), item])).values()],
      returns: [...new Set(runs.flatMap(run => run.path.exit?.kind === "return" && run.path.exit.value ? [describe(run.path, run.path.exit.value)] : []))],
      speculative, facts: project(runs.map(run => run.path)) });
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
      record(label, item.path.conditions, invoke(item.path, item.ref, label, item.path.conditions), []);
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
        const nested = invoke(item.path, item.ref, label, item.path.conditions);
        record(label, item.path.conditions, nested, [], true);
        next.push(...unseen(escapedCallables(nested, item.path.next, new Set())));
      }
      frontier = next;
    }
  }
  return inquiries;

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
    return { facts: out, paths: paths.length, assumptions: irAssumptions,
      applications: [...new Map(paths.flatMap(path => path.applications).map(item => [`${item.source.offset}:${item.outcome}`, item])).values()],
      exceptions: paths.flatMap(path => path.exit?.kind === "throw" ? [path.exit.at] : []),
      exits: paths.map((path, index) => ({ path: index, kind: path.exit!.kind === "unresolved" ? "unresolved" as const : path.exit!.kind })),
      gaps: paths.flatMap(path => path.exit?.kind === "unresolved" ? [{ reason: path.exit.reason!, source: path.exit.at }] : []) };
  }
}

// ---- flow-insensitive program facts -----------------------------------------------------------
type CellSource = ({ kind: "site"; site: string } | { kind: "literal"; value: Literal } | { kind: "other" }) & { writer: string };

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
  for (const fn of program.functions) for (const block of fn.blocks) for (const item of block.body) {
    const o = item.operation;
    if (o.op !== "store" || owner.get(o.scope) === fn.id) continue;
    const key = `${o.scope}.${o.name}`;
    const site = siteOf(node(fn, o.value));
    const source: CellSource = { ...(site ? { kind: "site" as const, site } : o.value.kind === "literal" ? { kind: "literal" as const, value: o.value.value } : { kind: "other" as const }), writer: fn.name || "anonymous" };
    reassigned.set(key, [...reassigned.get(key) ?? [], source]);
  }
  return { allocations, allocationAt, escaped, writable, contents, reassigned };
}
