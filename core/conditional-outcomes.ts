import ts from "typescript";
import type { Fact, FactType } from "./code-analysis.ts";
import { redactSource } from "./source-redaction.ts";

interface Condition { line: number; expression: string; truthy: boolean }
interface Call { line: number; expression: string; effects: Pick<Fact, "type" | "basis" | "detail" | "target">[] }
interface Exit {
  line: number;
  kind: "return" | "throw" | "fallthrough" | "unknown";
  expression?: string;
  reason?: string;
}
interface Path { conditions: Condition[]; calls: Call[]; callListingLimited?: true }
export interface ConditionalOutcome extends Path { exit: Exit }

const maxForks = 7, maxStatements = 64, maxDepth = 8, maxCalls = 6;
const effects = new Set<FactType>(["db-read", "db-write", "transaction", "fs-read", "fs-write", "network", "process", "event-emit"]);

/**
 * Walk only the function's statement structure. Conditions are observations at a site, so identical
 * expressions can have different values on different visits. Expressions and callees are opaque.
 */
export function conditionalOutcomes(
  file: ts.SourceFile, body: ts.Block, line: (node: ts.Node) => number,
  unwrap: (expression: ts.Expression) => ts.Expression, factsAt: WeakMap<ts.Node, Fact[]> | undefined,
): ConditionalOutcome[] {
  const outcomes: ConditionalOutcome[] = [];
  let forks = 0, visits = 0;
  const snippet = (node: ts.Node) => {
    const start = node.getStart(file);
    if (node.end - start > 1_024) return "[expression exceeds excerpt limit]";
    const text = redactSource(file.text.slice(start, node.end)).trim();
    return text.length <= 96 ? text : text.slice(0, 95) + "…";
  };
  const call = (path: Path, expression: ts.Expression) => {
    const node = unwrap(expression);
    if (!ts.isCallExpression(node) || ts.isOptionalChain(node)) return;
    if (path.calls.length === maxCalls) { path.callListingLimited = true; return; }
    path.calls.push({ line: line(node), expression: snippet(node), effects: (factsAt?.get(node) ?? [])
      .filter(fact => effects.has(fact.type) && fact.basis !== "heuristic")
      .map(({ type, basis, detail, target }) => ({ type, basis, detail, target })) });
  };
  const stop = (path: Path, node: ts.Node, reason: string): Path[] => {
    outcomes.push({ ...path, exit: { line: line(node), kind: "unknown", reason } });
    return [];
  };
  const sequence = (statements: ts.NodeArray<ts.Statement>, paths: Path[], depth: number) => {
    for (const statement of statements) {
      if (!paths.length) break;
      paths = paths.flatMap(path => walk(statement, path, depth));
    }
    return paths;
  };
  const walk = (statement: ts.Statement, path: Path, depth: number): Path[] => {
    if (++visits > maxStatements || depth > maxDepth) return stop(path, statement, "Statement or nesting budget reached.");
    if (ts.isBlock(statement)) return sequence(statement.statements, [path], depth + 1);
    if (ts.isIfStatement(statement)) {
      let predicate = statement.expression;
      while (ts.isParenthesizedExpression(predicate)) predicate = predicate.expression;
      const constant = predicate.kind === ts.SyntaxKind.TrueKeyword ? true : predicate.kind === ts.SyntaxKind.FalseKeyword ? false : undefined;
      if (constant === undefined && forks++ >= maxForks) return stop(path, statement, "Branch budget reached.");
      const condition = { line: line(statement.expression), expression: snippet(statement.expression) };
      return (constant === undefined ? [true, false] : [constant]).flatMap(truthy => {
        const branch = { ...path, calls: [...path.calls], conditions: [...path.conditions, { ...condition, truthy }] };
        const next = truthy ? statement.thenStatement : statement.elseStatement;
        return next ? walk(next, branch, depth + 1) : [branch];
      });
    }
    if (ts.isReturnStatement(statement) || ts.isThrowStatement(statement)) {
      if (statement.expression) call(path, statement.expression);
      outcomes.push({ ...path, exit: { line: line(statement), kind: ts.isReturnStatement(statement) ? "return" : "throw",
        ...(statement.expression ? { expression: snippet(statement.expression) } : {}) } });
      return [];
    }
    if (ts.isExpressionStatement(statement)) call(path, statement.expression);
    else if (ts.isVariableStatement(statement) && !(statement.declarationList.flags & ts.NodeFlags.Using)) {
      const declarations = statement.declarationList.declarations;
      for (const declaration of declarations.slice(0, maxCalls)) if (declaration.initializer) call(path, declaration.initializer);
      if (declarations.length > maxCalls) path.callListingLimited = true;
    } else if (!ts.isEmptyStatement(statement) && !ts.isFunctionDeclaration(statement) && !ts.isDebuggerStatement(statement) &&
      !ts.isInterfaceDeclaration(statement) && !ts.isTypeAliasDeclaration(statement)) {
      return stop(path, statement, "This statement's control flow is outside the model.");
    }
    return [path];
  };
  for (const path of sequence(body.statements, [{ conditions: [], calls: [] }], 0)) {
    const line = file.getLineAndCharacterOfPosition(body.end - 1).line + 1;
    outcomes.push({ ...path, exit: { line, kind: "fallthrough" } });
  }
  return outcomes;
}
