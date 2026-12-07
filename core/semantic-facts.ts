import { createHash } from "node:crypto";
import ts from "typescript";
import type { Fact, Location } from "./conceptual-facts.ts";
import type { Evidence } from "./intelligence.ts";
import { bundledSemanticPack, contractCitation, type SemanticPack } from "./semantic-contracts.ts";
import { namedCallables, synchronous, type CallableBody, type CallableEvent, type CallableScenario, type ScenarioValue } from "./callable-perception.ts";

type Resource = { id: string; shape: "collection" | "dictionary" | "object" | "parameter"; evidence: Location[];
  constructorName?: string; objectKey?: true; aliased?: true; persistent?: true; fields?: ReadonlyMap<string, Value> };
type Value =
  | { kind: "resource"; resource: Resource }
  | { kind: "value"; id: string; string?: true; primitive?: string | boolean | number | null }
  | { kind: "lookup"; id: string; probe: number; presence?: true }
  | { kind: "closure"; id: string; body: CallableBody }
  | { kind: "callback"; id: string; effect?: "no-modeled-effects" | "throws" };
type Lookup = { probe: number; resource: Resource; key: string; value: string; at: Location; readAt?: Location };
type Store = { resource: Resource; key: string; value: string; at: Location; after: Lookup[] };
type Trace = {
  bindings: Map<ts.Symbol, Value>; lookups: Lookup[]; stores: Store[]; properties: { resource: Resource; key: string; at: Location }[];
  tests: Map<number, { hit: boolean; at: Location }>; returned?: { value: Value; at: Location };
  gap?: { reason: string; at: Location; related?: Location }; thrown?: Location;
  applications: { source: Location; outcome: "normal" | "undefined" | "false" | "TypeError" }[];
};
export interface SemanticFacts {
  facts: Fact[];
  gaps: { reason: string; source: Location; related?: Location }[];
  assumptions: string[];
  paths: number;
  applications: Trace["applications"];
  exceptions: Location[];
  callable?: CallableEvent[];
  exits?: { path: number; kind: "return" | "fallthrough" | "throw" | "unresolved" }[];
}
export type Grounding = "isolated" | "receiver-uses";

const assumptions = [
  "A synchronous entry is analyzed after module initialization, with standard built-ins and parameter types respected.",
  "Presence tests compare a captured lookup result with undefined. A hit model covers defined values only.",
  "Dictionary indices modeled here are string literals or string-typed parameters under their input contract.",
  "Property writes to parameters are assignment attempts. Runtime setters, proxies and failures are outside the model.",
];
const undefinedValue = { kind: "value", id: "undefined" } as const;
const valueId = (value: Value) => value.kind === "resource" ? value.resource.id : value.id;
const constantKey = (value: string) => "string:" + createHash("sha256").update(value).digest("hex");
const keysMayCoincide = (left: string, right: string) =>
  left === right || !(left.startsWith("string:") && right.startsWith("string:"));

class Unresolved extends Error {
  at: Location;
  related?: Location;
  constructor(at: Location, reason: string, related?: Location) {
    super(reason);
    this.at = at;
    this.related = related;
  }
}
class ExceptionalExit extends Error {
  at: Location;
  constructor(at: Location) { super("Modeled abrupt completion"); this.at = at; }
}

function parse(path: string, text: string) {
  const file = ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true);
  const host: ts.CompilerHost = {
    getSourceFile: name => name === path ? file : undefined, fileExists: name => name === path,
    readFile: name => name === path ? text : undefined, writeFile() {},
    getDefaultLibFileName: () => "", getCurrentDirectory: () => "", getDirectories: () => [],
    getCanonicalFileName: name => name, useCaseSensitiveFileNames: () => true, getNewLine: () => "\n",
  };
  const program = ts.createProgram([path], { noLib: true, noResolve: true, allowJs: true, noEmit: true }, host);
  return { file, checker: program.getTypeChecker(), recovered: program.getSyntacticDiagnostics(file).length > 0 };
}

/** Revision-local facts for a bounded synchronous source subset. No project or dependency code is executed. */
export function semanticFacts(source: Evidence, symbol: string, text: string, pack = bundledSemanticPack,
    grounding: Grounding = "receiver-uses", scenario?: CallableScenario): SemanticFacts {
  const events: CallableEvent[] = [];
  const scope = scenario ? [...assumptions,
    "This query covers the supplied abstract arguments and a bare invocation of the returned callable, when requested.",
    ...(scenario.invoke?.history === "prior-calls" ? ["The private collection may contain entries from earlier invocations."] : []),
    "A callback marked no-modeled-effects may return or throw. Its contract excludes mutation or retention of modeled state, reentry and changes to built-ins."] : assumptions;
  const unavailable = (reason: string) => ({ facts: [], gaps: [{ source, reason }], assumptions: scope, paths: 0,
    applications: [], exceptions: [], ...(scenario ? { callable: events, exits: [] } : {}) });
  if (text.length > 96_000) return unavailable("The selected file exceeds the semantic analysis budget.");
  const { file, checker, recovered } = parse(source.path, text);
  const declarations = scenario ? namedCallables(file, symbol) :
    file.statements.filter(ts.isFunctionDeclaration).filter(node => node.name?.text === symbol && node.body);
  const fn = declarations.length === 1 ? declarations[0] : undefined;
  let steps = 320, forks = 15;
  const at = (node: ts.Node): Location => ({ ...source,
    line: file.getLineAndCharacterOfPosition(node.getStart(file)).line + 1,
    offset: node.getStart(file), endLine: file.getLineAndCharacterOfPosition(node.getEnd()).line + 1,
  });
  let frame = scenario ? `${scenario.context}:entry` : "";
  const emit = (stage: CallableEvent["stage"], node: ts.Node, detail?: string, identity?: string, declaration?: ts.Node) => {
    if (scenario && events.length < 400) events.push({ stage, source: at(node), frame,
      ...(detail !== undefined ? { detail } : {}), ...(identity ? { identity } : {}), ...(declaration ? { declaration: at(declaration) } : {}) });
  };
  if (fn && !recovered) emit("identified", fn, symbol);
  if (recovered || !fn?.body || !synchronous(fn) || !scenario &&
      fn.parameters.some(param => !ts.isIdentifier(param.name) || param.initializer || param.dotDotDotToken))
    return unavailable(scenario ? "No uniquely resolved synchronous callable body was found." :
      "No supported synchronous function declaration with simple parameters was found.");
  const unresolved = (node: ts.Node, reason: string): never => { throw new Unresolved(at(node), reason); };
  const builtin = (node: ts.Node, name: string) => {
    if (!ts.isIdentifier(node) || node.text !== name) return false;
    const binding = checker.getSymbolAtLocation(node);
    // TypeScript provides a synthetic global undefined even in an isolated noLib program.
    return !binding || name === "undefined" && !binding.declarations?.length;
  };
  const resource = (node: ts.Node, shape: Resource["shape"],
      collection?: SemanticPack["collections"][number], objectKey = shape !== "parameter", context = frame): Value => ({
    kind: "resource", resource: { id: `${context ? context + ":" : ""}${shape}:${node.getStart(file)}`, shape,
      evidence: [collection ? { ...at(node), contract: contractCitation(pack, collection) } : at(node)],
      ...(collection ? { constructorName: collection.constructor } : {}), ...(objectKey ? { objectKey: true } : {}) },
  });
  const constructors = new Map(pack.collections.map(item => [item.constructor, item]));
  const operationFor = (receiver: Resource, call: ts.CallExpression) => {
    if (!receiver.constructorName || call.questionDotToken || !ts.isPropertyAccessExpression(call.expression) ||
        call.expression.questionDotToken || call.arguments.some(ts.isSpreadElement)) return;
    const method = call.expression.name.text;
    const op = constructors.get(receiver.constructorName)?.operations.find(item => item.method === method);
    return op && call.arguments.length === (op.effect === "write-key" ? 2 : 1) ? op : undefined;
  };
  const unwrap = (node: ts.Expression) => {
    while (ts.isParenthesizedExpression(node) || ts.isAsExpression(node) || ts.isNonNullExpression(node) ||
      ts.isTypeAssertionExpression(node) || ts.isSatisfiesExpression(node)) node = node.expression;
    return node;
  };
  const allocation = (node: ts.Expression, context = frame) => {
    if (ts.isNewExpression(node) && ts.isIdentifier(node.expression) && builtin(node.expression, node.expression.text) && !node.arguments?.length) {
      const contract = constructors.get(node.expression.text);
      if (contract) return resource(node, "collection", contract, true, context);
    }
    if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression) && builtin(node.expression.expression, "Object") &&
        node.expression.name.text === "create" && node.arguments.length === 1 &&
        node.arguments[0].kind === ts.SyntaxKind.NullKeyword) return resource(node, "dictionary", undefined, true, context);
    if (ts.isObjectLiteralExpression(node) && node.properties.length === 0) return resource(node, "object", undefined, true, context);
  };
  const alias = (value: Value, node: ts.Node): Value => value.kind !== "resource" ? value : { kind: "resource",
    resource: { ...value.resource, aliased: true, evidence: [...value.resource.evidence, at(node)] },
  };
  const root: Trace = { bindings: new Map(), lookups: [], stores: [], properties: [], tests: new Map(), applications: [] };
  const initialization = new Set<ts.Node>();
  for (const statement of file.statements) {
    if (!ts.isVariableStatement(statement) || !(statement.declarationList.flags & ts.NodeFlags.Const) ||
        statement.modifiers?.some(modifier => modifier.kind === ts.SyntaxKind.ExportKeyword)) continue;
    for (const declaration of statement.declarationList.declarations) {
      if (!ts.isIdentifier(declaration.name) || !declaration.initializer) continue;
      const binding = checker.getSymbolAtLocation(declaration.name);
      const init = unwrap(declaration.initializer);
      const prior = ts.isIdentifier(init) ? root.bindings.get(checker.getSymbolAtLocation(init)!) : undefined;
      const allocated = allocation(init, "");
      if (binding && allocated?.kind === "resource") {
        root.bindings.set(binding, { ...allocated, resource: { ...allocated.resource, persistent: true } });
        initialization.add(declaration.name);
      } else if (binding && prior) {
        root.bindings.set(binding, alias(prior, declaration));
        initialization.add(declaration.name);
        initialization.add(init);
      }
    }
  }
  // Keep identity separate from heap contents. Other entry points may alter contents even when the
  // allocation cannot escape. Only direct modeled calls with a discarded result qualify outside.
  const escaped = new Map<string, Location>();
  const receiverUses = new Map<string, Location[]>();
  let dynamicScope: Location | undefined;
  function audit(start: ts.Node, inside: boolean) {
    const pending = [start];
    while (pending.length) {
      const node = pending.pop()!;
      if (!inside && node === fn) continue;
      if (ts.isWithStatement(node) || ts.isCallExpression(node) && builtin(unwrap(node.expression), "eval"))
        dynamicScope ??= at(node);
      const binding = ts.isExportSpecifier(node) ? checker.getExportSpecifierLocalTargetSymbol(node) :
        ts.isShorthandPropertyAssignment(node) ? checker.getShorthandAssignmentValueSymbol(node) :
        ts.isIdentifier(node) && !initialization.has(node) ? checker.getSymbolAtLocation(node) : undefined;
      const value = binding && root.bindings.get(binding);
      if (value?.kind === "resource" && (!inside || receiverUses.has(value.resource.id))) {
        const receiver = value.resource;
        const access = node.parent;
        const call = access && ts.isPropertyAccessExpression(access) && access.expression === node ? access.parent : undefined;
        const op = call && ts.isCallExpression(call) && call.expression === access ? operationFor(receiver, call) : undefined;
        if (grounding === "receiver-uses" && ts.isExternalModule(file) && op && call &&
            (ts.isExpressionStatement(call.parent) || inside && op.effect !== "write-key")) {
          const uses = receiverUses.get(receiver.id) ?? [];
          if (!inside && uses.length < 8) uses.push({ ...at(call), contract: contractCitation(pack, op) });
          receiverUses.set(receiver.id, uses);
        } else if (!escaped.has(receiver.id)) escaped.set(receiver.id, at(node));
      }
      node.forEachChild(child => { pending.push(child); });
    }
  }
  const unavailableReceivers = new Map<ts.Symbol, Location>();
  const modifiedCaptures = new Map<ts.Symbol, Location>();
  if (root.bindings.size) {
    audit(file, false);
    if (receiverUses.size) audit(fn, true);
    for (const [binding, value] of root.bindings) {
      if (value.kind !== "resource") continue;
      const site = escaped.get(value.resource.id) ?? (grounding === "receiver-uses" ? dynamicScope : undefined);
      if (site) {
        if (grounding === "receiver-uses") unavailableReceivers.set(binding, site);
        root.bindings.delete(binding);
      } else if (receiverUses.has(value.resource.id)) {
        root.bindings.set(binding, { kind: "resource", resource: { ...value.resource,
          evidence: [...value.resource.evidence, ...receiverUses.get(value.resource.id)!] } });
      }
    }
  }
  const facts: Fact[] = [];
  if (!scenario) for (const parameter of fn.parameters) {
    const binding = checker.getSymbolAtLocation(parameter.name);
    if (!binding) return unavailable("A parameter binding could not be resolved.");
    const value: Value = parameter.type?.kind === ts.SyntaxKind.StringKeyword
      ? { kind: "value", id: `input:${parameter.getStart(file)}`, string: true } :
      resource(parameter, "parameter", undefined, parameter.type?.kind === ts.SyntaxKind.ObjectKeyword ||
        grounding === "receiver-uses" && checker.getTypeAtLocation(parameter.name).getCallSignatures().length > 0);
    root.bindings.set(binding, value);
    if (value.kind === "resource") facts.push({ relation: "parameter", values: [value.resource.id], evidence: [at(parameter)] });
  }
  const captured = new Set<ts.Symbol>();
  const privateAllocations = new Set<string>();
  const abrupt: Trace[] = [];
  const suppliedObjects = new WeakMap<object, Value>();
  const primitive = (value: string | boolean | number | null): Value => typeof value === "string" ?
    { kind: "value", id: constantKey(value), string: true, primitive: value } : typeof value === "number" ?
    { kind: "value", id: `number:${value === 0 ? 0 : value}`, primitive: value } :
    { kind: "value", id: `literal:${value === null ? ts.SyntaxKind.NullKeyword : value ? ts.SyntaxKind.TrueKeyword : ts.SyntaxKind.FalseKeyword}`,
      primitive: value };
  const isUndefined = (value: Value) => value === undefinedValue;
  const isNull = (value: Value) => value.kind === "value" && value.primitive === null;
  const isOpaque = (value: Value) => value.kind === "value" && !isUndefined(value) && !("primitive" in value);
  const truthiness = (value: Value, trace: Trace) => {
    if (isUndefined(value)) return false;
    if (value.kind === "value") return "primitive" in value ? Boolean(value.primitive) : undefined;
    if (value.kind === "lookup") return value.presence ? trace.tests.get(value.probe)?.hit : undefined;
    return true;
  };
  function argument(input: ScenarioValue, node: ts.Node, id: string, depth = 0): Value {
    if (depth > 8 || --steps < 0) return unresolved(node, "Abstract argument budget reached.");
    if (input === undefined) return undefinedValue;
    if (input === null || typeof input !== "object") return primitive(input);
    const existing = suppliedObjects.get(input);
    if (existing) return existing;
    if (input.kind === "callback") {
      const value = { kind: "callback", id, effect: input.effect } as const;
      suppliedObjects.set(input, value);
      return value;
    }
    if (input.kind === "unknown") return { kind: "value", id };
    const fields = new Map<string, Value>();
    const value: Value = { kind: "resource", resource: { id, shape: "object", evidence: [at(node)], objectKey: true, fields } };
    suppliedObjects.set(input, value);
    for (const [index, [key, field]] of Object.entries(input.fields ?? {}).entries())
      fields.set(key, argument(field, node, `${id}.${index}`, depth + 1));
    return value;
  }
  function initialize(name: ts.BindingName, value: Value, trace: Trace, depth = 0, parameter = false) {
    if (scenario && (depth > 8 || --steps < 0)) return unresolved(name, "Binding pattern budget reached.");
    if (ts.isIdentifier(name)) {
      const binding = checker.getSymbolAtLocation(name);
      if (!binding) return unresolved(name, "The declaration binding is unresolved.");
      trace.bindings.set(binding, value);
      emit(parameter ? "parameter-binding" : "binding", name, name.text, valueId(value));
      return;
    }
    if (isUndefined(value) || isNull(value)) throw new ExceptionalExit(at(name));
    if (!ts.isObjectBindingPattern(name) || value.kind !== "resource" || !value.resource.fields)
      return unresolved(name, "Binding requires a known ordinary record without getters or prototype effects.");
    for (const element of name.elements) {
      const key = element.propertyName ?? element.name;
      if (element.dotDotDotToken || !(ts.isIdentifier(key) || ts.isStringLiteral(key)) || key.text in Object.prototype)
        return unresolved(element, "Rest, computed or inherited binding properties are outside the model.");
      const field = value.resource.fields.get(key.text);
      emit("property", key, `${key.text}:${field === undefined ? "absent" : isUndefined(field) ? "undefined" : "supplied"}`);
      initialize(element.name, withDefault(field ?? undefinedValue, element.initializer, trace), trace, depth + 1, parameter);
    }
  }
  function withDefault(value: Value, initializer: ts.Expression | undefined, trace: Trace) {
    if (!initializer) return value;
    if (isOpaque(value) || value.kind === "lookup")
      return unresolved(initializer, "The input may be undefined, so initializer applicability is unresolved.");
    if (!isUndefined(value)) return value;
    emit("default", initializer);
    return expression(initializer, trace);
  }
  function bindArguments(body: CallableBody, inputs: readonly ScenarioValue[], trace: Trace) {
    const parameters = body.parameters.filter(param => !(ts.isIdentifier(param.name) && param.name.text === "this"));
    const args = inputs.map((value, index) => argument(value, body, `${frame}:arg:${index}`));
    for (const [index, parameter] of parameters.entries()) {
      if (parameter.dotDotDotToken) return unresolved(parameter, "Rest argument arrays are outside the model.");
      const value = args[index] ?? undefinedValue;
      emit("argument", parameter, index >= args.length ? "omitted" : isUndefined(value) ? "undefined" : isNull(value) ? "null" : "supplied");
      initialize(parameter.name, withDefault(value, parameter.initializer, trace), trace, 0, true);
    }
  }
  function lexicalLinks(body: CallableBody, trace: Trace) {
    const scan = (node: ts.Node) => {
      if (--steps < 0) return unresolved(node, "Callable capture scan budget reached.");
      if (ts.isFunctionLike(node)) return;
      if (ts.isIdentifier(node)) {
        const binding = checker.getSymbolAtLocation(node);
        const value = binding && trace.bindings.get(binding);
        if (value) emit("capture-link", node, node.text, valueId(value), binding?.valueDeclaration);
      }
      ts.forEachChild(node, scan);
    };
    if (body.body) scan(body.body);
  }

  const lookup = (trace: Trace, node: ts.Node, receiver: Resource, key: string, site = at(node), presence = false): Value => {
    if (!receiver.persistent) return unresolved(node, "The lookup receiver has no established persistent allocation.");
    if ([...trace.stores, ...trace.lookups].some(prior => prior.resource.id === receiver.id && keysMayCoincide(prior.key, key)))
      return unresolved(node, "A prior access to the same location may constrain the lookup result.");
    const probe = node.getStart(file), value = `read:${probe}`;
    trace.lookups.push({ resource: receiver, key, value, probe, at: site });
    return { kind: "lookup", id: presence ? `presence:${probe}` : value, probe, ...(presence ? { presence: true } : {}) };
  };
  const propertyKey = (node: ts.Expression, trace: Trace) => {
    const value = expression(node, trace);
    if (!(value.kind === "value" && value.string)) return unresolved(node, "Property-key coercion is outside the model.");
    return valueId(value);
  };
  function writable(binding: ts.Symbol) {
    let declaration = binding.valueDeclaration;
    if (scenario) while (declaration && ts.isBindingElement(declaration)) {
      const parent: ts.Node = declaration.parent.parent;
      declaration = ts.isBindingElement(parent) || ts.isParameter(parent) || ts.isVariableDeclaration(parent) ? parent : undefined;
    }
    return declaration && (ts.isParameter(declaration) ||
      ts.isVariableDeclaration(declaration) && !!(declaration.parent.flags & ts.NodeFlags.Let));
  }
  function expression(raw: ts.Expression, trace: Trace, depth = 0): Value {
    const node = unwrap(raw);
    if (--steps < 0 || depth > 12) return unresolved(node, "Semantic expression budget reached.");
    if (scenario && ts.isCallExpression(node)) emit("operation", node, "Call expression reached");
    if (ts.isStringLiteralLike(node)) return primitive(node.text);
    if (node.kind === ts.SyntaxKind.TrueKeyword || node.kind === ts.SyntaxKind.FalseKeyword || node.kind === ts.SyntaxKind.NullKeyword)
      return primitive(node.kind === ts.SyntaxKind.NullKeyword ? null : node.kind === ts.SyntaxKind.TrueKeyword);
    if (ts.isNumericLiteral(node)) return primitive(Number(node.text));
    if (ts.isIdentifier(node)) {
      if (builtin(node, "undefined")) return undefinedValue;
      const binding = checker.getSymbolAtLocation(node);
      const escape = binding && unavailableReceivers.get(binding);
      if (escape) throw new Unresolved(at(node), "The collection has a reference that could expose it or change method dispatch.", escape);
      const changed = binding && modifiedCaptures.get(binding);
      if (changed) throw new Unresolved(at(node), "Earlier calls may have reassigned this captured cell.", changed);
      const value = binding && trace.bindings.get(binding);
      if (value && binding && captured.has(binding)) emit("capture", node, node.text, valueId(value), binding.valueDeclaration);
      return value ?? unresolved(node, "The value or lexical binding is unresolved.");
    }
    if (scenario && (ts.isArrowFunction(node) || ts.isFunctionExpression(node))) {
      const id = `${frame}:closure:${node.getStart(file)}`;
      emit("closure", node, undefined, id);
      lexicalLinks(node, trace);
      return { kind: "closure", id, body: node };
    }
    if (scenario && ts.isObjectLiteralExpression(node)) {
      const value = resource(node, "object");
      const fields = new Map<string, Value>();
      for (const prop of node.properties) {
        if (!ts.isPropertyAssignment(prop) || !(ts.isIdentifier(prop.name) || ts.isStringLiteral(prop.name)) || prop.name.text === "__proto__")
          return unresolved(prop, "The object literal may have computed keys, accessors or external effects.");
        fields.set(prop.name.text, expression(prop.initializer, trace, depth + 1));
      }
      if (value.kind === "resource") return { kind: "resource", resource: { ...value.resource, fields } };
    }
    const allocated = allocation(node);
    if (allocated) return allocated;
    if (ts.isElementAccessExpression(node) && !node.questionDotToken) {
      const receiver = expression(node.expression, trace, depth + 1);
      if (receiver.kind === "resource" && receiver.resource.shape === "dictionary")
        return lookup(trace, node, receiver.resource, propertyKey(node.argumentExpression, trace));
    }
    if (ts.isPropertyAccessExpression(node) && !node.questionDotToken && node.name.text === "length") {
      const base = expression(node.expression, trace, depth + 1);
      if (base.kind === "value" && base.string) return { kind: "value", id: `length:${base.id}` };
    }
    if (ts.isCallExpression(node) && !node.questionDotToken && ts.isPropertyAccessExpression(node.expression) &&
        !node.expression.questionDotToken) {
      const receiver = expression(node.expression.expression, trace, depth + 1);
      if (receiver.kind === "resource" && receiver.resource.constructorName) {
        emit("receiver", node.expression.expression, receiver.resource.constructorName, receiver.resource.id);
        const op = operationFor(receiver.resource, node);
        if (!op)
          return unresolved(node, "No applicable contract for the resolved collection operation and argument shape.");
        const key = expression(node.arguments[0], trace, depth + 1);
        const value = node.arguments[1] && expression(node.arguments[1], trace, depth + 1);
        const site = { ...at(node), contract: contractCitation(pack, op) };
        if (op.key === "weakly-held" && !(key.kind === "resource" && key.resource.objectKey || key.kind === "closure" || key.kind === "callback")) {
          if (key.kind !== "value" || scenario && isOpaque(key)) throw new Unresolved(site, "The contract requires a proven weakly held key.");
          if (op.invalid === "TypeError") {
            trace.applications.push({ source: site, outcome: "TypeError" });
            throw new ExceptionalExit(site);
          }
          trace.applications.push({ source: site, outcome: op.invalid === "false" ? "false" : "undefined" });
          return op.invalid === "false" ? primitive(false) : undefinedValue;
        }
        if (op.effect !== "write-key") {
          const prior = scenario && op.effect === "read-key" && !trace.stores.some(store =>
            store.resource.id === receiver.resource.id && keysMayCoincide(store.key, valueId(key))) &&
            trace.lookups.find(item => item.resource.id === receiver.resource.id && item.key === valueId(key) && trace.tests.get(item.probe)?.hit);
          if (prior) trace.lookups[trace.lookups.indexOf(prior)] = { ...prior, readAt: site };
          const result: Value = prior ? { kind: "lookup", id: prior.value, probe: prior.probe } :
            lookup(trace, node, receiver.resource, valueId(key), site, op.effect === "has-key");
          trace.applications.push({ source: site, outcome: "normal" });
          return result;
        }
        trace.stores.push({ resource: receiver.resource, key: valueId(key), value: valueId(value!), at: site, after: [...trace.lookups] });
        trace.applications.push({ source: site, outcome: "normal" });
        return receiver;
      }
    }
    if (scenario && ts.isCallExpression(node) && !node.questionDotToken && ts.isIdentifier(node.expression) &&
        !node.arguments.some(ts.isSpreadElement)) {
      const target = expression(node.expression, trace, depth + 1);
      for (const input of node.arguments) expression(input, trace, depth + 1);
      if (target.kind !== "callback" || !target.effect)
        return unresolved(node, "The call could throw, reenter or mutate reachable state. No callback effect contract applies.");
      emit("callback", node, target.effect, target.id);
      if (target.effect === "throws") throw new ExceptionalExit(at(node));
      emit("throw", node, "Possible callback exception");
      abrupt.push({ ...fork(trace), thrown: at(node) });
      return { kind: "value", id: `${frame}:result:${node.getStart(file)}` };
    }
    if (scenario && (ts.isConditionalExpression(node) || ts.isBinaryExpression(node) &&
        [ts.SyntaxKind.AmpersandAmpersandToken, ts.SyntaxKind.BarBarToken, ts.SyntaxKind.QuestionQuestionToken].includes(node.operatorToken.kind))) {
      const value = expression(ts.isConditionalExpression(node) ? node.condition : node.left, trace, depth + 1);
      const nullish = ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.QuestionQuestionToken;
      const test = nullish ? isOpaque(value) || value.kind === "lookup" ? undefined : isNull(value) || isUndefined(value) : truthiness(value, trace);
      if (test === undefined) return unresolved(node, "The lazy expression has an unresolved condition.");
      emit("branch", node, String(test));
      if (ts.isConditionalExpression(node)) return expression(test ? node.whenTrue : node.whenFalse, trace, depth + 1);
      const selectRight = node.operatorToken.kind === ts.SyntaxKind.BarBarToken ? !test : test;
      return selectRight ? expression(node.right, trace, depth + 1) : value;
    }
    if (scenario && (ts.isPrefixUnaryExpression(node) || ts.isPostfixUnaryExpression(node)) &&
        (node.operator === ts.SyntaxKind.PlusPlusToken || node.operator === ts.SyntaxKind.MinusMinusToken)) {
      const target = unwrap(node.operand);
      const binding = ts.isIdentifier(target) && checker.getSymbolAtLocation(target);
      const old = expression(target, trace, depth + 1);
      if (!binding || !writable(binding) || old.kind !== "value" || typeof old.primitive !== "number")
        return unresolved(node, "Updating this value requires unmodeled coercion or assignment semantics.");
      const value = primitive(old.primitive + (node.operator === ts.SyntaxKind.PlusPlusToken ? 1 : -1));
      trace.bindings.set(binding, value);
      emit("binding", target, target.getText(file), valueId(value));
      return ts.isPrefixUnaryExpression(node) ? value : old;
    }
    if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.EqualsToken) {
      const target = unwrap(node.left);
      if (ts.isIdentifier(target)) {
        const binding = checker.getSymbolAtLocation(target);
        if (binding && trace.bindings.has(binding) && writable(binding)) {
          const value = expression(node.right, trace, depth + 1);
          trace.bindings.set(binding, alias(value, node));
          return value;
        }
      }
      if (ts.isElementAccessExpression(target) || ts.isPropertyAccessExpression(target)) {
        const receiver = expression(target.expression, trace, depth + 1);
        if (receiver.kind === "resource" && receiver.resource.shape !== "collection" && !target.questionDotToken) {
          const index = ts.isPropertyAccessExpression(target) ? constantKey(target.name.text) : propertyKey(target.argumentExpression, trace);
          const value = expression(node.right, trace, depth + 1);
          trace.properties.push({ resource: receiver.resource, key: index, at: at(node) });
          if (receiver.resource.shape !== "dictionary")
            return unresolved(node, "A property write may invoke a runtime setter or fail.");
          trace.stores.push({ resource: receiver.resource, key: index, value: valueId(value), at: at(node), after: [...trace.lookups] });
          return value;
        }
      }
    }
    return unresolved(node, "The operation is outside the semantic model or may have unknown effects.");
  }

  function fork(trace: Trace): Trace {
    return { bindings: new Map(trace.bindings), lookups: [...trace.lookups], stores: [...trace.stores],
      properties: [...trace.properties], tests: new Map(trace.tests), applications: [...trace.applications] };
  }
  const returned = (trace: Trace, node: ts.Node, value: Value): Trace => {
    emit("return", node, value.kind, valueId(value));
    return { ...trace, returned: { value, at: at(node) } };
  };
  function attempt(trace: Trace, action: () => Trace[]): Trace[] {
    try {
      return action();
    } catch (error) {
      if (error instanceof ExceptionalExit) return [{ ...trace, thrown: error.at }];
      if (!(error instanceof Unresolved)) throw error;
      return [{ ...trace, gap: { reason: error.message, at: error.at, related: error.related } }];
    }
  }
  function run(node: ts.Statement, trace: Trace, depth = 0): Trace[] {
    if (trace.returned || trace.gap || trace.thrown) return [trace];
    return attempt(trace, () => {
      if (--steps < 0 || depth > 16) return unresolved(node, "Semantic statement budget reached.");
      if (ts.isBlock(node)) return node.statements.reduce((paths, step) => paths.flatMap(item => run(step, item, depth + 1)), [trace]);
      if (ts.isVariableStatement(node) && (node.declarationList.flags & (ts.NodeFlags.Const | ts.NodeFlags.Let))) {
        for (const declaration of node.declarationList.declarations) {
          if (!scenario && !ts.isIdentifier(declaration.name)) return unresolved(declaration, "Destructuring is outside the semantic model.");
          const value = declaration.initializer ? expression(declaration.initializer, trace) : undefinedValue;
          initialize(declaration.name, declaration.initializer && ts.isIdentifier(unwrap(declaration.initializer)) ? alias(value, declaration) : value,
            trace);
        }
        return [trace];
      }
      if (ts.isExpressionStatement(node)) { expression(node.expression, trace); return [trace]; }
      if (ts.isReturnStatement(node)) return [returned(trace, node, node.expression ? expression(node.expression, trace) : undefinedValue)];
      if (scenario && ts.isThrowStatement(node)) {
        expression(node.expression, trace);
        emit("throw", node, "Explicit throw");
        throw new ExceptionalExit(at(node));
      }
      if (ts.isIfStatement(node)) {
        const test = unwrap(node.expression);
        const alternatives = (value: Value, present: boolean) => {
          if (value.kind !== "lookup") return undefined;
          const assumed = trace.tests.get(value.probe);
          const prior = trace.lookups.find(item => item.probe === value.probe);
          const fresh = scenario?.invoke?.history === "fresh" && prior && privateAllocations.has(prior.resource.id);
          if (!assumed && !fresh && forks-- <= 0) return unresolved(node, "Semantic path budget reached.");
          return (assumed ? [assumed.hit] : fresh ? [false] : [true, false]).flatMap(hit => {
            const branch = fork(trace);
            branch.tests.set(value.probe, { hit, at: at(test) });
            emit("branch", test, hit ? "hit" : "miss", String(value.probe));
            const selected = hit === present ? node.thenStatement : node.elseStatement;
            return selected ? run(selected, branch, depth + 1) : [branch];
          });
        };
        if (ts.isBinaryExpression(test) && (test.operatorToken.kind === ts.SyntaxKind.ExclamationEqualsEqualsToken ||
            test.operatorToken.kind === ts.SyntaxKind.EqualsEqualsEqualsToken)) {
          const left = expression(test.left, trace), right = expression(test.right, trace);
          const probe = valueId(left) === "undefined" ? right : valueId(right) === "undefined" ? left : undefined;
          const unequal = test.operatorToken.kind === ts.SyntaxKind.ExclamationEqualsEqualsToken;
          if (probe?.kind === "lookup" && !probe.presence) return alternatives(probe, unequal)!;
          if (scenario && left.kind === "value" && right.kind === "value" && !isOpaque(left) && !isOpaque(right)) {
            const selected = (left.primitive !== right.primitive) === unequal ? node.thenStatement : node.elseStatement;
            return selected ? run(selected, trace, depth + 1) : [trace];
          }
        } else if (scenario) {
          const testValue = expression(test, trace);
          if (testValue.kind === "lookup" && testValue.presence) return alternatives(testValue, true)!;
          const truth = truthiness(testValue, trace);
          if (truth !== undefined) {
            emit("branch", test, String(truth));
            const selected = truth ? node.thenStatement : node.elseStatement;
            return selected ? run(selected, trace, depth + 1) : [trace];
          }
        }
      }
      return unresolved(node, "The control flow is outside the semantic model.");
    });
  }

  function activate(body: CallableBody, inputs: readonly ScenarioValue[], trace: Trace): Trace[] {
    return attempt(trace, () => {
      bindArguments(body, inputs, trace);
      const node = body.body!;
      emit("body", node);
      return ts.isBlock(node) ? run(node, trace) : [returned(trace, node, expression(node, trace))];
    });
  }
  function retainedDispatch(body: CallableBody, trace: Trace) {
    const invalid = new Map<string, ts.Node>();
    const scan = (node: ts.Node, write = false) => {
      if (--steps < 0) return unresolved(node, "Captured receiver audit budget reached.");
      const binding = ts.isShorthandPropertyAssignment(node) ? checker.getShorthandAssignmentValueSymbol(node) :
        ts.isIdentifier(node) ? checker.getSymbolAtLocation(node) : undefined;
      const receiver = binding && trace.bindings.get(binding);
      if (write && binding && receiver) modifiedCaptures.set(binding, at(node));
      if (receiver?.kind === "resource" && privateAllocations.has(receiver.resource.id)) {
        const access = node.parent;
        const call = ts.isPropertyAccessExpression(access) && access.expression === node ? access.parent : undefined;
        const op = call && ts.isCallExpression(call) && call.expression === access && operationFor(receiver.resource, call);
        if (!op || op.effect === "write-key" && !ts.isExpressionStatement(call!.parent)) invalid.set(receiver.resource.id, node);
      }
      const assignment = ts.isBinaryExpression(node) && node.operatorToken.kind >= ts.SyntaxKind.FirstAssignment &&
        node.operatorToken.kind <= ts.SyntaxKind.LastAssignment;
      const update = (ts.isPrefixUnaryExpression(node) || ts.isPostfixUnaryExpression(node)) &&
        (node.operator === ts.SyntaxKind.PlusPlusToken || node.operator === ts.SyntaxKind.MinusMinusToken);
      ts.forEachChild(node, child => { scan(child, write || assignment && child === node.left || update && child === node.operand); });
    };
    if (body.body) scan(body.body);
    for (const [symbol, value] of trace.bindings) if (value.kind === "resource") {
      const use = invalid.get(value.resource.id);
      if (use) unavailableReceivers.set(symbol, at(use));
    }
  }
  const entries = scenario ? activate(fn, scenario.arguments, root) : run(fn.body as ts.Block, root);
  const invocation = scenario?.invoke;
  const traces = invocation ? entries.flatMap(trace => {
    const value = trace.returned?.value;
    if (value?.kind !== "closure") return [trace];
    const next = fork(trace);
    const body = value.body;
    if (!synchronous(body) || trace.stores.length || trace.lookups.length || trace.properties.length)
      return attempt(next, () => unresolved(body, "Continuation needs an asynchronous, generator or factory heap summary."));
    frame = `${value.id}:invoke`;
    captured.clear();
    privateAllocations.clear();
    modifiedCaptures.clear();
    for (const [binding, stored] of next.bindings) {
      captured.add(binding);
      if (stored.kind === "resource" && stored.resource.shape === "collection" && !stored.resource.persistent) {
        privateAllocations.add(stored.resource.id);
        next.bindings.set(binding, { kind: "resource", resource: { ...stored.resource, persistent: true } });
      }
    }
    emit("invoke", body, invocation.history, value.id);
    return attempt(next, () => {
      if (invocation.history === "prior-calls") retainedDispatch(body, next);
      return activate(body, invocation.arguments, next);
    });
  }) : entries;
  traces.push(...abrupt);
  const probes = new Set(traces.flatMap(trace => trace.lookups.map(item => item.probe)));
  for (const [path, trace] of traces.entries()) {
    for (const item of trace.lookups) {
      const evidence = [...item.resource.evidence, item.at, ...(item.readAt ? [item.readAt] : [])];
      facts.push({ relation: "lookup", values: [path, item.probe, item.resource.id, item.key, item.value], evidence });
      if (item.resource.aliased) facts.push({ relation: "alias", values: [path, item.probe, item.resource.id], evidence });
    }
    for (const item of trace.properties) facts.push({ relation: "propertyWrite", values: [path, item.resource.id, item.key],
      evidence: [...item.resource.evidence, item.at] });
    for (const [probe, test] of trace.tests) facts.push({
      relation: test.hit ? "hit" : "miss", values: [path, probe], evidence: [test.at],
    });
    for (const [index, store] of trace.stores.entries()) {
      const later = trace.stores.slice(index + 1).filter(write => write.resource.id === store.resource.id);
      if (later.some(write => write.key === store.key)) continue;
      const interfering = later.filter(write => write.value !== store.value && keysMayCoincide(write.key, store.key));
      for (const previous of store.after) {
        const evidence = [...store.resource.evidence, store.at, ...interfering.map(write => write.at)];
        if (!interfering.length)
          facts.push({ relation: "storesAfter", values: [path, previous.probe, store.resource.id, store.key, store.value], evidence });
        if (previous.resource.id === store.resource.id && keysMayCoincide(previous.key, store.key) &&
            (interfering.length || previous.key !== store.key))
          facts.push({ relation: "mayStoreAfter", values: [path, previous.probe, store.resource.id, previous.key, store.value], evidence });
      }
    }
    if (trace.gap) {
      for (const probe of probes) if (!trace.tests.has(probe))
        facts.push({ relation: "miss", values: [path, probe], evidence: [trace.gap.at] });
    } else {
      facts.push({ relation: "complete", values: [path], evidence: [trace.returned?.at ?? trace.thrown ?? at(fn.body)] });
    }
    if (trace.returned) facts.push({ relation: "returns", values: [path, valueId(trace.returned.value)], evidence: [trace.returned.at] });
  }
  const applications = [...new Map(traces.flatMap(trace => trace.applications)
    .map(item => [`${item.source.offset}:${item.outcome}`, item])).values()];
  return { paths: traces.length, facts, assumptions: scope, applications, exceptions: traces.flatMap(trace => trace.thrown ? [trace.thrown] : []),
    ...(scenario ? { callable: events, exits: traces.map((trace, path) => ({ path,
      kind: trace.gap ? "unresolved" as const : trace.thrown ? "throw" as const : trace.returned ? "return" as const : "fallthrough" as const })) } : {}),
    gaps: traces.flatMap(trace =>
    trace.gap ? [{ reason: trace.gap.reason, source: trace.gap.at, ...(trace.gap.related ? { related: trace.gap.related } : {}) }] : []) };
}
