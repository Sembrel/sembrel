import { posix } from "node:path";
import ts from "typescript";
import type { Evidence } from "./intelligence.ts";
import type { ContractCitation } from "./semantic-contracts.ts";
import { absentValue, type Expression, type Procedure, type Reference, type Step, type SummaryFrontend } from "./behavior-summary.ts";

export interface SummarySource { blob: string; text: string }
type Input = { identity(path: string): string | null; source(path: string): SummarySource | undefined };

/** Read only selected snapshot files. Paths come from relative named import declarations. */
export function summarySource(input: Input, options: { callContract?: ContractCitation; constantLoops?: boolean } = {}): SummaryFrontend {
  return { identity: input.identity, lower(ref, depend): Procedure | undefined {
    const read = input.source(ref.path);
    if (!read || read.text.length > 32_000 || !/\.[cm]?[jt]s$/.test(ref.path)) return;
    const file = ts.createSourceFile(ref.path, read.text, ts.ScriptTarget.Latest, true);
    const host: ts.CompilerHost = {
      getSourceFile: path => path === ref.path ? file : undefined, getDefaultLibFileName: () => "",
      writeFile() {}, getCurrentDirectory: () => "", getDirectories: () => [], fileExists: path => path === ref.path,
      readFile: path => path === ref.path ? read.text : undefined, getCanonicalFileName: path => path,
      useCaseSensitiveFileNames: () => true, getNewLine: () => "\n",
    };
    const program = ts.createProgram([ref.path], { noLib: true, noResolve: true, allowJs: true }, host);
    if (program.getSyntacticDiagnostics(file).length) return;
    const checker = program.getTypeChecker();
    const matches = file.statements.filter(ts.isFunctionDeclaration).filter(fn => fn.name?.text === ref.name && fn.body);
    const fn = matches.length === 1 ? matches[0] : undefined;
    if (!fn?.body || fn.asteriskToken || fn.modifiers?.some(m => m.kind === ts.SyntaxKind.AsyncKeyword) || fn.parameters.length > 8 ||
        fn.parameters.some(param => !ts.isIdentifier(param.name) || param.name.text === "this" || param.initializer || param.dotDotDotToken)) return;
    const at = (node: ts.Node): Evidence => ({ path: ref.path, blob: read.blob, line: file.getLineAndCharacterOfPosition(node.getStart(file)).line + 1 });
    const id = (sym: ts.Symbol | undefined) => sym?.valueDeclaration?.getStart(file).toString();
    const parameters = fn.parameters.map(param => id(checker.getSymbolAtLocation(param.name)));
    if (parameters.some(param => param === undefined) || new Set(parameters).size !== parameters.length) return;
    const unknown = (node: ts.Node, reason: string): Expression => ({ unknown: reason, source: at(node) });
    const stable = new Set<ts.Symbol>();
    const privateMethods = new Set<ts.Symbol>();
    for (const statement of file.statements) if (ts.isFunctionDeclaration(statement) && statement.body && statement.name) {
      const binding = checker.getSymbolAtLocation(statement.name);
      if (binding) {
        stable.add(binding);
        if (!statement.modifiers?.some(mod => mod.kind === ts.SyntaxKind.ExportKeyword)) privateMethods.add(binding);
      }
    }
    const pending: ts.Node[] = [file];
    const imports = new Map<string, ts.SourceFile | undefined>();
    let remaining = 5000;
    while (pending.length) {
      if (--remaining < 0) return;
      const node = pending.pop()!;
      if (ts.isWithStatement(node) || ts.isIdentifier(node) && node.text === "eval" && !checker.getSymbolAtLocation(node)) return;
      if (ts.isIdentifier(node) || ts.isShorthandPropertyAssignment(node) || ts.isExportSpecifier(node)) {
        const bound = ts.isShorthandPropertyAssignment(node) ? checker.getShorthandAssignmentValueSymbol(node) :
          ts.isExportSpecifier(node) ? checker.getExportSpecifierLocalTargetSymbol(node) : checker.getSymbolAtLocation(node);
        const binding = bound;
        if (binding && stable.has(binding)) {
          const parent = node.parent;
          if (ts.isFunctionDeclaration(parent) && parent.name === node) { /* declaration */ }
          else if (ts.isCallExpression(parent) && parent.expression === node) { /* direct call */ }
          else if (!(ts.isPropertyAccessExpression(parent) && parent.expression === node && parent.name.text === "call" &&
              ts.isCallExpression(parent.parent) && parent.parent.expression === parent)) {
            // Passing or reassigning a declaration defeats the local stability proof and the intrinsic-property check.
            stable.delete(binding);
            privateMethods.delete(binding);
          }
        }
      }
      node.forEachChild(child => { pending.push(child); });
    }
    function target(node: ts.Identifier, intrinsic = false): Reference | undefined {
      const binding = checker.getSymbolAtLocation(node);
      if (binding && stable.has(binding) && (!intrinsic || privateMethods.has(binding))) return { ...ref, name: node.text };
      const declared = binding?.declarations?.[0];
      if (intrinsic || !declared || !ts.isImportSpecifier(declared) || declared.isTypeOnly) return;
      const imported = declared.parent.parent.parent;
      if (!ts.isImportDeclaration(imported) || imported.importClause?.isTypeOnly || !ts.isStringLiteral(imported.moduleSpecifier)) return;
      const spec = imported.moduleSpecifier.text;
      if (!/^\.\.?\/[A-Za-z0-9_./-]+\.[cm]?[jt]s$/.test(spec)) return;
      const path = posix.normalize(posix.join(posix.dirname(ref.path), spec));
      if (path.startsWith("../") || path.startsWith("/")) return;
      if (!imports.has(path)) {
        if (imports.size >= 8) return;
        depend(path);
        const selected = input.source(path);
        imports.set(path, selected && selected.text.length <= 32_000 ? ts.createSourceFile(path, selected.text, ts.ScriptTarget.Latest, true) : undefined);
      }
      const importedFile = imports.get(path);
      const name = (declared.propertyName ?? declared.name).text;
      if (!importedFile?.statements.some(stmt => ts.isFunctionDeclaration(stmt) && stmt.name?.text === name &&
          stmt.modifiers?.some(m => m.kind === ts.SyntaxKind.ExportKeyword))) return;
      return { path, name };
    }
    const local = (node: ts.Identifier) => {
      const binding = checker.getSymbolAtLocation(node), decl = binding?.valueDeclaration;
      if (!decl || !(ts.isParameter(decl) || ts.isVariableDeclaration(decl))) return;
      let owner: ts.Node = decl;
      while (owner.parent && !ts.isFunctionLike(owner)) owner = owner.parent;
      return owner === fn ? id(binding) : undefined;
    };
    function expr(node: ts.Expression, depth = 0): Expression {
      if (depth > 14 || --remaining < 0) return unknown(node, "Source lowering budget reached.");
      const child = (item: ts.Expression) => expr(item, depth + 1);
      if (ts.isParenthesizedExpression(node)) return child(node.expression);
      if (ts.isStringLiteral(node)) return { value: { literal: node.text } };
      if (ts.isNumericLiteral(node)) return { value: { literal: Number(node.text) } };
      if (node.kind === ts.SyntaxKind.TrueKeyword || node.kind === ts.SyntaxKind.FalseKeyword) return { value: { literal: node.kind === ts.SyntaxKind.TrueKeyword } };
      if (node.kind === ts.SyntaxKind.NullKeyword) return { value: { literal: null } };
      if (ts.isIdentifier(node)) {
        const binding = local(node);
        return binding === undefined ? unknown(node, "Unresolved lexical value or external effect.") : { local: binding };
      }
      if (ts.isCallExpression(node) && !node.questionDotToken && !node.arguments.some(ts.isSpreadElement)) {
        if (ts.isIdentifier(node.expression)) return { target: target(node.expression) ?? child(node.expression), args: node.arguments.map(child), source: at(node) };
        if (options.callContract && ts.isPropertyAccessExpression(node.expression) && !node.expression.questionDotToken && node.expression.name.text === "call" &&
            ts.isIdentifier(node.expression.expression)) {
          const callee = target(node.expression.expression, true);
          // Evaluate the receiver first. The callee subset treats every use of `this` as unresolved.
          if (callee) return { target: callee, ...(node.arguments[0] ? { receiver: child(node.arguments[0]) } : {}),
            args: node.arguments.slice(1).map(child), source: at(node), contract: options.callContract };
        }
      }
      return unknown(node, "Unsupported expression, dispatch, or effects.");
    }
    const noValue: Expression = { value: absentValue };
    function steps(node: ts.Statement, depth = 0): Step[] {
      const source = at(node);
      const stop = (reason: string): Step[] => [{ complete: "evaluate", expression: unknown(node, reason), source }];
      if (depth > 14 || --remaining < 0) return stop("Source statement budget reached.");
      if (ts.isBlock(node)) return node.statements.flatMap(item => steps(item, depth + 1));
      if (options.constantLoops && ts.isWhileStatement(node) && node.expression.kind === ts.SyntaxKind.FalseKeyword) return [];
      if (ts.isReturnStatement(node) || ts.isThrowStatement(node)) return [{ complete: ts.isReturnStatement(node) ? "return" : "throw",
        expression: node.expression ? expr(node.expression) : noValue, source }];
      if (ts.isIfStatement(node)) return [{ guard: expr(node.expression), yes: steps(node.thenStatement, depth + 1),
        no: node.elseStatement ? steps(node.elseStatement, depth + 1) : [], source }];
      if (ts.isVariableStatement(node) && node.declarationList.flags & (ts.NodeFlags.Let | ts.NodeFlags.Const)) {
        const translated: Step[] = [];
        for (const item of node.declarationList.declarations) {
          const binding = ts.isIdentifier(item.name) && local(item.name);
          if (!binding) return [...translated, ...stop("Unmodeled local binding pattern.")];
          translated.push({ bind: binding, expression: item.initializer ? expr(item.initializer) : noValue, source });
        }
        return translated;
      }
      if (ts.isExpressionStatement(node)) {
        const value = node.expression;
        if (ts.isBinaryExpression(value) && value.operatorToken.kind === ts.SyntaxKind.EqualsToken) {
          if (ts.isIdentifier(value.left)) {
            const binding = local(value.left), decl = checker.getSymbolAtLocation(value.left)?.valueDeclaration;
            if (binding && decl && (ts.isParameter(decl) || ts.isVariableDeclaration(decl) && !!(decl.parent.flags & ts.NodeFlags.Let)))
              return [{ bind: binding, expression: expr(value.right), source, reassign: true }];
          }
          if (ts.isPropertyAccessExpression(value.left) && !value.left.questionDotToken) return [{ write: value.left.name.text,
            receiver: expr(value.left.expression), expression: expr(value.right), source }];
        }
        return [{ complete: "evaluate", expression: expr(value), source }];
      }
      return stop("Unsupported statement, iteration, or exceptional control flow.");
    }
    // `lower` may be invoked for an imported declaration, including one whose body rebinding was detected.
    if (!fn.name || !stable.has(checker.getSymbolAtLocation(fn.name)!)) return;
    return { parameters: parameters as string[], steps: steps(fn.body), source: at(fn) };
  } };
}
