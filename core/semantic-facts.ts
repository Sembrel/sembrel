import { createHash } from "node:crypto";
import ts from "typescript";
import type { Fact, Location } from "./conceptual-facts.ts";
import type { Evidence } from "./intelligence.ts";

type Resource = { id: string; shape: "map" | "dictionary" | "object" | "parameter"; evidence: Location[]; aliased?: true; persistent?: true };
type Value =
  | { kind: "resource"; resource: Resource }
  | { kind: "value"; id: string; string?: true }
  | { kind: "lookup"; id: string; probe: number };
type Lookup = { probe: number; resource: Resource; key: string; value: string; at: Location };
type Store = { resource: Resource; key: string; value: string; at: Location; after: Lookup[] };
type Trace = {
  bindings: Map<ts.Symbol, Value>; lookups: Lookup[]; stores: Store[]; properties: { resource: Resource; key: string; at: Location }[];
  tests: Map<number, { hit: boolean; at: Location }>; returned?: { value: string; at: Location }; gap?: { reason: string; at: Location };
};
export interface SemanticFacts {
  facts: Fact[];
  gaps: { reason: string; source: Location }[];
  assumptions: string[];
  paths: number;
}

const assumptions = [
  "A synchronous entry is analyzed after module initialization. Standard Map and Object built-ins retain their usual semantics.",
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
  constructor(at: Location, reason: string) {
    super(reason);
    this.at = at;
  }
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
export function semanticFacts(source: Evidence, symbol: string, text: string): SemanticFacts {
  const unavailable = (reason: string) => ({ facts: [], gaps: [{ source, reason }], assumptions, paths: 0 });
  if (text.length > 96_000) return unavailable("The selected file exceeds the semantic analysis budget.");
  const { file, checker, recovered } = parse(source.path, text);
  const declarations = file.statements.filter(ts.isFunctionDeclaration).filter(node => node.name?.text === symbol && node.body);
  const fn = declarations.length === 1 ? declarations[0] : undefined;
  if (recovered || !fn?.body || fn.asteriskToken || fn.modifiers?.some(modifier => modifier.kind === ts.SyntaxKind.AsyncKeyword) ||
      fn.parameters.length > 8 || fn.parameters.some(param => !ts.isIdentifier(param.name) || param.initializer || param.dotDotDotToken))
    return unavailable("No supported synchronous function declaration with simple parameters was found.");
  let steps = 320, forks = 15;
  const at = (node: ts.Node): Location => ({ ...source,
    line: file.getLineAndCharacterOfPosition(node.getStart(file)).line + 1,
    offset: node.getStart(file), endLine: file.getLineAndCharacterOfPosition(node.getEnd()).line + 1,
  });
  const unresolved = (node: ts.Node, reason: string): never => { throw new Unresolved(at(node), reason); };
  const builtin = (node: ts.Node, name: string) => {
    if (!ts.isIdentifier(node) || node.text !== name) return false;
    const binding = checker.getSymbolAtLocation(node);
    // TypeScript provides a synthetic global undefined even in an isolated noLib program.
    return !binding || name === "undefined" && !binding.declarations?.length;
  };
  const resource = (node: ts.Node, shape: Resource["shape"]): Value => ({
    kind: "resource", resource: { id: `${shape}:${node.getStart(file)}`, shape, evidence: [at(node)] },
  });
  const unwrap = (node: ts.Expression) => {
    while (ts.isParenthesizedExpression(node) || ts.isAsExpression(node) || ts.isNonNullExpression(node) ||
      ts.isTypeAssertionExpression(node) || ts.isSatisfiesExpression(node)) node = node.expression;
    return node;
  };
  const allocation = (node: ts.Expression) => {
    if (ts.isNewExpression(node) && builtin(node.expression, "Map") && !node.arguments?.length) return resource(node, "map");
    if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression) && builtin(node.expression.expression, "Object") &&
        node.expression.name.text === "create" && node.arguments.length === 1 &&
        node.arguments[0].kind === ts.SyntaxKind.NullKeyword) return resource(node, "dictionary");
    if (ts.isObjectLiteralExpression(node) && node.properties.length === 0) return resource(node, "object");
  };
  const alias = (value: Value, node: ts.Node): Value => value.kind !== "resource" ? value : { kind: "resource",
    resource: { ...value.resource, aliased: true, evidence: [...value.resource.evidence, at(node)] },
  };
  const root: Trace = { bindings: new Map(), lookups: [], stores: [], properties: [], tests: new Map() };
  const initialization = new Set<ts.Node>();
  for (const statement of file.statements) {
    if (!ts.isVariableStatement(statement) || !(statement.declarationList.flags & ts.NodeFlags.Const) ||
        statement.modifiers?.some(modifier => modifier.kind === ts.SyntaxKind.ExportKeyword)) continue;
    for (const declaration of statement.declarationList.declarations) {
      if (!ts.isIdentifier(declaration.name) || !declaration.initializer) continue;
      const binding = checker.getSymbolAtLocation(declaration.name);
      const init = unwrap(declaration.initializer);
      const prior = ts.isIdentifier(init) ? root.bindings.get(checker.getSymbolAtLocation(init)!) : undefined;
      const allocated = allocation(init);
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
  // A reference outside the selected body could let the object escape or let other code override a method.
  const escaped = new Set<string>();
  const outside: ts.Node[] = [file];
  while (outside.length && root.bindings.size) {
    const node = outside.pop()!;
    if (node === fn) continue;
    const binding = ts.isExportSpecifier(node) ? checker.getExportSpecifierLocalTargetSymbol(node) :
      ts.isShorthandPropertyAssignment(node) ? checker.getShorthandAssignmentValueSymbol(node) :
      ts.isIdentifier(node) && !initialization.has(node) ? checker.getSymbolAtLocation(node) : undefined;
    const value = binding && root.bindings.get(binding);
    if (value?.kind === "resource") escaped.add(value.resource.id);
    node.forEachChild(child => { outside.push(child); });
  }
  for (const [binding, value] of root.bindings) if (value.kind === "resource" && escaped.has(value.resource.id))
    root.bindings.delete(binding);
  const facts: Fact[] = [];
  for (const parameter of fn.parameters) {
    const binding = checker.getSymbolAtLocation(parameter.name);
    if (!binding) return unavailable("A parameter binding could not be resolved.");
    const value: Value = parameter.type?.kind === ts.SyntaxKind.StringKeyword
      ? { kind: "value", id: `input:${parameter.getStart(file)}`, string: true } : resource(parameter, "parameter");
    root.bindings.set(binding, value);
    if (value.kind === "resource") facts.push({ relation: "parameter", values: [value.resource.id], evidence: [at(parameter)] });
  }

  const lookup = (trace: Trace, node: ts.Node, receiver: Resource, key: string): Value => {
    if (!receiver.persistent) return unresolved(node, "The lookup receiver has no established persistent allocation.");
    if ([...trace.stores, ...trace.lookups].some(prior => prior.resource.id === receiver.id && keysMayCoincide(prior.key, key)))
      return unresolved(node, "A prior access to the same location may constrain the lookup result.");
    const probe = node.getStart(file), value = `read:${probe}`;
    trace.lookups.push({ resource: receiver, key, value, probe, at: at(node) });
    return { kind: "lookup", id: value, probe };
  };
  const key = (node: ts.Expression, trace: Trace, shape: Resource["shape"]) => {
    const value = expression(node, trace);
    if (shape !== "map" && !(value.kind === "value" && value.string)) return unresolved(node, "Property-key coercion is outside the model.");
    return valueId(value);
  };
  function expression(raw: ts.Expression, trace: Trace, depth = 0): Value {
    const node = unwrap(raw);
    if (--steps < 0 || depth > 12) return unresolved(node, "Semantic expression budget reached.");
    if (ts.isStringLiteralLike(node)) return { kind: "value", id: constantKey(node.text), string: true };
    if (node.kind === ts.SyntaxKind.TrueKeyword || node.kind === ts.SyntaxKind.FalseKeyword || node.kind === ts.SyntaxKind.NullKeyword)
      return { kind: "value", id: `literal:${node.kind}` };
    if (ts.isNumericLiteral(node)) return { kind: "value", id: `number:${Number(node.text)}` };
    if (ts.isIdentifier(node)) {
      if (builtin(node, "undefined")) return undefinedValue;
      return trace.bindings.get(checker.getSymbolAtLocation(node)!) ?? unresolved(node, "The value or lexical binding is unresolved.");
    }
    const allocated = allocation(node);
    if (allocated) return allocated;
    if (ts.isElementAccessExpression(node) && !node.questionDotToken) {
      const receiver = expression(node.expression, trace, depth + 1);
      if (receiver.kind === "resource" && receiver.resource.shape === "dictionary")
        return lookup(trace, node, receiver.resource, key(node.argumentExpression, trace, "dictionary"));
    }
    if (ts.isPropertyAccessExpression(node) && !node.questionDotToken && node.name.text === "length") {
      const base = expression(node.expression, trace, depth + 1);
      if (base.kind === "value" && base.string) return { kind: "value", id: `length:${base.id}` };
    }
    if (ts.isCallExpression(node) && !node.questionDotToken && ts.isPropertyAccessExpression(node.expression) &&
        !node.expression.questionDotToken && ["get", "set"].includes(node.expression.name.text)) {
      const receiver = expression(node.expression.expression, trace, depth + 1);
      if (receiver.kind === "resource" && receiver.resource.shape === "map") {
        if (node.expression.name.text === "get" && node.arguments.length === 1)
          return lookup(trace, node, receiver.resource, key(node.arguments[0], trace, "map"));
        if (node.expression.name.text === "set" && node.arguments.length === 2) {
          const index = key(node.arguments[0], trace, "map"), value = expression(node.arguments[1], trace, depth + 1);
          trace.stores.push({ resource: receiver.resource, key: index, value: valueId(value), at: at(node), after: [...trace.lookups] });
          return receiver;
        }
      }
    }
    if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.EqualsToken) {
      const target = unwrap(node.left);
      if (ts.isIdentifier(target)) {
        const binding = checker.getSymbolAtLocation(target);
        const declaration = binding?.valueDeclaration;
        if (binding && declaration && trace.bindings.has(binding) &&
            (ts.isParameter(declaration) || ts.isVariableDeclaration(declaration) && !!(declaration.parent.flags & ts.NodeFlags.Let))) {
          const value = expression(node.right, trace, depth + 1);
          trace.bindings.set(binding, alias(value, node));
          return value;
        }
      }
      if (ts.isElementAccessExpression(target) || ts.isPropertyAccessExpression(target)) {
        const receiver = expression(target.expression, trace, depth + 1);
        if (receiver.kind === "resource" && receiver.resource.shape !== "map" && !target.questionDotToken) {
          const index = ts.isPropertyAccessExpression(target) ? constantKey(target.name.text) : key(target.argumentExpression, trace, "dictionary");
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

  function run(node: ts.Statement, trace: Trace, depth = 0): Trace[] {
    if (trace.returned || trace.gap) return [trace];
    try {
      if (--steps < 0 || depth > 16) return unresolved(node, "Semantic statement budget reached.");
      if (ts.isBlock(node)) return node.statements.reduce((paths, step) => paths.flatMap(item => run(step, item, depth + 1)), [trace]);
      if (ts.isVariableStatement(node) && (node.declarationList.flags & (ts.NodeFlags.Const | ts.NodeFlags.Let))) {
        for (const declaration of node.declarationList.declarations) {
          if (!ts.isIdentifier(declaration.name)) return unresolved(declaration, "Destructuring is outside the semantic model.");
          const binding = checker.getSymbolAtLocation(declaration.name);
          if (!binding) return unresolved(declaration, "The declaration binding is unresolved.");
          const value = declaration.initializer ? expression(declaration.initializer, trace) : undefinedValue;
          trace.bindings.set(binding, declaration.initializer && ts.isIdentifier(unwrap(declaration.initializer)) ? alias(value, declaration) : value);
        }
        return [trace];
      }
      if (ts.isExpressionStatement(node)) { expression(node.expression, trace); return [trace]; }
      if (ts.isReturnStatement(node)) return [{ ...trace, returned: { value: valueId(node.expression ? expression(node.expression, trace) : undefinedValue), at: at(node) } }];
      if (ts.isIfStatement(node)) {
        const test = unwrap(node.expression);
        if (ts.isBinaryExpression(test) && (test.operatorToken.kind === ts.SyntaxKind.ExclamationEqualsEqualsToken ||
            test.operatorToken.kind === ts.SyntaxKind.EqualsEqualsEqualsToken)) {
          const left = expression(test.left, trace), right = expression(test.right, trace);
          const probe = valueId(left) === "undefined" ? right : valueId(right) === "undefined" ? left : undefined;
          if (probe?.kind === "lookup") {
            const present = test.operatorToken.kind === ts.SyntaxKind.ExclamationEqualsEqualsToken;
            const assumed = trace.tests.get(probe.probe);
            if (!assumed && forks-- <= 0) return unresolved(node, "Semantic path budget reached.");
            return (assumed ? [assumed.hit] : [true, false]).flatMap(hit => {
              const branch: Trace = { bindings: new Map(trace.bindings), lookups: [...trace.lookups], stores: [...trace.stores],
                properties: [...trace.properties], tests: new Map(trace.tests).set(probe.probe, { hit, at: at(test) }) };
              const selected = hit === present ? node.thenStatement : node.elseStatement;
              return selected ? run(selected, branch, depth + 1) : [branch];
            });
          }
        }
      }
      return unresolved(node, "The control flow is outside the semantic model.");
    } catch (error) {
      if (!(error instanceof Unresolved)) throw error;
      return [{ ...trace, gap: { reason: error.message, at: error.at } }];
    }
  }

  const traces = run(fn.body, root);
  const probes = new Set(traces.flatMap(trace => trace.lookups.map(item => item.probe)));
  for (const [path, trace] of traces.entries()) {
    for (const item of trace.lookups) {
      const evidence = [...item.resource.evidence, item.at];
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
      facts.push({ relation: "complete", values: [path], evidence: [trace.returned?.at ?? at(fn.body)] });
    }
    if (trace.returned) facts.push({ relation: "returns", values: [path, trace.returned.value], evidence: [trace.returned.at] });
  }
  return { paths: traces.length, facts, assumptions, gaps: traces.flatMap(trace =>
    trace.gap ? [{ reason: trace.gap.reason, source: trace.gap.at }] : []) };
}
