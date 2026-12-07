import ts from "typescript";
import { redactSource } from "./source-redaction.ts";

export type EffectKind = "fs-read" | "fs-write" | "state-read" | "state-write" | "resource-acquire" | "resource-release";
export interface EffectSite { kind: EffectKind; target?: string; line: number }
export type EffectExpression =
  | { kind: "value"; truthy?: boolean }
  | { kind: "parameter"; index: number }
  | { kind: "not"; value: EffectExpression }
  | { kind: "and" | "or"; line: number; text: string; left: EffectExpression; right: EffectExpression }
  | { kind: "effect"; site: EffectSite; inputs: EffectExpression[] }
  | { kind: "call"; name: string; line: number; inputs: EffectExpression[] }
  | { kind: "opaque"; line: number; reason: string };
export type EffectInstruction =
  | { kind: "evaluate"; expression: EffectExpression }
  | { kind: "if"; line: number; text: string; test: EffectExpression; yes: EffectInstruction[]; no: EffectInstruction[] }
  | { kind: "try"; line: number; body: EffectInstruction[]; handler?: EffectInstruction[]; cleanup?: EffectInstruction[] }
  | { kind: "return" | "throw"; line: number; value: EffectExpression }
  | { kind: "stop"; line: number; reason: string };
export interface EffectProgram {
  parameters: (string | null)[];
  instructions: EffectInstruction[];
  end: number;
  stableTarget?: true;
  /** Only the supported positional parameter shape can reuse actual arguments. */
  positional?: true;
}

const getModifiers = (node: ts.Node) => ts.canHaveModifiers(node) ? ts.getModifiers(node) : undefined;
const asyncFunction = (node: ts.Node) => getModifiers(node)?.some(modifier => modifier.kind === ts.SyntaxKind.AsyncKeyword);
const writeOperator = (operator: ts.SyntaxKind) => operator >= ts.SyntaxKind.FirstAssignment && operator <= ts.SyntaxKind.LastAssignment;
const wrap = (node: ts.Expression): ts.Expression => {
  while (ts.isParenthesizedExpression(node) || ts.isAsExpression(node) || ts.isTypeAssertionExpression(node) ||
    ts.isNonNullExpression(node) || ts.isSatisfiesExpression(node)) node = node.expression;
  return node;
};

function namesOf(node: ts.BindingName, names: Set<string>) {
  if (ts.isIdentifier(node)) names.add(node.text);
  else for (const element of node.elements) if (ts.isBindingElement(element)) namesOf(element.name, names);
}

/** A conservative scan invalidates name-based facts even when a write or shadow is in a different branch. */
function bindingRisks(root: ts.Node, limit: number) {
  const names = new Set<string>(), writes = new Set<string>();
  let visited = 0, opaqueWrites = false, dynamic = false;
  const write = (expression: ts.Expression) => {
    const target = wrap(expression);
    if (ts.isIdentifier(target)) writes.add(target.text);
    else if (!ts.isPropertyAccessExpression(target) && !ts.isElementAccessExpression(target)) opaqueWrites = true;
  };
  const visit = (node: ts.Node, depth: number) => {
    if (++visited > limit || depth > 140) { dynamic = true; return; }
    if (ts.isTypeNode(node)) return;
    if (ts.isIdentifier(node) && (node.text === "eval" || node.text === "arguments") || ts.isWithStatement(node)) dynamic = true;
    if (ts.isVariableDeclaration(node) || ts.isParameter(node)) namesOf(node.name, names);
    if ((ts.isFunctionDeclaration(node) || ts.isFunctionExpression(node) || ts.isClassDeclaration(node) || ts.isClassExpression(node) ||
      ts.isEnumDeclaration(node) || ts.isModuleDeclaration(node)) && node.name) names.add(node.name.text);
    if (ts.isBinaryExpression(node) && writeOperator(node.operatorToken.kind)) write(node.left);
    if ((ts.isPrefixUnaryExpression(node) || ts.isPostfixUnaryExpression(node)) &&
      (node.operator === ts.SyntaxKind.PlusPlusToken || node.operator === ts.SyntaxKind.MinusMinusToken)) write(node.operand);
    if ((ts.isForInStatement(node) || ts.isForOfStatement(node)) && !ts.isVariableDeclarationList(node.initializer)) write(node.initializer);
    if (!dynamic) ts.forEachChild(node, child => visit(child, depth + 1));
  };
  visit(root, 0);
  return { names, writes, opaqueWrites, dynamic };
}

export function effectModule(file: ts.SourceFile) {
  const callables = new Map<string, ts.FunctionLikeDeclaration>(), imports = new Set<string>(), slots = new Set<string>();
  const fs = new Map<string, string>(), declared = new Set<string>();
  // Reading mutable bindings across classic scripts would require a global environment model.
  if (!ts.isExternalModule(file) || /\.(?:cjs|cts)$/i.test(file.fileName)) return undefined;
  const risks = bindingRisks(file, 18_000);
  if (risks.dynamic) return undefined;
  for (const statement of file.statements) {
    if (ts.isImportDeclaration(statement) && ts.isStringLiteral(statement.moduleSpecifier)) {
      const clause = statement.importClause;
      if (!clause || clause.isTypeOnly) continue;
      if (clause.name) { imports.add(clause.name.text); declared.add(clause.name.text); }
      if (clause.namedBindings && ts.isNamespaceImport(clause.namedBindings)) {
        const name = clause.namedBindings.name.text;
        declared.add(name);
        // Namespace adapters use standard Node bindings only.
        if (statement.moduleSpecifier.text === "node:fs") fs.set(name, "*");
      } else for (const item of clause.namedBindings?.elements ?? []) {
        if (item.isTypeOnly) continue;
        declared.add(item.name.text); imports.add(item.name.text);
        if (statement.moduleSpecifier.text === "node:fs") fs.set(item.name.text, (item.propertyName ?? item.name).text);
      }
    }
    if (ts.isFunctionDeclaration(statement) && statement.name && statement.body) {
      const name = statement.name.text;
      declared.add(name);
      if (!risks.opaqueWrites && !risks.writes.has(name) && !asyncFunction(statement) && !statement.asteriskToken) callables.set(name, statement);
    }
    if (ts.isClassDeclaration(statement) && statement.name) declared.add(statement.name.text);
    if (ts.isEnumDeclaration(statement) || ts.isModuleDeclaration(statement) || ts.isImportEqualsDeclaration(statement)) declared.add(statement.name.text);
    if (ts.isVariableStatement(statement)) for (const item of statement.declarationList.declarations) {
      namesOf(item.name, declared);
      if (!ts.isIdentifier(item.name)) continue;
      const name = item.name.text;
      if (statement.declarationList.flags & ts.NodeFlags.Const) {
        const value = item.initializer && wrap(item.initializer);
        if (value && (ts.isArrowFunction(value) || ts.isFunctionExpression(value)) && !asyncFunction(value) &&
          !(ts.isFunctionExpression(value) && value.asteriskToken)) callables.set(name, value);
      } else if (!(statement.declarationList.flags & ts.NodeFlags.Using)) slots.add(name);
    }
  }
  return { callables, imports, slots, fs, declared };
}

const fsReads = new Set(["readFileSync", "statSync", "lstatSync", "readdirSync", "existsSync", "readlinkSync"]);
const fsWrites = new Set(["writeFileSync", "appendFileSync", "mkdirSync", "unlinkSync", "rmSync", "rmdirSync", "renameSync", "truncateSync", "chmodSync"]);
const errorConstructors = new Set(["Error", "TypeError", "RangeError"]);

export function buildEffectProgram(file: ts.SourceFile, fn: ts.FunctionLikeDeclaration, name: string,
  module: NonNullable<ReturnType<typeof effectModule>>, line: (node: ts.Node) => number): EffectProgram | undefined {
  const body = fn.body;
  if (!body || asyncFunction(fn) || ("asteriskToken" in fn && fn.asteriskToken) || fn.parameters.length > 8) return undefined;
  const risks = bindingRisks(body, 720);
  if (risks.dynamic) return undefined;
  const positional = fn.parameters.every(param => ts.isIdentifier(param.name) && param.name.text !== "this" && !param.initializer && !param.dotDotDotToken);
  // Unmodeled binding/default expressions are outside the body and cannot be considered effect-free at a call boundary.
  const parameters = fn.parameters.map(param => ts.isIdentifier(param.name) ? param.name.text : null);
  const local = (value: string) => parameters.includes(value) || risks.names.has(value) ||
    (ts.isFunctionExpression(fn) && fn.name?.text === value);
  let remaining = 96;
  const opaque = (node: ts.Node, reason: string): EffectExpression => ({ kind: "opaque", line: line(node), reason });
  const text = (node: ts.Node) => {
    const start = node.getStart(file);
    return node.end - start > 1_024 ? "[condition exceeds excerpt limit]" : redactSource(file.text.slice(start, node.end)).trim().slice(0, 96);
  };
  const value = (truthy?: boolean): EffectExpression => ({ kind: "value", ...(truthy === undefined ? {} : { truthy }) });
  const expression = (node: ts.Expression, depth: number): EffectExpression => {
    if (--remaining < 0 || depth > 10) return opaque(node, "Expression budget reached.");
    node = wrap(node);
    const next = (item: ts.Expression) => expression(item, depth + 1);
    if (node.kind === ts.SyntaxKind.TrueKeyword) return value(true);
    if (node.kind === ts.SyntaxKind.FalseKeyword || node.kind === ts.SyntaxKind.NullKeyword) return value(false);
    if (ts.isStringLiteralLike(node)) return value(Boolean(node.text));
    if (ts.isNumericLiteral(node)) return value(Boolean(Number(node.text)));
    if (ts.isIdentifier(node)) {
      const name = node.text, index = parameters.indexOf(name);
      if (index >= 0 && !risks.names.has(name)) return positional && !risks.opaqueWrites && !risks.writes.has(name) ? { kind: "parameter", index } : value();
      if (module.slots.has(name) && !local(name)) return { kind: "effect", site: { kind: "state-read", target: name, line: line(node) }, inputs: [] };
      if (name === "undefined" && !local(name) && !module.declared.has(name)) return value(false);
      return opaque(node, "The value or binding is outside the model.");
    }
    if (ts.isPrefixUnaryExpression(node) && node.operator === ts.SyntaxKind.ExclamationToken) return { kind: "not", value: next(node.operand) };
    if (ts.isBinaryExpression(node) && (node.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken ||
      node.operatorToken.kind === ts.SyntaxKind.BarBarToken)) {
      return { kind: node.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken ? "and" : "or",
        line: line(node.left), text: text(node.left), left: next(node.left), right: next(node.right) };
    }
    if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.EqualsToken) {
      const target = wrap(node.left);
      if (ts.isIdentifier(target) && module.slots.has(target.text) && !local(target.text)) {
        return { kind: "effect", site: { kind: "state-write", target: target.text, line: line(target) }, inputs: [next(node.right)] };
      }
    }
    if (ts.isCallExpression(node) && ts.isOptionalChain(node)) return opaque(node, "Optional invocation is outside the model.");
    if (ts.isCallExpression(node) || ts.isNewExpression(node)) {
      const target = wrap(node.expression), args = node.arguments ?? [];
      if (args.length > 6 || args.some(ts.isSpreadElement)) return opaque(node, "Call arguments exceed the supported shape.");
      if (ts.isNewExpression(node) && ts.isIdentifier(target) && errorConstructors.has(target.text) && !local(target.text) &&
        !module.declared.has(target.text) && args.every(item => ts.isStringLiteral(wrap(item)))) return value(true);
      if (ts.isCallExpression(node)) {
        const operation = ts.isIdentifier(target) && !local(target.text) ? module.fs.get(target.text)
          : ts.isPropertyAccessExpression(target) && ts.isIdentifier(target.expression) && !local(target.expression.text) &&
            module.fs.get(target.expression.text) === "*" ? target.name.text : undefined;
        const kind = operation && (operation === "openSync" ? "resource-acquire" : operation === "closeSync" ? "resource-release" :
          fsWrites.has(operation) ? "fs-write" : fsReads.has(operation) ? "fs-read" : undefined);
        if (kind) {
          const first = args[0] && wrap(args[0]);
          const target = first && ts.isStringLiteralLike(first) && first.text.length <= 96 ? redactSource(first.text) : undefined;
          return { kind: "effect", site: { kind, line: line(node), ...(target ? { target } : {}) }, inputs: args.map(next) };
        }
        if (ts.isIdentifier(target) && !local(target.text) && (module.callables.has(target.text) || module.imports.has(target.text))) {
          return { kind: "call", name: target.text, line: line(node), inputs: args.map(next) };
        }
      }
      return opaque(node, "Call target or dispatch is outside the model.");
    }
    return opaque(node, "Expression effects are outside the model.");
  };
  const stop = (node: ts.Node, reason: string): EffectInstruction[] => [{ kind: "stop", line: line(node), reason }];
  const statements = (items: ts.NodeArray<ts.Statement>, depth: number) => {
    const instructions: EffectInstruction[] = [];
    for (const item of items) {
      const next = statement(item, depth);
      instructions.push(...next);
      if (next.some(item => item.kind === "stop" || item.kind === "return" || item.kind === "throw")) break;
    }
    return instructions;
  };
  const statement = (node: ts.Statement, depth: number): EffectInstruction[] => {
    if (--remaining < 0 || depth > 8) return stop(node, "Statement or nesting budget reached.");
    if (ts.isBlock(node)) return statements(node.statements, depth + 1);
    if (ts.isTryStatement(node)) return [{ kind: "try", line: line(node), body: statement(node.tryBlock, depth + 1),
      ...(node.catchClause ? { handler: node.catchClause.variableDeclaration && !ts.isIdentifier(node.catchClause.variableDeclaration.name)
        ? stop(node.catchClause, "Destructured catch binding is outside the model.") : statement(node.catchClause.block, depth + 1) } : {}),
      ...(node.finallyBlock ? { cleanup: statement(node.finallyBlock, depth + 1) } : {}) }];
    if (ts.isIfStatement(node)) return [{ kind: "if", line: line(node.expression), text: text(node.expression),
      test: expression(node.expression, 0), yes: statement(node.thenStatement, depth + 1),
      no: node.elseStatement ? statement(node.elseStatement, depth + 1) : [] }];
    if (ts.isReturnStatement(node) || ts.isThrowStatement(node)) return [{ kind: ts.isReturnStatement(node) ? "return" : "throw",
      line: line(node), value: node.expression ? expression(node.expression, 0) : value(false) }];
    if (ts.isExpressionStatement(node)) return [{ kind: "evaluate", expression: expression(node.expression, 0) }];
    if (ts.isVariableStatement(node) && !(node.declarationList.flags & ts.NodeFlags.Using) &&
      node.declarationList.declarations.length <= 6 && node.declarationList.declarations.every(item => ts.isIdentifier(item.name))) {
      return node.declarationList.declarations.flatMap(item => item.initializer ?
        [{ kind: "evaluate", expression: expression(item.initializer, 0) }] : []);
    }
    if (ts.isEmptyStatement(node) || ts.isFunctionDeclaration(node) || ts.isInterfaceDeclaration(node) || ts.isTypeAliasDeclaration(node)) return [];
    return stop(node, "Statement control or binding is outside the model.");
  };
  const end = file.getLineAndCharacterOfPosition(body.end - 1).line + 1;
  const instructions: EffectInstruction[] = ts.isBlock(body) ? statements(body.statements, 0) :
    [{ kind: "return", line: line(body), value: expression(body, 0) }];
  return { parameters, instructions, end, ...(positional ? { positional: true } : {}),
    ...(module.callables.get(name) === fn ? { stableTarget: true } : {}) };
}
