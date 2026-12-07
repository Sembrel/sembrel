import ts from "typescript";

/**
 * Sembrel Semantic Representation (SSR): a deterministic, source-linked, normalized view of supported behavior.
 *
 * Level 0 is the original source (by path and line). Level 1 is the operation list below. Level 2 is the behavioral
 * summary produced by `summarize`. Nothing here executes code or consults a model. An operation is only given a
 * semantic primitive when syntax or a validated API contract establishes it; everything else stays observed or opaque.
 */
export type SsrCategory = "observed" | "resolved" | "derived" | "unresolved";
export interface SsrSource { path: string; line: number; endLine: number }
/** `mayAlias`: a local whose value came from an unresolved call, so it could be any existing object. */
export interface Receiver { text: string; identity: string | null; type: string | null; origin: "parameter" | "local" | "module" | "field" | "this" | "unknown"; mayAlias?: boolean; aliasOf?: string }
export interface SsrOp {
  id: string; depth: number; text: string; category: SsrCategory; kind: string; source: SsrSource;
  parent?: string; branch?: "then" | "else" | "body" | "catch" | "finally" | "callback";
  receiver?: Receiver; key?: string; target?: string; condition?: string; contract?: string;
}
export interface SsrFunction { id: string; name: string; qualified: string; path: string; params: string[]; source: SsrSource; ops: SsrOp[]; calls: string[]; async: boolean }
export interface ApiContract { api: string; concept: string; mutatesReceiver: boolean; keyArgument?: number; valueArgument?: number; returns: string }
export interface SsrFile { path: string; functions: SsrFunction[]; bindings: Record<string, { type: string | null; lines: number[]; reassigned: boolean }> }

const compact = (text: string, limit = 90) => { const flat = text.replace(/\s+/g, " ").trim(); return flat.length > limit ? flat.slice(0, limit - 1) + "…" : flat; };
const strip = (node: ts.Expression): ts.Expression =>
  ts.isParenthesizedExpression(node) || ts.isNonNullExpression(node) || ts.isAsExpression(node) || ts.isTypeAssertionExpression(node) || ts.isSatisfiesExpression(node)
    ? strip(node.expression) : node;
const allocationType = (node: ts.Expression | undefined): string | null => {
  if (!node) return null;
  const value = strip(node);
  if (ts.isNewExpression(value) && ts.isIdentifier(value.expression) && ["Map", "Set", "WeakMap", "WeakSet", "Array", "Object"].includes(value.expression.text)) return value.expression.text;
  if (ts.isArrayLiteralExpression(value)) return "Array";
  if (ts.isObjectLiteralExpression(value)) return "Object";
  return null;
};

export function buildSsr(path: string, text: string, contracts: ReadonlyMap<string, ApiContract> = new Map()): SsrFile {
  const file = ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true, /\.tsx$/.test(path) ? ts.ScriptKind.TSX : /\.[cm]?js$/.test(path) ? ts.ScriptKind.JS : ts.ScriptKind.TS);
  const lineOf = (node: ts.Node) => file.getLineAndCharacterOfPosition(node.getStart(file)).line + 1;
  const endOf = (node: ts.Node) => file.getLineAndCharacterOfPosition(node.getEnd()).line + 1;
  const src = (node: ts.Node): SsrSource => ({ path, line: lineOf(node), endLine: endOf(node) });

  // Module and class-field bindings: allocation type survives only if every assignment allocates the same type.
  const bindings: SsrFile["bindings"] = {};
  const record = (key: string, type: string | null, line: number, initial: boolean) => {
    const known = bindings[key];
    if (!known) { bindings[key] = { type, lines: [line], reassigned: !initial }; return; }
    known.lines.push(line); known.reassigned = true;
    if (known.type !== type) known.type = null;
  };
  const classOf = (node: ts.Node) => { for (let at: ts.Node | undefined = node; at; at = at.parent) if (ts.isClassLike(at)) return at.name?.text ?? "<class>"; return null; };
  const functionsByName = new Map<string, number>();
  const visitBindings = (node: ts.Node) => {
    if (ts.isVariableStatement(node) && node.parent === file) for (const d of node.declarationList.declarations)
      if (ts.isIdentifier(d.name)) record(`module:${d.name.text}`, allocationType(d.initializer), lineOf(d), true);
    if (ts.isPropertyDeclaration(node) && (ts.isIdentifier(node.name) || ts.isPrivateIdentifier(node.name)))
      record(`field:${classOf(node)}.${node.name.text}`, allocationType(node.initializer), lineOf(node), true);
    if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.EqualsToken) {
      const left = strip(node.left);
      if (ts.isIdentifier(left) && bindings[`module:${left.text}`]) record(`module:${left.text}`, allocationType(node.right) ?? fieldType(node.right), lineOf(node), false);
      if (ts.isPropertyAccessExpression(left) && left.expression.kind === ts.SyntaxKind.ThisKeyword)
        record(`field:${classOf(node)}.${left.name.text}`, allocationType(node.right) ?? fieldType(node.right), lineOf(node), false);
    }
    if (ts.isFunctionDeclaration(node) && node.name) functionsByName.set(node.name.text, lineOf(node));
    if ((ts.isMethodDeclaration(node) || ts.isPropertyAssignment(node)) && (ts.isIdentifier(node.name) || ts.isPrivateIdentifier(node.name))) functionsByName.set(node.name.text, lineOf(node));
    if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.initializer && (ts.isArrowFunction(node.initializer) || ts.isFunctionExpression(node.initializer)))
      functionsByName.set(node.name.text, lineOf(node));
    ts.forEachChild(node, visitBindings);
  };
  // Field-to-field assignment keeps the source field's type only when it is already known (first pass order).
  const fieldType = (node: ts.Expression) => {
    const value = strip(node);
    if (ts.isPropertyAccessExpression(value) && value.expression.kind === ts.SyntaxKind.ThisKeyword) return bindings[`field:${classOf(value)}.${value.name.text}`]?.type ?? null;
    return null;
  };
  visitBindings(file);

  const functions: SsrFunction[] = [];
  let counter = 0;
  const collect = (node: ts.Node, outer: string[]) => {
    let name: string | undefined;
    if (ts.isFunctionDeclaration(node)) name = node.name?.text ?? "default";
    else if (ts.isMethodDeclaration(node) || ts.isGetAccessor(node) || ts.isSetAccessor(node)) name = ts.isIdentifier(node.name) || ts.isPrivateIdentifier(node.name) ? node.name.text : compact(node.name.getText(file), 30);
    else if (ts.isConstructorDeclaration(node)) name = "constructor";
    else if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.initializer && (ts.isArrowFunction(node.initializer) || ts.isFunctionExpression(node.initializer))) {
      collect(node.initializer, [...outer, node.name.text]); return;
    } else if ((ts.isArrowFunction(node) || ts.isFunctionExpression(node)) && outer.length && ts.isVariableDeclaration(node.parent)) name = outer[outer.length - 1];
    else if (ts.isPropertyAssignment(node) && ts.isIdentifier(node.name) && (ts.isArrowFunction(node.initializer) || ts.isFunctionExpression(node.initializer))) {
      collect(node.initializer, [...outer, node.name.text]); return;
    } else if ((ts.isArrowFunction(node) || ts.isFunctionExpression(node)) && ts.isPropertyAssignment(node.parent)) name = outer[outer.length - 1];
    if (name && ts.isFunctionLike(node) && (node as ts.FunctionLikeDeclaration).body) {
      const fn = node as ts.FunctionLikeDeclaration;
      const owner = classOf(node);
      const qualified = [...(owner && !outer.includes(owner) ? [owner] : []), ...outer.filter(item => item !== name), name].join(".");
      functions.push(lower(fn, name, qualified, owner));
      const nested = ts.isVariableDeclaration(node.parent) || ts.isPropertyAssignment(node.parent) ? outer : [...outer, name];
      ts.forEachChild(fn.body!, child => collect(child, nested));
      return;
    }
    ts.forEachChild(node, child => collect(child, ts.isClassLike(node) && node.name ? [...outer, node.name.text] : outer));
  };

  function lower(fn: ts.FunctionLikeDeclaration, name: string, qualified: string, owner: string | null): SsrFunction {
    const ops: SsrOp[] = [];
    const calls = new Set<string>();
    const params = fn.parameters.map(p => compact(p.name.getText(file), 40));
    const paramTypes = new Map<string, string | null>();
    const annotated = (type?: ts.TypeNode): string | null => {
      if (!type) return null;
      if (ts.isArrayTypeNode(type)) return "Array";
      if (ts.isTypeOperatorNode(type) && type.operator === ts.SyntaxKind.ReadonlyKeyword) return null; // no mutating contract applies
      return ts.isTypeReferenceNode(type) && ts.isIdentifier(type.typeName) && ["Map", "Set", "WeakMap", "WeakSet", "Array"].includes(type.typeName.text) ? type.typeName.text : null;
    };
    for (const p of fn.parameters) if (ts.isIdentifier(p.name)) paramTypes.set(p.name.text, annotated(p.type));
    const locals = new Map<string, string | null>();
    // Local provenance: a fresh allocation, an alias of another binding's identity, or unknown (may alias anything).
    const provenance = new Map<string, { kind: "fresh" | "alias" | "unknown"; identity?: string }>();
    const origin = (init: ts.Expression): { kind: "fresh" | "alias" | "unknown"; identity?: string } => {
      const value = strip(init);
      if (allocationType(value)) return { kind: "fresh" };
      if (ts.isIdentifier(value) || (ts.isPropertyAccessExpression(value) && value.expression.kind === ts.SyntaxKind.ThisKeyword)) {
        const r = receiver(value); return r.identity && !r.mayAlias ? { kind: "alias", identity: r.identity } : { kind: "unknown" };
      }
      if (ts.isCallExpression(value)) { const c = describeCall(value); return c.contract && /^new /.test(contracts.get(c.contract)?.returns ?? "") ? { kind: "fresh" } : { kind: "unknown" }; }
      if (ts.isLiteralExpression(value) || ts.isTemplateExpression(value) || ts.isBinaryExpression(value) || ts.isPrefixUnaryExpression(value)) return { kind: "fresh" };
      return { kind: "unknown" };
    };
    // Type of a local from its initializer: an allocation, or a validated contract that returns a new array.
    const localType = (init: ts.Expression) => {
      const value = strip(init);
      if (ts.isCallExpression(value)) { const c = describeCall(value); return c.contract && contracts.get(c.contract)?.returns === "new array" ? "Array" : null; }
      return allocationType(value);
    };
    const fnId = `fn:${path}:${lineOf(fn)}`;
    const receiver = (node: ts.Expression): Receiver => {
      const value = strip(node);
      const text = compact(value.getText(file), 50);
      if (ts.isIdentifier(value)) {
        if (locals.has(value.text)) {
          const from = provenance.get(value.text);
          if (from?.kind === "alias") return { text, identity: from.identity!, type: locals.get(value.text) ?? null, origin: "local", aliasOf: from.identity };
          return { text, identity: `local:${qualified}:${value.text}`, type: locals.get(value.text) ?? null, origin: "local", ...(from?.kind === "unknown" ? { mayAlias: true } : {}) };
        }
        if (paramTypes.has(value.text)) return { text, identity: `param:${qualified}:${value.text}`, type: paramTypes.get(value.text) ?? null, origin: "parameter" };
        const moduleBinding = bindings[`module:${value.text}`];
        if (moduleBinding) return { text, identity: `module:${value.text}`, type: moduleBinding.type, origin: "module" };
        // A parameter captured from an enclosing function keeps one identity per enclosing call.
        for (let at: ts.Node | undefined = fn.parent; at; at = at.parent) if (ts.isFunctionLike(at) &&
          (at as ts.FunctionLikeDeclaration).parameters.some(p => ts.isIdentifier(p.name) && p.name.text === value.text)) {
          const outer = ts.isFunctionDeclaration(at) && at.name ? at.name.text : `fn@L${lineOf(at)}`;
          return { text, identity: `param:${outer}:${value.text}`, type: null, origin: "parameter" };
        }
        return { text, identity: null, type: null, origin: "unknown" };
      }
      if (ts.isPropertyAccessExpression(value) && value.expression.kind === ts.SyntaxKind.ThisKeyword) {
        const field = bindings[`field:${owner}.${value.name.text}`];
        return { text, identity: `field:${owner}.${value.name.text}`, type: field?.type ?? null, origin: "field" };
      }
      if (value.kind === ts.SyntaxKind.ThisKeyword) return { text, identity: `this:${owner}`, type: null, origin: "this" };
      return { text, identity: null, type: null, origin: "unknown" };
    };
    const condition = (node: ts.Expression): string => {
      const value = ts.isParenthesizedExpression(node) ? node.expression : node;
      if (ts.isPrefixUnaryExpression(value) && value.operator === ts.SyntaxKind.ExclamationToken) return `NOT ${condition(value.operand)}`;
      if (ts.isBinaryExpression(value)) {
        const op = value.operatorToken.kind;
        if (op === ts.SyntaxKind.AmpersandAmpersandToken) return `(${condition(value.left)} AND ${condition(value.right)})`;
        if (op === ts.SyntaxKind.BarBarToken) return `(${condition(value.left)} OR ${condition(value.right)})`;
        return compact(value.getText(file));
      }
      if (ts.isIdentifier(value) || ts.isPropertyAccessExpression(value) || ts.isCallExpression(value) || ts.isElementAccessExpression(value)) return `TRUTHY(${valueText(value)})`;
      return compact(value.getText(file));
    };
    // Renders a value; calls with a resolved receiver type and a validated contract become semantic primitives.
    const describeCall = (call: ts.CallExpression) => {
      const callee = strip(call.expression);
      const args = call.arguments.map(arg => ts.isArrowFunction(arg) || ts.isFunctionExpression(arg) ? "<callback>" : compact(arg.getText(file), 40));
      if (ts.isPropertyAccessExpression(callee) || ts.isPropertyAccessChain?.(callee)) {
        const access = callee as ts.PropertyAccessExpression;
        const method = access.name.text;
        if (access.expression.kind === ts.SyntaxKind.ThisKeyword && functionsByName.has(method)) {
          calls.add(method);
          return { text: `CALL this.${method}(${args.join(", ")}) [method L${functionsByName.get(method)}]`, category: "resolved" as const, kind: "call" };
        }
        const recv = receiver(access.expression);
        const contract = recv.type ? contracts.get(`${recv.type}.prototype.${method}`) : undefined;
        if (contract) {
          const key = contract.keyArgument !== undefined ? args[contract.keyArgument] : undefined;
          const parts = [recv.text, ...(key !== undefined ? [`key=${key}`] : []), ...(contract.valueArgument !== undefined ? [`value=${args[contract.valueArgument]}`] : [])];
          return { text: `${contract.concept.toUpperCase()}(${parts.join(", ")})`, category: "resolved" as const, kind: contract.mutatesReceiver ? "collection-write" : "collection-read",
            receiver: recv, key, contract: contract.api };
        }
        const where = recv.origin === "unknown" ? "unresolved receiver" : `${recv.origin}${recv.type ? " " + recv.type : ""}`;
        return { text: `CALL_METHOD ${recv.text}.${method}(${args.join(", ")}) [receiver: ${where}]`, category: "observed" as const, kind: "method-call", receiver: recv };
      }
      if (ts.isIdentifier(callee)) {
        const local = functionsByName.get(callee.text);
        if (local) calls.add(callee.text);
        return { text: `CALL ${callee.text}(${args.join(", ")})${local ? ` [local function L${local}]` : ""}`, category: local ? "resolved" as const : "observed" as const, kind: "call" };
      }
      return { text: `CALL ${compact(call.getText(file), 60)}`, category: "unresolved" as const, kind: "call" };
    };
    // Calls nested in conditions, returns or other expressions become sibling operations evaluated first.
    type Described = ReturnType<typeof describeCall>;
    const pending = new Map<ts.CallExpression, Described>();
    const semanticCall = (call: ts.CallExpression) => { const described = describeCall(call); pending.set(call, described); return described; };
    const valueText = (node: ts.Expression): string => {
      const value = strip(node);
      if (ts.isAwaitExpression(value)) return `AWAIT ${valueText(value.expression)}`;
      if (ts.isCallExpression(value)) return semanticCall(value).text;
      if (allocationType(value)) return `NEW ${allocationType(value)}`;
      return compact(value.getText(file), 60);
    };
    const push = (node: ts.Node, depth: number, text: string, category: SsrCategory, kind: string, link: Pick<SsrOp, "parent" | "branch">, extra: Partial<SsrOp> = {}, represents?: ts.Node) => {
      for (const [call, c] of pending) if (call !== represents) ops.push({ id: `op-${++counter}`, depth, text: c.text, category: c.category, kind: c.kind, source: src(call), ...link,
        receiver: c.receiver, key: c.key, contract: c.contract, target: c.receiver?.identity ?? undefined });
      pending.clear();
      const op: SsrOp = { id: `op-${++counter}`, depth, text, category, kind, source: src(node), ...link, ...extra };
      ops.push(op); return op;
    };
    const callbacks = (call: ts.CallExpression, depth: number, parent: SsrOp) => {
      for (const arg of call.arguments) if ((ts.isArrowFunction(arg) || ts.isFunctionExpression(arg))) {
        if (ts.isBlock(arg.body)) block(arg.body.statements, depth + 1, { parent: parent.id, branch: "callback" });
        else expression(arg.body, arg.body, depth + 1, { parent: parent.id, branch: "callback" });
      }
    };
    const expression = (node: ts.Node, expr: ts.Expression, depth: number, link: Pick<SsrOp, "parent" | "branch">) => {
      const value = strip(expr);
      if (ts.isBinaryExpression(value) && value.operatorToken.kind >= ts.SyntaxKind.FirstAssignment && value.operatorToken.kind <= ts.SyntaxKind.LastAssignment) {
        const left = strip(value.left), op = value.operatorToken.getText(file);
        const rendered = op === "=" ? valueText(value.right) : `${op} ${valueText(value.right)}`;
        if (ts.isPropertyAccessExpression(left)) {
          const recv = receiver(left.expression);
          const verb = recv.origin === "this" ? "WRITE_FIELD" : "WRITE_PROPERTY";
          push(node, depth, `${verb}(${recv.text}, "${left.name.text}", ${rendered})`, "observed", "property-write", link,
            { receiver: recv, target: recv.origin === "this" ? `field:${owner}.${left.name.text}` : recv.identity ? `${recv.identity}.${left.name.text}` : undefined });
        } else if (ts.isElementAccessExpression(left)) {
          const recv = receiver(left.expression);
          push(node, depth, `WRITE_ELEMENT(${recv.text}, ${compact(left.argumentExpression.getText(file), 40)}, ${rendered})`, "observed", "element-write", link, { receiver: recv, key: compact(left.argumentExpression.getText(file), 40) });
        } else if (ts.isIdentifier(left)) {
          const recv = receiver(left);
          if (locals.has(left.text) && op === "=") { locals.set(left.text, localType(value.right)); provenance.set(left.text, origin(value.right)); }
          push(node, depth, `ASSIGN ${left.text} ${op === "=" ? "=" : op} ${valueText(value.right)}${recv.origin === "module" ? " [module state]" : recv.origin === "parameter" ? " [parameter rebinding]" : ""}`,
            recv.origin === "module" ? "resolved" : "observed", recv.origin === "module" ? "state-write" : "assign", link, { receiver: recv, target: recv.identity ?? undefined });
        } else push(node, depth, `OPAQUE(${compact(value.getText(file))})`, "unresolved", "opaque", link);
        if (ts.isCallExpression(strip(value.right))) callbacks(strip(value.right) as ts.CallExpression, depth, ops[ops.length - 1]);
        return;
      }
      if ((ts.isPrefixUnaryExpression(value) || ts.isPostfixUnaryExpression(value)) && [ts.SyntaxKind.PlusPlusToken, ts.SyntaxKind.MinusMinusToken].includes(value.operator)) {
        push(node, depth, `UPDATE ${compact(value.getText(file))}`, "observed", "update", link); return;
      }
      if (ts.isAwaitExpression(value)) {
        const inner = strip(value.expression);
        if (ts.isCallExpression(inner)) { const c = semanticCall(inner); const op = push(node, depth, `AWAIT ${c.text}`, c.category, c.kind, link, { receiver: c.receiver, key: c.key, contract: c.contract, target: c.receiver?.identity ?? undefined }, inner); callbacks(inner, depth, op); }
        else push(node, depth, `AWAIT ${compact(inner.getText(file))}`, "observed", "await", link);
        return;
      }
      if (ts.isCallExpression(value)) {
        const c = semanticCall(value);
        const op = push(node, depth, c.text, c.category, c.kind, link, { receiver: c.receiver, key: c.key, contract: c.contract, target: c.receiver?.identity ?? undefined }, value);
        callbacks(value, depth, op);
        return;
      }
      push(node, depth, `OPAQUE(${compact(value.getText(file))})`, "unresolved", "opaque", link);
    };
    const statement = (node: ts.Statement, depth: number, link: Pick<SsrOp, "parent" | "branch">) => {
      if (ts.isBlock(node)) return block(node.statements, depth, link);
      if (ts.isVariableStatement(node)) {
        for (const d of node.declarationList.declarations) {
          const names = compact(d.name.getText(file), 40);
          if (!d.initializer) { push(d, depth, `LET ${names}`, "observed", "declare", link); continue; }
          if (ts.isIdentifier(d.name)) { provenance.set(d.name.text, origin(d.initializer)); locals.set(d.name.text, localType(d.initializer)); }
          const init = strip(d.initializer);
          if (ts.isArrowFunction(init) || ts.isFunctionExpression(init)) { push(d, depth, `LET ${names} = FUNCTION(${init.parameters.map(p => compact(p.name.getText(file), 30)).join(", ")}) [nested, see its own entry]`, "observed", "closure", link); continue; }
          const c = ts.isCallExpression(init) ? semanticCall(init) : ts.isAwaitExpression(init) && ts.isCallExpression(strip(init.expression)) ? semanticCall(strip(init.expression) as ts.CallExpression) : undefined;
          const allocated = allocationType(init);
          const op = push(d, depth, `LET ${names} = ${valueText(init)}`, c?.category ?? (allocated ? "resolved" : "observed"), c?.kind ?? (allocated ? "allocate" : "assign"), link,
            { receiver: c?.receiver, key: c?.key, contract: c?.contract, target: c?.receiver?.identity ?? (ts.isIdentifier(d.name) ? `local:${qualified}:${d.name.text}` : undefined) }, ts.isAwaitExpression(init) ? strip(init.expression) : init);
          if (ts.isCallExpression(init)) callbacks(init, depth, op);
        }
        return;
      }
      if (ts.isExpressionStatement(node)) return expression(node, node.expression, depth, link);
      if (ts.isIfStatement(node)) {
        const cond = condition(node.expression);
        const op = push(node.expression, depth, `IF ${cond}:`, "observed", "if", link, { condition: cond });
        statement(node.thenStatement, depth + 1, { parent: op.id, branch: "then" });
        if (node.elseStatement) {
          push(node.elseStatement, depth, "ELSE:", "observed", "else", link, { condition: cond });
          statement(node.elseStatement, depth + 1, { parent: op.id, branch: "else" });
        }
        return;
      }
      if (ts.isReturnStatement(node)) { push(node, depth, node.expression ? `RETURN ${valueText(node.expression)}` : "RETURN", "observed", "return", link); if (node.expression && ts.isCallExpression(strip(node.expression))) callbacks(strip(node.expression) as ts.CallExpression, depth, ops[ops.length - 1]); return; }
      if (ts.isThrowStatement(node)) { push(node, depth, `THROW ${valueText(node.expression)}`, "observed", "throw", link); return; }
      if (ts.isTryStatement(node)) {
        const op = push(node, depth, "TRY:", "observed", "try", link);
        block(node.tryBlock.statements, depth + 1, { parent: op.id, branch: "body" });
        if (node.catchClause) { const c = push(node.catchClause, depth, `CATCH ${node.catchClause.variableDeclaration ? compact(node.catchClause.variableDeclaration.getText(file), 30) : ""}:`, "observed", "catch", { parent: op.id, branch: "catch" });
          block(node.catchClause.block.statements, depth + 1, { parent: c.id, branch: "catch" }); }
        if (node.finallyBlock) { const f = push(node.finallyBlock, depth, "FINALLY:", "observed", "finally", { parent: op.id, branch: "finally" });
          block(node.finallyBlock.statements, depth + 1, { parent: f.id, branch: "finally" }); }
        return;
      }
      if (ts.isForOfStatement(node) || ts.isForInStatement(node)) {
        const op = push(node, depth, `FOR_EACH ${compact(node.initializer.getText(file), 40)} ${ts.isForOfStatement(node) ? "OF" : "KEY_IN"} ${valueText(node.expression)}:`, "observed", "loop", link);
        return statement(node.statement, depth + 1, { parent: op.id, branch: "body" });
      }
      if (ts.isForStatement(node) || ts.isWhileStatement(node) || ts.isDoStatement(node)) {
        const head = ts.isForStatement(node) ? `LOOP for(${compact(node.getText(file).slice(4).split(")")[0], 60)})` : `WHILE ${condition(node.expression)}`;
        const op = push(node, depth, `${head}:`, "observed", "loop", link);
        return statement(node.statement, depth + 1, { parent: op.id, branch: "body" });
      }
      if (ts.isBreakStatement(node) || ts.isContinueStatement(node)) { push(node, depth, ts.isBreakStatement(node) ? "BREAK" : "CONTINUE", "observed", "jump", link); return; }
      if (ts.isFunctionDeclaration(node) || ts.isClassDeclaration(node) || ts.isTypeAliasDeclaration(node) || ts.isInterfaceDeclaration(node) || ts.isEmptyStatement(node)) return;
      push(node, depth, `OPAQUE(${compact(node.getText(file))})`, "unresolved", "opaque", link);
    };
    const block = (statements: ts.NodeArray<ts.Statement>, depth: number, link: Pick<SsrOp, "parent" | "branch">) => { for (const s of statements) statement(s, depth, link); };
    if (fn.body && ts.isBlock(fn.body)) block(fn.body.statements, 1, {});
    else if (fn.body) push(fn.body, 1, `RETURN ${valueText(fn.body as ts.Expression)}`, "observed", "return", {});
    const isAsync = Boolean(ts.getCombinedModifierFlags(fn as ts.Declaration) & ts.ModifierFlags.Async);
    return { id: fnId, name, qualified, path, params, source: src(fn), ops, calls: [...calls], async: isAsync };
  }
  collect(file, []);
  return { path, functions, bindings };
}

export const findFunction = (ssr: SsrFile, name: string) =>
  ssr.functions.find(fn => fn.qualified === name) ?? ssr.functions.find(fn => fn.name === name) ?? ssr.functions.find(fn => fn.qualified.endsWith("." + name));

/** Level 1 text. Each line carries the operation id, source line and category, so every claim can cite it. */
export function renderSsr(fn: SsrFunction) {
  const lines = [`FUNCTION ${fn.qualified}(${fn.params.join(", ")})${fn.async ? " ASYNC" : ""}  [${fn.path}:${fn.source.line}-${fn.source.endLine}]`];
  for (const op of fn.ops) lines.push(`${"  ".repeat(op.depth)}${op.text}  {${op.id} L${op.source.line}${op.category === "observed" ? "" : " " + op.category}}`);
  return lines.join("\n");
}

/** Conditions (with polarity) that must hold for an operation to run, from its enclosing IF/ELSE chain. */
export function guardsOf(fn: SsrFunction, op: SsrOp) {
  const byId = new Map(fn.ops.map(item => [item.id, item]));
  const guards: { condition: string; truthy: boolean; op: string }[] = [];
  const exits: string[] = [];
  for (let at: SsrOp | undefined = op; at?.parent; at = byId.get(at.parent)) {
    const parent = byId.get(at.parent)!;
    if (parent.kind === "if") guards.unshift({ condition: parent.condition!, truthy: at.branch === "then", op: parent.id });
    else if (at.branch === "callback") guards.unshift({ condition: `callback of ${parent.id} runs`, truthy: true, op: parent.id });
  }
  // An earlier `IF c: ... RETURN|THROW` without ELSE, in this block or an enclosing one, means NOT c holds here.
  const blocks = new Set<string>();
  for (let at: SsrOp | undefined = op; at; at = at.parent ? byId.get(at.parent) : undefined) blocks.add(`${at.parent ?? ""}|${at.branch ?? ""}`);
  const index = fn.ops.indexOf(op);
  for (const prior of fn.ops.slice(0, index)) {
    if (prior.kind !== "if" || !blocks.has(`${prior.parent ?? ""}|${prior.branch ?? ""}`)) continue;
    if (guards.some(g => g.op === prior.id)) continue;
    const body = fn.ops.filter(item => item.parent === prior.id && item.branch === "then");
    const elseBody = fn.ops.filter(item => item.parent === prior.id && item.branch === "else");
    if (body.length && ["return", "throw"].includes(body[body.length - 1].kind) && !elseBody.length) {
      guards.push({ condition: prior.condition!, truthy: false, op: prior.id }); exits.push(body[body.length - 1].id);
    }
  }
  return { guards, exits };
}

export const negate = (condition: string) => condition.startsWith("NOT ") && !/ (AND|OR) /.test(condition) ? condition.slice(4) : `NOT ${condition}`;

/** Level 2: derived, source-linked behavioral facts for one function. */
export function summarize(fn: SsrFunction) {
  const facts: { id: string; text: string; ops: string[]; category: "derived" }[] = [];
  let n = 0;
  const when = (op: SsrOp) => {
    const { guards } = guardsOf(fn, op);
    return guards.length ? ` when ${guards.map(g => g.truthy ? g.condition : negate(g.condition)).join(" AND ")}` : " on every path that reaches it";
  };
  for (const op of fn.ops) {
    if (["property-write", "element-write", "state-write", "collection-write", "update"].includes(op.kind) || (op.kind === "assign" && op.receiver?.origin === "parameter"))
      facts.push({ id: `${fn.id}#w${++n}`, text: `Mutation ${op.text}${when(op)}`, ops: [op.id], category: "derived" });
    else if (op.kind === "return" || op.kind === "throw") facts.push({ id: `${fn.id}#x${++n}`, text: `${op.kind === "throw" ? "Throws" : "Returns"} ${op.text.replace(/^(RETURN|THROW) ?/, "") || "undefined"}${when(op)}`, ops: [op.id], category: "derived" });
    else if (op.kind === "method-call" && op.receiver?.origin !== "unknown") facts.push({ id: `${fn.id}#c${++n}`, text: `Unresolved method semantics ${op.text}${when(op)}`, ops: [op.id], category: "derived" });
  }
  const unresolved = fn.ops.filter(op => op.category === "unresolved").map(op => op.id);
  return { function: fn.qualified, facts, unresolved, calls: fn.calls };
}

/** Trusted, specification-derived contracts used only to validate model proposals (ECMAScript 2025, sections 24.1–24.4, 23.1). */
export const referenceContracts: ApiContract[] = [
  { api: "Map.prototype.get", concept: "collection_get", mutatesReceiver: false, keyArgument: 0, returns: "value or undefined" },
  { api: "Map.prototype.has", concept: "collection_has", mutatesReceiver: false, keyArgument: 0, returns: "boolean" },
  { api: "Map.prototype.set", concept: "collection_set", mutatesReceiver: true, keyArgument: 0, valueArgument: 1, returns: "receiver" },
  { api: "Map.prototype.delete", concept: "collection_delete", mutatesReceiver: true, keyArgument: 0, returns: "boolean" },
  { api: "Map.prototype.clear", concept: "collection_clear", mutatesReceiver: true, returns: "undefined" },
  { api: "Set.prototype.add", concept: "collection_add", mutatesReceiver: true, valueArgument: 0, returns: "receiver" },
  { api: "Set.prototype.has", concept: "collection_has", mutatesReceiver: false, keyArgument: 0, returns: "boolean" },
  { api: "Set.prototype.delete", concept: "collection_delete", mutatesReceiver: true, keyArgument: 0, returns: "boolean" },
  { api: "WeakMap.prototype.get", concept: "collection_get", mutatesReceiver: false, keyArgument: 0, returns: "value or undefined" },
  { api: "WeakMap.prototype.set", concept: "collection_set", mutatesReceiver: true, keyArgument: 0, valueArgument: 1, returns: "receiver" },
  { api: "WeakMap.prototype.has", concept: "collection_has", mutatesReceiver: false, keyArgument: 0, returns: "boolean" },
  { api: "WeakMap.prototype.delete", concept: "collection_delete", mutatesReceiver: true, keyArgument: 0, returns: "boolean" },
  { api: "Array.prototype.push", concept: "sequence_append", mutatesReceiver: true, valueArgument: 0, returns: "new length" },
  { api: "Array.prototype.slice", concept: "sequence_copy", mutatesReceiver: false, returns: "new array" },
  { api: "Array.prototype.splice", concept: "sequence_remove", mutatesReceiver: true, returns: "removed elements" },
];
