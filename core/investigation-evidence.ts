import ts from "typescript";
import { redactSource } from "./source-redaction.ts";
import type { Intelligence, Evidence, SymbolRef } from "./intelligence.ts";

export interface BehaviorObservation {
  kind: "call" | "return" | "throw" | "write";
  expression: string;
  invocation?: string;
  callable?: string;
  callableSite?: number;
  arguments?: string[];
  /** Exact local callable target for a stable identifier argument. */
  callbackTargetSite?: number;
  /** Callback-like function arguments whose exact body is available in this file. */
  callbackArguments?: { index: number; site: number }[];
  /** Parameter index for a direct invocation of this callable's function parameter. */
  invokedParameterIndex?: number;
  invokedParameterOwner?: number;
  inputs?: {name:string;initializer:string;source:Evidence}[];
  /** Direct syntactic assignment only; this does not prove the value survives later writes. */
  resultBinding?: string;
  resultBindingSite?: number;
  conditions: { expression: string; truthy: boolean; source: Evidence; site: number }[];
  registrationConditions: { expression: string; truthy: boolean; source: Evidence; site: number }[];
  registrationBoundaries: { kind: string; source: Evidence }[];
  boundaries: { kind: string; source: Evidence }[];
  callback: boolean;
  site: number;
  source: Evidence;
}

export interface CallableBehavior {
  name: string;
  site: number;
  parent?: number;
  relation: "root" | "returned" | "nested";
  inputs: string[];
  parameterNames: (string | undefined)[];
  source: Evidence;
  state: { name: string; initializer: string; source: Evidence }[];
}

/** A bounded syntax slice of published bytes. It records lexical guards and callback
 * boundaries; it does not prove path feasibility, callback delivery or temporal order. */
export class InvestigationEvidence {
  private files = new Map<string, ts.SourceFile | undefined>();
  private observations = new Map<string, BehaviorObservation[]>();
  private callables = new Map<string, CallableBehavior[]>();
  private identifiers = new Map<string, string[]>();
  private bytes = 0;
  limited = false;
  private intel: Intelligence;
  constructor(intel: Intelligence) { this.intel = intel; }

  describe(ref: SymbolRef) {
    this.inspect(ref);
    return this.callables.get(`${ref.path}#${ref.name}`) ?? [];
  }

  vocabulary(ref: SymbolRef) {
    this.inspect(ref);
    return this.identifiers.get(`${ref.path}#${ref.name}`) ?? [];
  }

  inspect(ref: SymbolRef): BehaviorObservation[] {
    const key = `${ref.path}#${ref.name}`, known = this.observations.get(key);
    if (known) return known;
    const symbol = this.intel.symbol(ref);
    if (!symbol || this.observations.size >= 48) { this.limited = true; return []; }
    if (!this.files.has(ref.path)) {
      if (this.files.size >= 16 || this.bytes >= 2_000_000) { this.limited = true; return []; }
      const text = this.intel.publishedText(ref.path);
      const size = text ? Buffer.byteLength(text) : 0;
      if (this.bytes + size > 2_000_000) { this.limited = true; return []; }
      this.bytes += size;
      this.files.set(ref.path, text === undefined ? undefined : ts.createSourceFile(ref.path, text, ts.ScriptTarget.Latest, true));
    }
    const file = this.files.get(ref.path), result: BehaviorObservation[] = [];
    this.observations.set(key, result);
    if (!file) return result;
    const line = (node: ts.Node) => file.getLineAndCharacterOfPosition(node.getStart(file)).line + 1;
    const quote = (node: ts.Node) => {
      const text = redactSource(node.getText(file).replace(/\s+/g, " ").trim());
      return text.length > 200 ? text.slice(0, 199) + "…" : text;
    };
    const leaf = symbol.name.split(".").at(-1)!;
    const nameOf = (node: ts.Node) => {
      if (ts.isConstructorDeclaration(node)) return "constructor";
      if (ts.isFunctionDeclaration(node)) return node.name?.getText(file) ?? "default";
      if (ts.isMethodDeclaration(node)) return node.name?.getText(file);
      if (ts.isFunctionExpression(node)) return node.name?.getText(file) ?? (ts.isVariableDeclaration(node.parent) ? node.parent.name.getText(file) : undefined);
      if (ts.isArrowFunction(node) && ts.isVariableDeclaration(node.parent)) return node.parent.name.getText(file);
      return undefined;
    };
    let root: ts.Node | undefined, visits = 0;
    const find = (node: ts.Node, depth = 0) => {
      if (root) return;
      if (++visits > 120_000 || depth > 300) { this.limited = true; return; }
      const owner = node.parent && (ts.isClassDeclaration(node.parent) || ts.isClassExpression(node.parent)) ? node.parent.name?.text : undefined;
      const binding = node.parent && (ts.isVariableDeclaration(node.parent) || ts.isPropertyDeclaration(node.parent) || ts.isPropertyAssignment(node.parent)) ? node.parent : undefined;
      const bindingName = binding?.name.getText(file);
      if ((ts.isFunctionDeclaration(node) || ts.isMethodDeclaration(node) || ts.isConstructorDeclaration(node) ||
        ts.isArrowFunction(node) || ts.isFunctionExpression(node)) && (symbol.callableSpan
          ? node.getStart(file) + 1 === symbol.callableSpan.start && node.end === symbol.callableSpan.end
          : (line(node) === symbol.line && nameOf(node) === leaf ||
          binding && line(binding) === symbol.line && bindingName === leaf ||
          ts.isExportAssignment(node.parent) && leaf === 'default' && line(node.parent) === symbol.line) &&
        (!owner || !symbol.container || owner === symbol.container))) { root = node; return; }
      const start = file.getLineAndCharacterOfPosition(node.pos).line + 1;
      const end = file.getLineAndCharacterOfPosition(node.end).line + 1;
      if (start <= symbol.line && end >= symbol.line) ts.forEachChild(node, child => find(child, depth + 1));
    };
    find(file);
    if (!root) return result;
    const rootParent = root.parent;
    const callableNodes = new Map<ts.Node, CallableBehavior>();
    const callable = (node: ts.Node) => ts.isArrowFunction(node) || ts.isFunctionExpression(node) ||
      ts.isFunctionDeclaration(node) || ts.isMethodDeclaration(node) || ts.isConstructorDeclaration(node);
    const unwrap = (node: ts.Node): ts.Node => ts.isParenthesizedExpression(node) || ts.isAsExpression(node) || ts.isTypeAssertionExpression(node)
      ? unwrap(node.expression) : node;
    const exposed = new Set<ts.Node>();
    const identifiers = new Set<string>();
    const bindsName = (name: ts.BindingName, target: string): boolean => ts.isIdentifier(name) ? name.text === target :
      name.elements.some(element => !ts.isOmittedExpression(element) && bindsName(element.name,target));
    const shadowsIteration = (scope: ts.Node, name: string) =>
      ts.isCatchClause(scope) && scope.variableDeclaration && bindsName(scope.variableDeclaration.name,name) ||
      (ts.isForOfStatement(scope) || ts.isForInStatement(scope) || ts.isForStatement(scope)) && scope.initializer &&
      ts.isVariableDeclarationList(scope.initializer) && scope.initializer.declarations.some(declaration => bindsName(declaration.name,name));
    let inventoryVisits = 0;
    const inventory = (node: ts.Node, depth = 0) => {
      if (++inventoryVisits > 12_000 || depth > 256) { this.limited = true; return; }
      if (node !== root && callable(node)) {
        // A direct return can expose a closure or object API; do not attribute
        // arbitrary nested returns to the containing factory.
        return;
      }
      if (ts.isReturnStatement(node) && node.expression) {
        const value = unwrap(node.expression);
        if (callable(value)) exposed.add(value);
        if (ts.isObjectLiteralExpression(value)) for (const property of value.properties) {
          if (ts.isMethodDeclaration(property)) exposed.add(property);
          if (ts.isPropertyAssignment(property) && callable(unwrap(property.initializer))) exposed.add(unwrap(property.initializer));
        }
      }
      ts.forEachChild(node, child => inventory(child, depth + 1));
    };
    inventory(root);
    const returnedBinding = (name:string, at:ts.Node): ts.Node | undefined => {
      let scope: ts.Node | undefined = at.parent;
      while (scope && scope !== rootParent) {
        if (callable(scope)) return undefined;
        if (shadowsIteration(scope,name)) return undefined;
        if (ts.isBlock(scope)) for (const statement of scope.statements) {
          if (ts.isFunctionDeclaration(statement) && statement.name?.text === name) return statement;
          if (ts.isVariableStatement(statement)) for (const declaration of statement.declarationList.declarations) {
            if (!ts.isIdentifier(declaration.name) || declaration.name.text !== name) continue;
            const value = declaration.initializer && unwrap(declaration.initializer);
            return (statement.declarationList.flags & ts.NodeFlags.Const) && value && callable(value) && declaration.end < at.pos ? value : undefined;
          }
        }
        scope = scope.parent;
      }
    };
    const markReturns = (node: ts.Node, depth = 0) => {
      if (++inventoryVisits > 24_000 || depth > 256) { this.limited = true; return; }
      if (node !== root && callable(node)) return;
      if (ts.isReturnStatement(node) && node.expression) {
        const value = unwrap(node.expression);
        const returned = ts.isIdentifier(value) && returnedBinding(value.text,node);
        if (returned) exposed.add(returned);
        if (ts.isObjectLiteralExpression(value)) for (const property of value.properties) {
          const target = ts.isShorthandPropertyAssignment(property) ? property.name :
            ts.isPropertyAssignment(property) && ts.isIdentifier(property.initializer) ? property.initializer : undefined;
          const returned = target && returnedBinding(target.text,node);
          if (returned) exposed.add(returned);
        }
      }
      ts.forEachChild(node, child => markReturns(child, depth + 1));
    };
    markReturns(root);
    const registerCallable = (node: ts.Node, parent?: CallableBehavior) => {
      let name = node === root ? leaf : nameOf(node);
      if (!name && node.parent && ts.isPropertyAssignment(node.parent)) name = node.parent.name.getText(file);
      if (!name) name = `callable at line ${line(node)}`;
      const fn = node as ts.FunctionLikeDeclaration;
      const info: CallableBehavior = { name, site: node.getStart(file) + 1, parent: parent?.site, relation: node === root ? "root" : exposed.has(node) ? "returned" : "nested",
        inputs: fn.parameters.map(parameter => quote(parameter.name)).slice(0, 12),
        parameterNames: fn.parameters.map(parameter => ts.isIdentifier(parameter.name) ? parameter.name.text : undefined),
        source: this.intel.evidence(ref.path, line(node)), state: [] };
      callableNodes.set(node, info);
      return info;
    };
    const rootInfo = registerCallable(root);
    this.callables.set(key, [rootInfo]);
    visits = 0;
    const exits = (node: ts.Node): boolean => ts.isReturnStatement(node) || ts.isThrowStatement(node) ||
      ts.isBlock(node) && node.statements.length > 0 && exits(node.statements[node.statements.length - 1]);
    const boundInput = (argument: ts.Node) => {
      if (!ts.isIdentifier(argument)) return undefined;
      let scope: ts.Node | undefined = argument.parent;
      while (scope && scope !== rootParent) {
        if (callable(scope)) return undefined;
        if (shadowsIteration(scope,argument.text)) return undefined;
        if (ts.isBlock(scope)) for (const statement of scope.statements) {
          if ((ts.isFunctionDeclaration(statement) || ts.isClassDeclaration(statement)) && statement.name?.text === argument.text) return undefined;
          if (!ts.isVariableStatement(statement)) continue;
          for (const declaration of statement.declarationList.declarations) {
            if (!ts.isIdentifier(declaration.name) || declaration.name.text !== argument.text) continue;
            if (!(statement.declarationList.flags & ts.NodeFlags.Const) || !declaration.initializer || declaration.end > argument.pos) return undefined;
            return { name: argument.text, initializer: quote(declaration.initializer), source: this.intel.evidence(ref.path,line(declaration)) };
          }
        }
        scope = scope.parent;
      }
      return undefined;
    };
    const bindingSite = (name: string, at: ts.Node): number | undefined => {
      let scope: ts.Node | undefined = at.parent;
      while (scope && scope !== rootParent) {
        if (shadowsIteration(scope, name)) return undefined;
        if (ts.isBlock(scope)) for (const statement of scope.statements) {
          if (!ts.isVariableStatement(statement)) continue;
          for (const declaration of statement.declarationList.declarations) {
            if (bindsName(declaration.name, name)) return declaration.getStart(file) + 1;
          }
        }
        if (callable(scope)) {
          const parameter = (scope as ts.FunctionLikeDeclaration).parameters.find(parameter => bindsName(parameter.name, name));
          return parameter ? parameter.getStart(file) + 1 : undefined;
        }
        scope = scope.parent;
      }
      return undefined;
    };
    const callbackTargetSite = (argument: ts.Node, at: ts.Node): number | undefined => {
      const value = unwrap(argument);
      if (!ts.isIdentifier(value)) return undefined;
      let scope: ts.Node | undefined = value.parent;
      while (scope && scope !== rootParent) {
        if (shadowsIteration(scope, value.text)) return undefined;
        if (ts.isBlock(scope)) for (const statement of scope.statements) {
          if ((ts.isFunctionDeclaration(statement) || ts.isClassDeclaration(statement)) && statement.name?.text === value.text) return undefined;
          if (!ts.isVariableStatement(statement)) continue;
          for (const declaration of statement.declarationList.declarations) {
            if (!bindsName(declaration.name, value.text)) continue;
            if (!ts.isIdentifier(declaration.name)) return undefined;
            const initializer = declaration.initializer && unwrap(declaration.initializer);
            return (statement.declarationList.flags & ts.NodeFlags.Const) && initializer && callable(initializer) && declaration.end <= at.pos
              ? initializer.getStart(file) + 1 : undefined;
          }
        }
        if (callable(scope) && (scope as ts.FunctionLikeDeclaration).parameters.some(parameter => bindsName(parameter.name, value.text))) return undefined;
        scope = scope.parent;
      }
      return undefined;
    };
    // Resolve the actual lexical parameter, including captures by nested callbacks.
    // Mutated parameter names are deliberately rejected throughout this slice.
    const mutated = new Set<string>();
    let mutationVisits = 0;
    const mutations = (node: ts.Node, depth = 0) => {
      if (++mutationVisits > 12_000 || depth > 256) { this.limited = true; return; }
      if (ts.isVariableDeclaration(node)) {
        const names = (name: ts.BindingName) => { if (ts.isIdentifier(name)) mutated.add(name.text); else for (const element of name.elements) if (!ts.isOmittedExpression(element)) names(element.name); };
        names(node.name);
      }
      if (node !== root && (ts.isFunctionDeclaration(node) || ts.isClassDeclaration(node)) && node.name) mutated.add(node.name.text);
      if (ts.isBinaryExpression(node) && node.operatorToken.kind >= ts.SyntaxKind.FirstAssignment && node.operatorToken.kind <= ts.SyntaxKind.LastAssignment) {
        const names = (value: ts.Node) => { if (ts.isIdentifier(value)) mutated.add(value.text); else ts.forEachChild(value,names); };
        names(node.left);
      }
      if ((ts.isPrefixUnaryExpression(node) || ts.isPostfixUnaryExpression(node)) && ts.isIdentifier(node.operand) &&
        [ts.SyntaxKind.PlusPlusToken, ts.SyntaxKind.MinusMinusToken].includes(node.operator)) mutated.add(node.operand.text);
      ts.forEachChild(node, child => mutations(child, depth + 1));
    };
    mutations(root);
    const invokedParameter = (expression: ts.Node) => {
      if (!ts.isIdentifier(expression) || mutated.has(expression.text) || mutationVisits > 12_000) return undefined;
      let scope: ts.Node | undefined = expression.parent;
      while (scope && scope !== rootParent) {
        if (shadowsIteration(scope,expression.text)) return undefined;
        if (ts.isBlock(scope)) for (const statement of scope.statements) {
          if ((ts.isFunctionDeclaration(statement) || ts.isClassDeclaration(statement)) && statement.name?.text === expression.text) return undefined;
          if (ts.isVariableStatement(statement) && statement.declarationList.declarations.some(declaration => bindsName(declaration.name,expression.text))) return undefined;
        }
        if (callable(scope)) {
          const index = (scope as ts.FunctionLikeDeclaration).parameters.findIndex(parameter => bindsName(parameter.name,expression.text));
          if (index >= 0) {
            const parameter = (scope as ts.FunctionLikeDeclaration).parameters[index];
            return ts.isIdentifier(parameter.name) && !parameter.dotDotDotToken &&
              !(scope as ts.FunctionLikeDeclaration).parameters.some(parameter => ts.isIdentifier(parameter.name) && parameter.name.text === 'this')
              ? { index, owner: scope.getStart(file) + 1 } : undefined;
          }
        }
        scope = scope.parent;
      }
      return undefined;
    };
    const walk = (node: ts.Node, conditions: BehaviorObservation["conditions"], callback: boolean, registrationConditions: BehaviorObservation["conditions"], boundaries: BehaviorObservation["boundaries"], depth: number, registrationBoundaries: BehaviorObservation["boundaries"] = [], owner = rootInfo) => {
      if (++visits > 12_000 || result.length >= 480 || depth > 256) { this.limited = true; return; }
      if (ts.isIdentifier(node) && identifiers.size < 480) identifiers.add(node.text);
      if (node !== root && callable(node)) {
        owner = registerCallable(node, owner);
        if (callableNodes.size > 40) { this.limited = true; return; }
        this.callables.get(key)!.push(owner);
      }
      if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.initializer && !callable(unwrap(node.initializer))) {
        owner.state.push({ name: node.name.text, initializer: quote(node.initializer), source: this.intel.evidence(ref.path, line(node)) });
      }
      if (ts.isBlock(node)) {
        let continuation = conditions;
        for (const statement of node.statements) {
          walk(statement, continuation, callback, registrationConditions, boundaries, depth + 1, registrationBoundaries, owner);
          if (exits(statement)) break;
          if (ts.isIfStatement(statement) && !statement.elseStatement && exits(statement.thenStatement)) {
            continuation = [...continuation, { expression: quote(statement.expression), truthy: false, site: statement.expression.getStart(file) + 1,
              source: this.intel.evidence(ref.path, line(statement.expression)) }];
          }
        }
        return;
      }
      if (ts.isIfStatement(node)) {
        walk(node.expression, conditions, callback, registrationConditions, boundaries, depth + 1, registrationBoundaries, owner);
        const condition = { expression: quote(node.expression), source: this.intel.evidence(ref.path, line(node.expression)), site: node.expression.getStart(file) + 1 };
        walk(node.thenStatement, [...conditions, { ...condition, truthy: true }], callback, registrationConditions, boundaries, depth + 1, registrationBoundaries, owner);
        if (node.elseStatement) walk(node.elseStatement, [...conditions, { ...condition, truthy: false }], callback, registrationConditions, boundaries, depth + 1, registrationBoundaries, owner);
        return;
      }
      if (ts.isConditionalExpression(node)) {
        walk(node.condition, conditions, callback, registrationConditions, boundaries, depth + 1, registrationBoundaries, owner);
        const guard = { expression: quote(node.condition), source: this.intel.evidence(ref.path, line(node.condition)), site: node.condition.getStart(file) + 1 };
        const branchScope = [...boundaries, { kind: "conditional expression", source: this.intel.evidence(ref.path, line(node)) }];
        walk(node.whenTrue, [...conditions, { ...guard, truthy: true }], callback, registrationConditions, branchScope, depth + 1, registrationBoundaries, owner);
        walk(node.whenFalse, [...conditions, { ...guard, truthy: false }], callback, registrationConditions, branchScope, depth + 1, registrationBoundaries, owner);
        return;
      }
      if (ts.isBinaryExpression(node) && [ts.SyntaxKind.AmpersandAmpersandToken, ts.SyntaxKind.BarBarToken].includes(node.operatorToken.kind)) {
        walk(node.left, conditions, callback, registrationConditions, boundaries, depth + 1, registrationBoundaries, owner);
        const guard = { expression: quote(node.left), source: this.intel.evidence(ref.path, line(node.left)), site: node.left.getStart(file) + 1,
          truthy: node.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken };
        walk(node.right, [...conditions, guard], callback, registrationConditions,
          [...boundaries, { kind: "short-circuit expression", source: this.intel.evidence(ref.path, line(node)) }], depth + 1, registrationBoundaries, owner);
        return;
      }
      const nested = node !== root && callable(node);
      const insideCallback = callback || nested;
      const guards = nested ? [] : conditions;
      const registration = nested ? [...registrationConditions, ...conditions] : registrationConditions;
      const registeredScopes = nested ? [...registrationBoundaries, ...boundaries] : registrationBoundaries;
      const executionScopes = nested ? [] : boundaries;
      const scope = ts.isCatchClause(node) ? "catch handler" : ts.isCaseClause(node) || ts.isDefaultClause(node) ? "switch case" : ts.isForStatement(node) || ts.isForOfStatement(node) ||
        ts.isForInStatement(node) || ts.isWhileStatement(node) || ts.isDoStatement(node) ? "loop" :
          ts.isConditionalExpression(node) ? "conditional expression" :
            ts.isBinaryExpression(node) && [ts.SyntaxKind.AmpersandAmpersandToken, ts.SyntaxKind.BarBarToken, ts.SyntaxKind.QuestionQuestionToken].includes(node.operatorToken.kind) ? "short-circuit expression" : undefined;
      const scopes = scope ? [...executionScopes, { kind: scope, source: this.intel.evidence(ref.path, line(node)) }] : executionScopes;
      if (ts.isCallExpression(node) || ts.isNewExpression(node) || ts.isThrowStatement(node) || ts.isReturnStatement(node)) {
        const call = ts.isCallExpression(node) || ts.isNewExpression(node);
        let value: ts.Node = node;
        while (value.parent && (value.parent.kind === ts.SyntaxKind.AwaitExpression || ts.isParenthesizedExpression(value.parent) ||
          ts.isAsExpression(value.parent) || ts.isTypeAssertionExpression(value.parent))) value = value.parent;
        const assignment = value.parent;
        const resultBinding = call && assignment && (ts.isVariableDeclaration(assignment) && assignment.initializer === value ? quote(assignment.name) :
          ts.isBinaryExpression(assignment) && assignment.operatorToken.kind === ts.SyntaxKind.EqualsToken && assignment.right === value ? quote(assignment.left) : undefined);
        const resultBindingSite = resultBinding && /^[A-Za-z_$][\w$]*$/.test(resultBinding) ? bindingSite(resultBinding, node) : undefined;
        const callbackTarget = call && node.arguments?.[1] ? callbackTargetSite(node.arguments[1], node) : undefined;
        const callbackArguments = call ? node.arguments?.flatMap((argument, index) => {
          if (node.arguments?.slice(0,index + 1).some(ts.isSpreadElement)) return [];
          const value = unwrap(argument);
          const site = callable(value) ? value.getStart(file) + 1 : callbackTargetSite(argument, node);
          return site === undefined ? [] : [{ index, site }];
        }).slice(0, 8) : undefined;
        const parameter = call ? invokedParameter(node.expression) : undefined;
        result.push({ kind: call ? "call" : ts.isThrowStatement(node) ? "throw" : "return",
          expression: call ? quote(node.expression) : node.expression ? quote(node.expression) : "undefined",
          ...(call ? { invocation: quote(node), ...(resultBinding ? { resultBinding, resultBindingSite } : {}), arguments: node.arguments?.map(argument => quote(argument)).slice(0,12),
            ...(callbackTarget === undefined ? {} : { callbackTargetSite: callbackTarget }),
            ...(callbackArguments?.length ? { callbackArguments } : {}),
            ...(parameter ? { invokedParameterIndex: parameter.index, invokedParameterOwner: parameter.owner } : {}),
            inputs: node.arguments?.flatMap(argument => { const input = boundInput(argument); return input ? [input] : []; }).slice(0,8) } : {}), callable: owner.name, callableSite: owner.site,
          conditions: guards, registrationConditions: registration, registrationBoundaries: registeredScopes, boundaries: scopes, callback: insideCallback, site: node.getStart(file) + 1, source: this.intel.evidence(ref.path, line(node)) });
      }
      if (ts.isBinaryExpression(node) && node.operatorToken.kind >= ts.SyntaxKind.FirstAssignment && node.operatorToken.kind <= ts.SyntaxKind.LastAssignment ||
        (ts.isPrefixUnaryExpression(node) || ts.isPostfixUnaryExpression(node)) && [ts.SyntaxKind.PlusPlusToken, ts.SyntaxKind.MinusMinusToken].includes(node.operator)) {
        result.push({ kind: "write", expression: quote(node), callable: owner.name, callableSite: owner.site, conditions: guards, registrationConditions: registration,
          registrationBoundaries: registeredScopes, boundaries: scopes, callback: insideCallback, site: node.getStart(file) + 1,
          source: this.intel.evidence(ref.path, line(node)) });
      }
      ts.forEachChild(node, child => walk(child, guards, insideCallback, registration, scopes, depth + 1, registeredScopes, owner));
    };
    walk(root, [], false, [], [], 0);
    this.identifiers.set(key, [...identifiers]);
    return result;
  }
}

/** Qualifiers describe lexical containment only, never callback delivery or a feasible path. */
export function observationScope(item: BehaviorObservation): string {
  const scopes = [...new Set(item.boundaries.map(boundary => boundary.kind))];
  const guards = item.conditions.map(condition => `(${condition.expression}) is ${condition.truthy ? 'truthy' : 'falsy'}`);
  return [item.callback ? 'Inside a nested callable (execution unverified)' : '',
    item.registrationBoundaries.length ? 'declared within ' + [...new Set(item.registrationBoundaries.map(boundary => boundary.kind))].join(' / ') + ' (registration scope only)' : '',
    scopes.length ? `within ${scopes.join(' / ')}` : '', guards.length ? `under lexical guard ${guards.join(' and ')}` : '',
    item.registrationConditions.length ? `with enclosing registration guard ${item.registrationConditions.map(condition =>
      `(${condition.expression}) is ${condition.truthy ? 'truthy' : 'falsy'}`).join(' and ')} (not an execution-time guard)` : '']
    .filter(Boolean).join(', ');
}
