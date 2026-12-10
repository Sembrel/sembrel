import ts from "typescript";
import { isTestPath } from "./model.ts";
import { conditionalOutcomes } from "./conditional-outcomes.ts";
import type { ConditionalOutcome } from "./conditional-outcomes.ts";
import { buildEffectProgram, effectModule } from "./effect-program.ts";
import type { EffectProgram } from "./effect-program.ts";

/**
 * Per-file symbol and behaviour analysis for TypeScript and JavaScript. It parses one file with the TypeScript parser
 * and never resolves modules, reads other files or runs repository code, so its result depends only on the file's
 * bytes and `analyzerVersion` and can be cached by blob. Cross-file resolution happens in `intelligence.ts`.
 */
export const analyzerVersion = 10;

/** direct: read from syntax or an import-bound API. derived: follows from direct facts. heuristic: naming or shape. */
export type Basis = "direct" | "derived" | "heuristic";
export const factTypes = ["guard", "validation", "authorization", "throw", "catch", "cleanup", "retry", "db-read", "db-write",
  "transaction", "fs-read", "fs-write", "network", "process", "state", "event-emit", "event-listen"] as const;
export type FactType = (typeof factTypes)[number];
export interface Fact {
  type: FactType; detail: string; line: number; basis: Basis;
  /** True when the statement sits under a branch, loop, handler or callback, so reaching it is not guaranteed on entry. */
  conditional: boolean; target?: string; outcome?: "throw" | "return";
}
export interface CallSite {
  chain: string; line: number; site: number; conditional: boolean; isNew?: boolean;
  receiverClass?: string;
  /** Declared type of the receiver when the root is a typed parameter, local or field. */
  type?: string;
  /** The root is a parameter or local value, so the callee is decided at run time. */
  local?: boolean;
  /** Identifier arguments, kept for callback registration and parameter propagation. */
  args?: string[];
}
export type SymbolKind = "function" | "method" | "constructor" | "class" | "interface" | "type" | "enum" | "variable" | "module"
  | "handler" | "test";
export interface SymbolInfo {
  name: string; kind: SymbolKind; line: number; endLine: number; exported: boolean; signature: string;
  /** One-based start and exclusive end of the exact callable in the indexed blob. */
  callableSpan?: { start: number; end: number };
  container?: string; async?: boolean; params?: string[]; doc?: string; type?: string; alias?: string;
  extends?: string[]; implements?: string[]; members?: string[]; fields?: Record<string, string>;
  calls: CallSite[]; facts: Fact[]; flows?: { param: string; to: string; line: number }[];
  branches?: number; exits?: number; jsx?: boolean; hooks?: string[]; assertions?: number; truncated?: boolean;
  conditionalOutcomes?: ConditionalOutcome[];
  forwarding?: { line: number };
  effectProgram?: EffectProgram;
  /** Method calls on untyped parameters or locals, which cannot be tied to a declaration. */
  untyped?: number;
}
export interface ImportBinding { local: string; specifier: string; imported: string; typeOnly?: boolean }
export interface ExportBinding { exported: string; local?: string; specifier?: string; imported?: string }
export type EntryType = "http-route" | "middleware" | "next-route" | "next-page" | "server-action" | "cli-command" | "mcp-tool"
  | "ui-component" | "ipc-handler" | "command" | "extension-lifecycle" | "mcp-server" | "event-listener" | "scheduled-job"
  | "message-handler" | "service-registration";
export interface EntryPoint {
  type: EntryType; name: string; symbol: string; line: number; basis: Basis; evidence: string; middleware?: string[];
  /** Local factory that directly returns the callback registered at this boundary. */
  handlerFactory?: string;
  express?: { receiver: number; site: number; prefix?: string; errorHandler?: boolean };
}
export interface FileAnalysis {
  analyzer: number; imports: ImportBinding[]; exports: ExportBinding[]; symbols: SymbolInfo[]; entries: EntryPoint[];
  /** Analysis that was skipped or cut short for this file. */
  limits: string[];
}

export const analyzable = (path: string) => /\.[cm]?[jt]sx?$/i.test(path) && !/\.d\.[cm]?ts$/i.test(path);

const maxFileNodes = 120_000, maxFunctionNodes = 12_000, maxSymbols = 400, maxCalls = 120, maxFacts = 60, maxDepth = 300;
const clip = (text: string, length = 120) => { const flat = text.replace(/\s+/g, " ").trim(); return flat.length > length ? `${flat.slice(0, length - 1)}…` : flat; };
const fsModule = /^(?:node:)?fs(?:\/promises)?$|^fs-extra$/;
const networkModule = /^(?:node:)?(?:https?|http2|net|tls|dgram)$|^(?:axios|undici|got|node-fetch|ws|ky|superagent)$/;
const processModule = /^(?:node:)?child_process$|^execa$/;
const databaseModule = /^(?:node:sqlite|better-sqlite3|sqlite3|pg|mysql2?|mongodb|mongoose|@prisma\/client|knex|typeorm|sequelize|kysely|ioredis|redis)$|^drizzle-orm/;
const httpFramework = /^(?:express|fastify|koa|@koa\/router|koa-router|hono|restify|polka|itty-router|@hapi\/hapi)$/;
const testModule = /^(?:node:test|vitest|@jest\/globals|mocha|bun:test|ava|@playwright\/test)$/;
const mcpModule = /^@modelcontextprotocol\/(?:sdk\/server(?:\/|$)|server(?:\/|$))/;
const cliModule = /^(?:commander|yargs|cac|sade|meow|clipanion)$/;
const httpVerb = /^(?:get|post|put|patch|delete|head|options|all)$/i;
const eventMethod = /^(?:on|once|addListener|prependListener)$/;
const fsWrite = /^(?:write|append|mkdir|mkdtemp|rm|unlink|rename|copy|cp|truncate|chmod|chown|symlink|link|createWriteStream|outputFile|ensure|emptyDir|move|remove)/;
const ormRead = /^(?:find\w*|count|aggregate|groupBy|select|get|all|query\w*|exists)$/;
const ormWrite = /^(?:create\w*|insert\w*|update\w*|upsert\w*|delete\w*|remove\w*|destroy|save|put|set|del|truncate)$/;
const authWord = /(?:authenticat|authori[sz]|permission|privilege|credential|forbidden|unauthori|isAdmin|isOwner|requireRole|checkRole|requireSession|canAccess|hasAccess|verifyToken|hasScope|isMember|requireMember|\.role\b)/i;
const authCall = /^(?:authori[sz]e\w*|authenticate\w*|(?:require|assert|ensure|check|verify|can|has|is)(?=[A-Z_]).*)$/;
const validationCall = /^(?:validate\w*|safeParse|parse(?=[A-Z])\w*|sanitize\w*|normali[sz]e\w*|(?:assert|ensure)(?=[A-Z])\w*)$/;
const builtins = new Set(["console", "JSON", "Math", "Object", "Array", "Promise", "String", "Number", "Boolean", "Date", "Error", "Map", "Set",
  "WeakMap", "WeakSet", "Symbol", "RegExp", "Buffer", "process", "globalThis", "window", "document", "Reflect", "Intl", "URL", "URLSearchParams",
  "parseInt", "parseFloat", "isNaN", "isFinite", "setTimeout", "setInterval", "clearTimeout", "clearInterval", "queueMicrotask", "structuredClone",
  "encodeURIComponent", "decodeURIComponent", "TextEncoder", "TextDecoder", "AbortController", "BigInt", "Uint8Array", "TypeError", "RangeError",
  "require", "crypto", "performance", "navigator", "localStorage", "sessionStorage", "Response", "Request", "Headers", "FormData", "super"]);
export const isBuiltin = (root: string) => builtins.has(root);

/** Tables read and written by a SQL string, or a transaction boundary. Text must start with a SQL verb and have its shape. */
export function sqlEffects(text: string) {
  const effects: { type: "db-read" | "db-write" | "transaction"; target: string }[] = [];
  const verb = /^\s*(SELECT|INSERT|UPDATE|DELETE|REPLACE|WITH|CREATE|ALTER|DROP|BEGIN|COMMIT|ROLLBACK|SAVEPOINT|RELEASE)\b/i.exec(text)?.[1].toUpperCase();
  if (!verb || text.length > 20_000) return effects;
  // Prose such as "Select an option from the menu" starts with a keyword too; lower-case statements must look like SQL.
  if (!new RegExp(`^\\s*${verb}\\b`).test(text) && !/[*=?(,]/.test(text)) return effects;
  if (["BEGIN", "COMMIT", "ROLLBACK", "SAVEPOINT", "RELEASE"].includes(verb)) {
    if (text.trim().split(/\s+/).length <= 4) effects.push({ type: "transaction", target: verb });
    return effects;
  }
  const shaped = verb === "SELECT" || verb === "WITH" ? /\bFROM\s+[A-Za-z_"`[]/i : verb === "UPDATE" ? /\bSET\b/i
    : verb === "INSERT" || verb === "REPLACE" ? /\bINTO\b/i : verb === "DELETE" ? /\bFROM\b/i : /\b(?:TABLE|INDEX|VIEW)\b/i;
  if (!shaped.test(text)) return effects;
  const seen = new Set<string>();
  const add = (type: "db-read" | "db-write", raw: string) => {
    const target = raw.replace(/["`[\]]/g, "").toLowerCase();
    if (!target || /^(?:select|set|where|values|json_each|json_extract)$/.test(target) || seen.has(type + target)) return;
    seen.add(type + target); effects.push({ type, target });
  };
  const name = String.raw`((?:["\x60[])?[A-Za-z_][\w.]*(?:["\x60\]])?)`;
  const rest = text.replace(new RegExp(String.raw`\b(?:INSERT\s+(?:OR\s+\w+\s+)?INTO|REPLACE\s+INTO|UPDATE(?:\s+OR\s+\w+)?|DELETE\s+FROM|(?:CREATE|ALTER|DROP)\s+TABLE(?:\s+IF\s+(?:NOT\s+)?EXISTS)?)\s+${name}`, "gi"),
    (_match, table: string) => { add("db-write", table); return " "; });
  for (const match of rest.matchAll(new RegExp(String.raw`\b(?:FROM|JOIN)\s+${name}`, "gi"))) add("db-read", match[1]);
  return effects.slice(0, 12);
}

const typeName = (node: ts.TypeNode | undefined): string | undefined => {
  if (!node) return undefined;
  if (ts.isTypeReferenceNode(node)) {
    const name = ts.isIdentifier(node.typeName) ? node.typeName.text : node.typeName.right.text;
    return name === "Promise" && node.typeArguments?.length === 1 ? typeName(node.typeArguments[0]) : name;
  }
  if (ts.isParenthesizedTypeNode(node)) return typeName(node.type);
  if (ts.isUnionTypeNode(node)) {
    const named = node.types.filter(type => type.kind !== ts.SyntaxKind.UndefinedKeyword && !(ts.isLiteralTypeNode(type) && type.literal.kind === ts.SyntaxKind.NullKeyword));
    return named.length === 1 ? typeName(named[0]) : undefined;
  }
  return undefined;
};
const unwrap = (node: ts.Expression): ts.Expression => {
  let current = node;
  while (ts.isParenthesizedExpression(current) || ts.isNonNullExpression(current) || ts.isAsExpression(current) ||
    ts.isAwaitExpression(current) || ts.isSatisfiesExpression(current) || ts.isTypeAssertionExpression(current)) current = current.expression;
  return current;
};
/** Static member chain of a callee such as `this.repo.save`, or undefined when any link is computed. */
function chainOf(node: ts.Expression): string[] | undefined {
  const current = unwrap(node);
  if (ts.isIdentifier(current)) return [current.text];
  if (current.kind === ts.SyntaxKind.ThisKeyword) return ["this"];
  if (current.kind === ts.SyntaxKind.SuperKeyword) return ["super"];
  if (ts.isPropertyAccessExpression(current)) { const head = chainOf(current.expression); return head && [...head, current.name.text]; }
  if (ts.isElementAccessExpression(current) && ts.isStringLiteralLike(current.argumentExpression)) {
    const head = chainOf(current.expression); return head && [...head, current.argumentExpression.text];
  }
  return undefined;
}
const literalText = (node: ts.Node | undefined) => node && ts.isStringLiteralLike(node) ? node.text
  : node && ts.isTemplateExpression(node) ? node.head.text + node.templateSpans.map(span => `?${span.literal.text}`).join("") : undefined;
type FunctionNode = ts.FunctionLikeDeclaration;
const isFunctionNode = (node: ts.Node): node is ts.ArrowFunction | ts.FunctionExpression => ts.isArrowFunction(node) || ts.isFunctionExpression(node);
const exportedNode = (node: ts.Node) => Boolean(ts.canHaveModifiers(node) && ts.getModifiers(node)?.some(mod => mod.kind === ts.SyntaxKind.ExportKeyword));

export function analyzeSource(path: string, text: string): FileAnalysis {
  const result: FileAnalysis = { analyzer: analyzerVersion, imports: [], exports: [], symbols: [], entries: [], limits: [] };
  let file: ts.SourceFile;
  try {
    file = ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true);
  } catch {
    result.limits.push("The parser could not process this file.");
    return result;
  }
  const limit = (note: string) => { if (!result.limits.includes(note)) result.limits.push(note); };
  const line = (node: ts.Node) => file.getLineAndCharacterOfPosition(node.getStart(file)).line + 1;
  const endLine = (node: ts.Node) => file.getLineAndCharacterOfPosition(node.end).line + 1;
  const bindings = new Map<string, ImportBinding>();
  const bind = (binding: ImportBinding) => { if (result.imports.length < 300) { result.imports.push(binding); bindings.set(binding.local, binding); } };
  const moduleOf = (root: string) => bindings.get(root)?.specifier ?? "";
  const imports = (pattern: RegExp) => result.imports.some(item => pattern.test(item.specifier));
  const testFile = isTestPath(path) || /\.(?:test|spec)\.|(?:^|\/)tests?\//.test(path);
  const recoveredSyntax = Boolean((file as ts.SourceFile & { parseDiagnostics?: readonly ts.Diagnostic[] }).parseDiagnostics?.length);
  const effectBindings = recoveredSyntax ? undefined : effectModule(file);
  let fileNodes = 0;

  const doc = (node: ts.Node) => {
    const range = ts.getLeadingCommentRanges(text, node.getFullStart())?.at(-1);
    if (!range) return undefined;
    const body = text.slice(range.pos, range.end).replace(/^\/\*+|\*+\/$|^\/\/+/g, "").split("\n").map(part => part.replace(/^\s*\*?\s?/, "")).join(" ");
    return clip(body.split(/(?<=\.)\s|@\w+/)[0] ?? "", 160) || undefined;
  };
  const symbol = (name: string, kind: SymbolKind, node: ts.Node, exported: boolean, extra: Partial<SymbolInfo> = {}): SymbolInfo | undefined => {
    if (result.symbols.length >= maxSymbols) { limit(`Only the first ${maxSymbols} symbols were analysed.`); return undefined; }
    if (result.symbols.some(item => item.name === name)) return undefined;
    const body = (node as { body?: ts.Node }).body;
    const head = ts.isVariableDeclaration(node) && node.initializer && isFunctionNode(node.initializer) ? node.initializer.body : body;
    const item: SymbolInfo = { name: name.slice(0, 160), kind, line: line(node), endLine: endLine(node), exported,
      signature: clip(text.slice(node.getStart(file), head && kind !== "class" && kind !== "interface" ? head.getStart(file) : Math.min(node.end, node.getStart(file) + 200)), 200),
      calls: [], facts: [], ...extra };
    const comment = doc(ts.isVariableDeclaration(node) ? node.parent.parent : node);
    if (comment) item.doc = comment;
    result.symbols.push(item);
    return item;
  };

  /** Walks one function body in source order, recording calls and behaviour on `owner`. */
  const receiverClasses = new WeakMap<ts.ClassLikeDeclaration, string>();
  function receiverClass(node: ts.Node) {
    for (let enclosing: ts.Node | undefined = node.parent; enclosing; enclosing = enclosing.parent) {
      if (ts.isArrowFunction(enclosing)) continue;
      if (!ts.isFunctionLike(enclosing) && !ts.isPropertyDeclaration(enclosing) && !ts.isClassLike(enclosing)) continue;
      if (ts.isClassLike(enclosing)) return;
      if ((!ts.isMethodDeclaration(enclosing) && !ts.isAccessor(enclosing) && !ts.isConstructorDeclaration(enclosing) &&
        !ts.isPropertyDeclaration(enclosing)) || !ts.isClassLike(enclosing.parent) ||
        ts.getModifiers(enclosing)?.some(modifier => modifier.kind === ts.SyntaxKind.StaticKeyword)) return;
      return receiverClasses.get(enclosing.parent);
    }
  }

  // Only use a name as origin evidence when the intervening lexical scopes are
  // understood. Patterns and var declarations can shadow imports, even before use.
  const scopeBindings = new WeakMap<ts.Block | ts.SourceFile, Map<string, ts.Declaration>>();
  function declarations(scope: ts.Block | ts.SourceFile) {
    const existing = scopeBindings.get(scope);
    if (existing) return existing;
    const names = new Map<string, ts.Declaration>();
    const add = (name: ts.BindingName, declaration: ts.Declaration) => {
      if (ts.isIdentifier(name)) names.set(name.text, declaration);
      else for (const element of name.elements) if (ts.isBindingElement(element)) add(element.name, element);
    };
    for (const statement of scope.statements) {
      if (ts.isVariableStatement(statement)) for (const declaration of statement.declarationList.declarations) add(declaration.name, declaration);
      if ((ts.isFunctionDeclaration(statement) || ts.isClassDeclaration(statement) || ts.isEnumDeclaration(statement)) && statement.name)
        names.set(statement.name.text, statement);
    }
    scopeBindings.set(scope, names);
    return names;
  }
  function lexicalDeclaration(node: ts.Node, name: string) {
    for (let scope: ts.Node | undefined = node.parent; scope; scope = scope.parent) {
      if (ts.isBlock(scope) || ts.isSourceFile(scope)) {
        const declaration = declarations(scope).get(name);
        if (declaration) return declaration;
      }
      if (ts.isFunctionLike(scope)) {
        const parameter = scope.parameters.find(parameter => !ts.isIdentifier(parameter.name) || parameter.name.text === name);
        if (parameter) return parameter;
      }
      if (ts.isCatchClause(scope) && scope.variableDeclaration) return scope.variableDeclaration;
      if (ts.isForStatement(scope) || ts.isForInStatement(scope) || ts.isForOfStatement(scope)) {
        if (scope.initializer && ts.isVariableDeclarationList(scope.initializer) &&
          scope.initializer.declarations.some(declaration => !ts.isIdentifier(declaration.name) || declaration.name.text === name)) return scope.initializer.declarations[0];
      }
    }
  }
  const bindingAt = (node: ts.Node, name: string) => lexicalDeclaration(node, name) ? undefined : bindings.get(name);
  const stableDeclaration = (declaration: ts.Declaration | undefined): declaration is ts.VariableDeclaration =>
    Boolean(declaration && ts.isVariableDeclaration(declaration) && ts.getCombinedNodeFlags(declaration) & ts.NodeFlags.Const);
  let factoryWrites: Set<ts.Declaration> | undefined;
  let factoryWriteScanLimited = false;
  const activeHandlers = new Set<ts.Node>();
  function stableFactoryBinding(declaration: ts.Declaration, name: string) {
    if (!factoryWrites) {
      factoryWrites = new Set();
      let visits = 0;
      const mark = (node: ts.Node, depth = 0) => {
        if (++visits > maxFileNodes || depth > maxDepth) { factoryWriteScanLimited = true; return; }
        if (ts.isIdentifier(node)) { const target = lexicalDeclaration(node, node.text); if (target) factoryWrites!.add(target); }
        ts.forEachChild(node, child => mark(child, depth + 1));
      };
      const scan = (node: ts.Node, depth = 0) => {
        if (++visits > maxFileNodes || depth > maxDepth) { factoryWriteScanLimited = true; return; }
        if (ts.isBinaryExpression(node) && node.operatorToken.kind >= ts.SyntaxKind.FirstAssignment && node.operatorToken.kind <= ts.SyntaxKind.LastAssignment) mark(node.left);
        if ((ts.isPrefixUnaryExpression(node) || ts.isPostfixUnaryExpression(node)) && [ts.SyntaxKind.PlusPlusToken, ts.SyntaxKind.MinusMinusToken].includes(node.operator)) mark(node.operand);
        if ((ts.isForInStatement(node) || ts.isForOfStatement(node)) && !ts.isVariableDeclarationList(node.initializer)) mark(node.initializer);
        ts.forEachChild(node, child => scan(child, depth + 1));
      };
      scan(file);
      if (factoryWriteScanLimited) limit("Local callback factory binding scan reached its syntax budget.");
    }
    if (factoryWriteScanLimited || factoryWrites.has(declaration)) return false;
    const scope = ts.isFunctionDeclaration(declaration) ? declaration.parent : declaration.parent.parent.parent;
    if (!ts.isBlock(scope) && !ts.isSourceFile(scope)) return false;
    let declarationsWithName = 0;
    for (const statement of scope.statements) {
      if (ts.isVariableStatement(statement)) declarationsWithName += statement.declarationList.declarations
        .filter(item => ts.isIdentifier(item.name) && item.name.text === name).length;
      else if (ts.isFunctionDeclaration(statement) && statement.name?.text === name) declarationsWithName++;
    }
    return declarationsWithName === 1;
  }
  function labelAt(value: ts.Expression | undefined) {
    if (!value) return;
    const expression = unwrap(value);
    if (ts.isStringLiteralLike(expression)) return expression.text.slice(0, 160);
    if (!ts.isIdentifier(expression)) return;
    const declaration = lexicalDeclaration(expression, expression.text);
    if (!stableDeclaration(declaration) || declaration.getStart(file) >= expression.getStart(file)) return;
    const literal = declaration.initializer && unwrap(declaration.initializer);
    return literal && ts.isStringLiteralLike(literal) ? literal.text.slice(0, 160) : undefined;
  }
  function qualifiedOrigin(node: ts.Node, name: ts.EntityName, module: RegExp, members: RegExp) {
    const qualifier = ts.isQualifiedName(name) && ts.isIdentifier(name.left) ? name.left.text : undefined;
    const binding = bindingAt(node, qualifier ?? (ts.isIdentifier(name) ? name.text : ""));
    return Boolean(binding && module.test(binding.specifier) &&
      (qualifier && ts.isQualifiedName(name) ? (binding.imported === "*" || binding.imported === "default") && members.test(name.right.text)
        : members.test(binding.imported)));
  }
  const expressModule = /^express$/;
  function expressRegistration(node: ts.CallExpression, root: string) {
    // A standalone statement in the same block as a const binding gives a
    // source-ordered registration sequence. Branches, aliases and router mounts are separate.
    const statement = node.parent;
    if (!ts.isExpressionStatement(statement) || (!ts.isBlock(statement.parent) && !ts.isSourceFile(statement.parent))) return;
    const declaration = declarations(statement.parent).get(root);
    if (!stableDeclaration(declaration) || declaration.getStart(file) >= node.getStart(file)) return;
    const value = declaration.initializer && unwrap(declaration.initializer);
    const factory = value && ts.isCallExpression(value) && chainOf(value.expression);
    const binding = factory ? bindingAt(value, factory[0]) : undefined;
    const knownFactory = binding?.specifier === "express" && !binding.typeOnly &&
      (factory && (factory.length === 1 && /^(?:default|\*|Router)$/.test(binding.imported) ||
        factory.length === 2 && factory[1] === "Router" && /^(?:default|\*)$/.test(binding.imported)));
    const declaredType = declaration.type && ts.isTypeReferenceNode(declaration.type) &&
      qualifiedOrigin(declaration, declaration.type.typeName, expressModule, /^(?:Application|Express|Router)$/);
    if (knownFactory || declaredType) return { receiver: declaration.getStart(file), site: node.getStart(file) };
  }

  function receiverOrigin(node: ts.Node, name: string, module: RegExp, members: RegExp) {
    const declaration = lexicalDeclaration(node, name);
    if (!declaration || (!ts.isParameter(declaration) && !stableDeclaration(declaration))) return false;
    if (declaration.type && ts.isTypeReferenceNode(declaration.type) && qualifiedOrigin(declaration, declaration.type.typeName, module, members)) return true;
    const initial = stableDeclaration(declaration) && declaration.initializer && unwrap(declaration.initializer);
    return Boolean(initial && ts.isNewExpression(initial) && constructorOrigin(initial, module, members));
  }

  function constructorOrigin(node: ts.NewExpression, module: RegExp, members: RegExp) {
    const chain = chainOf(node.expression);
    const binding = chain && bindingAt(node, chain[0]);
    return Boolean(binding && chain && !binding.typeOnly && module.test(binding.specifier) &&
      (chain.length === 1 && members.test(binding.imported) || chain.length === 2 && binding.imported === "*" && members.test(chain[1])));
  }

  const addEntry = (item: EntryPoint) => {
    if (result.entries.length < 200) result.entries.push(item);
    else limit("Only the first 200 entry points were recorded.");
  };

  function registerServer(node: ts.NewExpression, owner: SymbolInfo) {
    if (!imports(mcpModule) || !constructorOrigin(node, mcpModule, /^(?:McpServer|Server)$/)) return;
    const options = node.arguments?.[0];
    const name = options && ts.isObjectLiteralExpression(options) && options.properties.find(property =>
      ts.isPropertyAssignment(property) && (ts.isIdentifier(property.name) || ts.isStringLiteralLike(property.name)) && property.name.text === "name");
    const literal = name && ts.isPropertyAssignment(name) ? labelAt(name.initializer) : undefined;
    const lineNumber = line(node);
    addEntry({ type: "mcp-server", name: literal ?? `MCP server allocation @${lineNumber}`, symbol: owner.name,
      line: lineNumber, basis: "direct", evidence: "Allocation through the MCP SDK server constructor; transport and activation are separate." });
  }

  function analyzeBody(owner: SymbolInfo, fn: FunctionNode | undefined, body: ts.Node | undefined, fields?: Record<string, string>) {
    if (!body) return;
    const locals = new Map<string, string | undefined>();
    const params: string[] = [];
    const declare = (name: ts.BindingName, type?: string) => {
      if (ts.isIdentifier(name)) locals.set(name.text, type);
      else for (const element of name.elements) if (ts.isBindingElement(element)) declare(element.name);
    };
    for (const param of fn?.parameters ?? []) {
      declare(param.name, typeName(param.type));
      if (ts.isIdentifier(param.name)) params.push(param.name.text);
    }
    if (fn) { owner.params = params.slice(0, 12); owner.async = Boolean(ts.getModifiers(fn as ts.HasModifiers)?.some(mod => mod.kind === ts.SyntaxKind.AsyncKeyword)) || undefined; }
    // Functions declared inside the body are analysed inline as part of `owner`, so calls to them are not separate edges.
    const nested = new Set<string>();
    if (ts.isBlock(body)) for (const statement of body.statements) {
      if (ts.isFunctionDeclaration(statement) && statement.name) nested.add(statement.name.text);
      if (ts.isVariableStatement(statement)) for (const item of statement.declarationList.declarations) {
        if (ts.isIdentifier(item.name) && item.initializer && isFunctionNode(item.initializer)) nested.add(item.name.text);
      }
    }
    let nodes = 0, branches = 0, exits = 0;
    const handled = new Set<ts.Node>();
    let factsAt: WeakMap<ts.Node, Fact[]> | undefined;
    const fact = (type: FactType, node: ts.Node, detail: string, basis: Basis, conditional: boolean, extra: Partial<Fact> = {}) => {
      const at = line(node);
      if (owner.facts.length >= maxFacts) { owner.truncated = true; return; }
      const item = { type, detail: clip(detail, 140), line: at, basis, conditional, ...extra };
      // Keep occurrence identity for conditional outcomes, even when the legacy view deduplicates on a line.
      if (fn && ts.isCallExpression(node)) {
        factsAt ??= new WeakMap();
        const facts = factsAt.get(node);
        if (facts) facts.push(item); else factsAt.set(node, [item]);
      }
      if (!owner.facts.some(item => item.type === type && item.line === at && item.target === extra.target)) owner.facts.push(item);
    };
    const exitOf = (statement: ts.Statement): ts.ThrowStatement | ts.ReturnStatement | undefined => {
      const last = ts.isBlock(statement) ? (statement.statements.length <= 3 ? statement.statements.at(-1) : undefined) : statement;
      return last && (ts.isThrowStatement(last) || ts.isReturnStatement(last)) ? last : undefined;
    };
    const scanSql = (node: ts.Node, conditional: boolean) => {
      const value = literalText(node);
      if (value && value.length >= 6) for (const effect of sqlEffects(value)) {
        fact(effect.type, node, effect.type === "transaction" ? `SQL ${effect.target}` : `SQL ${effect.type === "db-write" ? "writes" : "reads"} ${effect.target}`,
          "direct", conditional, { target: effect.target });
      }
    };
    const call = (node: ts.CallExpression | ts.NewExpression, conditional: boolean) => {
      const chain = chainOf(node.expression);
      const first = node.arguments?.[0];
      if (!chain) {
        // A method on a call result or literal (`a().b()`, `[].map()`) has no declaration to resolve and is not reported;
        // a computed member such as `handlers[kind]()` is real run-time dispatch and is.
        const base = unwrap(node.expression);
        // (only a directly computed callee counts)
        if (ts.isElementAccessExpression(base) && owner.calls.length < maxCalls) owner.calls.push({ chain: clip(node.expression.getText(file), 60), line: line(node), site: node.getStart(file) + 1, conditional, local: true });
        return;
      }
      const root = chain[0], member = chain.length > 1 ? chain.at(-1)! : undefined, name = member ?? root, text = chain.join(".");
      if (chain.length === 1 && nested.has(root)) return;
      const local = locals.has(root);
      const args = (node.arguments ?? []).map(arg => unwrap(arg)).filter(ts.isIdentifier).map(arg => arg.text)
        .filter(arg => !locals.has(arg) && !nested.has(arg) && !isBuiltin(arg) && arg !== "undefined").slice(0, 6);
      const lexicalClass = root === "this" || root === "super" ? receiverClass(node) : undefined;
      const receiver = lexicalClass && root === "this" && chain.length > 2 ? fields?.[chain[1]] : local ? locals.get(root) : undefined;
      const typed = Boolean(receiver);
      // Preserve the boundary even when the local receiver has no recoverable type.
      // The linker uses local:true to prevent binding it to a same-named module declaration.
      if (local && !receiver && chain.length > 1) owner.untyped = (owner.untyped ?? 0) + 1;
      if ((root === "super" || !(isBuiltin(root) && !local)) && owner.calls.length < maxCalls) {
        owner.calls.push({ chain: text, line: line(node), site: node.getStart(file) + 1, conditional, ...(ts.isNewExpression(node) ? { isNew: true } : {}),
          ...(lexicalClass ? { receiverClass: lexicalClass } : {}), ...(receiver ? { type: receiver } : {}),
          ...(local && !receiver ? { local: true } : {}), ...(args.length ? { args } : {}) });
      } else if (owner.calls.length >= maxCalls) owner.truncated = true;
      for (const [index, arg] of (node.arguments ?? []).entries()) {
        const value = unwrap(arg);
        const source = ts.isIdentifier(value) ? value.text : ts.isPropertyAccessExpression(value) ? chainOf(value)?.[0] : undefined;
        if (source && params.includes(source) && !isBuiltin(root) && (owner.flows ??= []).length < 24) {
          owner.flows.push({ param: source, to: `${text}(#${index + 1})`, line: line(node) });
        }
      }
      const source = local ? "" : moduleOf(root);
      const operation = member ?? bindings.get(root)?.imported ?? root;
      if (fsModule.test(source)) fact(fsWrite.test(operation) ? "fs-write" : "fs-read", node, `${text}()`, "direct", conditional);
      else if (networkModule.test(source)) fact("network", node, `${text}() from ${source}`, "direct", conditional);
      else if (processModule.test(source)) fact("process", node, `${text}() from ${source}`, "direct", conditional);
      else if (!local && !source && (text === "fetch" || (ts.isNewExpression(node) && /^(?:WebSocket|EventSource|XMLHttpRequest)$/.test(text)))) fact("network", node, `${text}()`, "direct", conditional);
      else if (member && chain.length >= 2 && !typed && !sqlEffects(literalText(first) ?? "").length && databaseModule.test(source)) {
        const basis: Basis = "derived";
        const target = chain.length >= 3 ? chain.at(-2)! : undefined;
        if (/^\$?transaction$/.test(member)) fact("transaction", node, `${text}()`, basis, conditional);
        else if (ormWrite.test(member)) fact("db-write", node, `${text}()`, basis, conditional, target ? { target } : {});
        else if (ormRead.test(member)) fact("db-read", node, `${text}()`, basis, conditional, target ? { target } : {});
      } else if (member && /^\$?transaction$/.test(member)) fact("transaction", node, `${text}()`, "heuristic", conditional);
      if (member && /^(?:on|once|addEventListener|addListener|subscribe)$/.test(member) && first && ts.isStringLiteralLike(first)) {
        fact("event-listen", node, `${text}("${first.text}")`, "heuristic", conditional, { target: first.text });
      }
      if (member && /^(?:emit|dispatchEvent|publish|dispatch)$/.test(member) && first) {
        const event = ts.isStringLiteralLike(first) ? first.text
          : ts.isNewExpression(first) && first.arguments?.[0] && ts.isStringLiteralLike(first.arguments[0]) ? first.arguments[0].text : undefined;
        if (event) fact("event-emit", node, `${text}("${event}")`, "heuristic", conditional, { target: event });
      }
      if (!isBuiltin(root) || local) {
        if (authCall.test(name) && (authWord.test(name) || /^authori[sz]e|^authenticate/.test(name))) fact("authorization", node, `calls ${text}()`, "heuristic", conditional, { target: name });
        else if (validationCall.test(name) || (member === "parse" && !isBuiltin(root))) fact("validation", node, `calls ${text}()`, "heuristic", conditional, { target: name });
        if (/^(?:retry|withRetry|withBackoff|backoff)/i.test(name)) fact("retry", node, `calls ${text}()`, "heuristic", conditional);
      }
      if (/^use[A-Z]/.test(text) && (owner.hooks ??= []).length < 12 && !owner.hooks.includes(text)) owner.hooks.push(text);
      if ((root === "assert" || root === "expect") && owner.kind === "test") owner.assertions = (owner.assertions ?? 0) + 1;
    };
    const inlineIteration = /^(?:map|forEach|filter|reduce|some|every|find|findIndex|flatMap|sort|transaction|\$transaction|then|catch|finally)$/;
    const visit = (node: ts.Node, conditional: boolean, depth: number) => {
      if (++nodes > maxFunctionNodes || ++fileNodes > maxFileNodes || depth > maxDepth) { owner.truncated = true; return; }
      const each = (child: ts.Node | undefined, cond = conditional) => { if (child) visit(child, cond, depth + 1); };
      if (handled.has(node)) return;
      if (ts.isIfStatement(node)) {
        branches++;
        const exit = node.elseStatement ? undefined : exitOf(node.thenStatement);
        if (exit) {
          const condition = clip(node.expression.getText(file), 110), value = exit.expression ? clip(exit.expression.getText(file), 90) : "";
          const status = /\bstatus\b\D{0,12}(\d{3})\b/.exec(value)?.[1];
          const type: FactType = authWord.test(condition) || status === "401" || status === "403" || /Unauthori[sz]ed|Forbidden|Permission|AccessError|AuthError/.test(value)
            ? "authorization" : /valid|typeof|\.length|isNaN|schema|\.success|required|missing|=== ?(?:null|undefined|"")|^!|instanceof|Number\.is|\.test\(/.test(condition) || /^4\d\d$/.test(status ?? "") ? "validation" : "guard";
          const outcome = ts.isThrowStatement(exit) ? "throw" : "return";
          fact(type, node, `when ${condition}: ${outcome === "throw" ? "throws" : "returns"} ${value || "early"}`, type === "guard" ? "direct" : "heuristic", conditional, { outcome });
          if (ts.isThrowStatement(exit)) handled.add(exit);
          exits++;
        }
        each(node.expression); each(node.thenStatement, true); each(node.elseStatement, true);
        return;
      }
      if (ts.isConditionalExpression(node)) { branches++; each(node.condition); each(node.whenTrue, true); each(node.whenFalse, true); return; }
      if (ts.isBinaryExpression(node)) {
        const operator = node.operatorToken.kind;
        if (operator === ts.SyntaxKind.AmpersandAmpersandToken || operator === ts.SyntaxKind.BarBarToken || operator === ts.SyntaxKind.QuestionQuestionToken) {
          each(node.left); each(node.right, true); return;
        }
        if (operator >= ts.SyntaxKind.FirstAssignment && operator <= ts.SyntaxKind.LastAssignment) {
          const target = chainOf(node.left);
          if (target?.[0] === "this" && target.length === 2) {
            fact("state", node, `assigns this.${target[1]}`, "direct", conditional, { target: target[1] });
            const created = unwrap(node.right);
            if (fields && ts.isNewExpression(created) && ts.isIdentifier(created.expression)) fields[target[1]] ??= created.expression.text;
          } else if (target?.length === 1 && !locals.has(target[0]) && moduleState.has(target[0])) {
            fact("state", node, `assigns module variable ${target[0]}`, "direct", conditional, { target: target[0] });
          }
        }
      }
      if (ts.isSwitchStatement(node)) { branches += node.caseBlock.clauses.length; each(node.expression); for (const clause of node.caseBlock.clauses) each(clause, true); return; }
      if (ts.isForStatement(node) || ts.isWhileStatement(node) || ts.isDoStatement(node) || ts.isForOfStatement(node) || ts.isForInStatement(node)) {
        branches++;
        const header = text.slice(node.getStart(file), node.statement.getStart(file));
        let retries = false;
        const search = (child: ts.Node, budget: { left: number }) => {
          if (retries || budget.left-- <= 0 || ts.isFunctionLike(child)) return;
          if (ts.isTryStatement(child) && child.catchClause) retries = true; else ts.forEachChild(child, next => search(next, budget));
        };
        search(node.statement, { left: 400 });
        const body = node.statement.getText(file).slice(0, 2_000);
        if (retries && !ts.isForOfStatement(node) && !ts.isForInStatement(node) && /\b(?:attempts?|retries|tries)\b/i.test(header) && /\b(?:return|break|backoff|delay|pause|sleep)\b/.test(body)) fact("retry", node, `loop retries around a try block: ${clip(header, 80)}`, "heuristic", conditional);
        ts.forEachChild(node, child => each(child, child === node.statement ? true : conditional));
        return;
      }
      if (ts.isTryStatement(node)) {
        each(node.tryBlock);
        if (node.catchClause) {
          const block = node.catchClause.block;
          const rethrows = block.statements.some(ts.isThrowStatement), returns = block.statements.some(ts.isReturnStatement);
          fact("catch", node.catchClause, !block.statements.length ? "catches and ignores the error" : rethrows ? "catches, then rethrows" : returns ? "catches and returns a fallback" : "catches and handles the error",
            "direct", conditional);
          if (node.catchClause.variableDeclaration) declare(node.catchClause.variableDeclaration.name);
          each(block, true);
        }
        if (node.finallyBlock) {
          const calls = node.finallyBlock.statements.flatMap(statement => ts.isExpressionStatement(statement) && ts.isCallExpression(unwrap(statement.expression))
            ? [chainOf((unwrap(statement.expression) as ts.CallExpression).expression)?.join(".") ?? ""] : []).filter(Boolean);
          const released = calls.filter(call => /(?:^|\.)(?:release|close|dispose|cleanup|disconnect|destroy|unlock|terminate|abort|clearTimeout|clearInterval)[A-Z_\w]*$/.test(call));
          if (released.length) fact("cleanup", node.finallyBlock, `finally block${released.length ? ` calls ${released.slice(0, 4).join(", ")}` : ""}`, "direct", conditional,
            released.length ? { target: released[0] } : {});
          each(node.finallyBlock);
        }
        return;
      }
      if (ts.isThrowStatement(node)) { fact("throw", node, `throws ${node.expression ? clip(node.expression.getText(file), 100) : ""}`, "direct", conditional); exits++; }
      if (ts.isReturnStatement(node) && conditional) exits++;
      if (ts.isVariableDeclaration(node)) {
        const created = node.initializer && unwrap(node.initializer);
        declare(node.name, typeName(node.type) ?? (created && ts.isNewExpression(created) && ts.isIdentifier(created.expression) ? created.expression.text : undefined));
      }
      if (ts.isFunctionDeclaration(node) && node.name) { locals.set(node.name.text, undefined); nested.add(node.name.text); }
      if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.initializer && isFunctionNode(unwrap(node.initializer))) nested.add(node.name.text);
      if (ts.isStringLiteralLike(node) || ts.isTemplateExpression(node)) scanSql(node, conditional);
      if (ts.isJsxElement(node) || ts.isJsxSelfClosingElement(node) || ts.isJsxFragment(node)) owner.jsx = true;
      if (ts.isJsxAttribute(node) && ts.isIdentifier(node.name) && /^on[A-Z]/.test(node.name.text) && node.initializer && ts.isJsxExpression(node.initializer) && node.initializer.expression) {
        const handler = chainOf(node.initializer.expression);
        fact("event-listen", node, `JSX ${node.name.text} handler`, "direct", true, { target: node.name.text });
        if (handler && owner.calls.length < maxCalls) owner.calls.push({ chain: handler.join("."), line: line(node), site: node.getStart(file) + 1, conditional: true, ...(locals.has(handler[0]) ? { local: true } : {}) });
      }
      if (ts.isCallExpression(node) || ts.isNewExpression(node)) {
        if (ts.isCallExpression(node) && register(node, owner, locals)) { each(node.expression); return; }
        if (ts.isNewExpression(node)) registerServer(node, owner);
        call(node, conditional);
        const member = chainOf(node.expression)?.at(-1) ?? "";
        each(node.expression);
        for (const arg of node.arguments ?? []) each(arg, isFunctionNode(arg) && !inlineIteration.test(member) ? true : conditional);
        return;
      }
      if (ts.isFunctionLike(node) && node !== fn) {
        for (const param of node.parameters) declare(param.name, typeName(param.type));
        each((node as FunctionNode).body, true);
        return;
      }
      if (ts.isClassLike(node) || ts.isTypeNode(node)) return;
      ts.forEachChild(node, child => each(child));
    };
    visit(body, false, 0);
    if (branches) owner.branches = branches;
    if (exits) owner.exits = exits;
    if (fn && effectBindings && !owner.truncated) {
      owner.effectProgram = buildEffectProgram(file, fn, owner.name, effectBindings, line);
    }
    if (branches && fn && ts.isBlock(body) && !owner.truncated && !recoveredSyntax && !("asteriskToken" in fn && fn.asteriskToken)) {
      const outcomes = conditionalOutcomes(file, body, line, unwrap, factsAt);
      if (outcomes.some(path => path.conditions.length || path.exit.kind === "unknown")) owner.conditionalOutcomes = outcomes;
    }
    if (owner.truncated) limit(`Analysis of ${owner.name} stopped at its node budget.`);
  }

  /** Recognises route, middleware, tool, command and test registration calls. Returns true when it consumed the call. */
  function register(node: ts.CallExpression, owner: SymbolInfo, locals: Map<string, string | undefined>): boolean {
    const chain = chainOf(node.expression);
    if (!chain) return false;
    const args = node.arguments, member = chain.length > 1 ? chain.at(-1)! : "", root = chain[0];
    const handlerArg = args.at(-1), first = args[0];
    const handlerSymbol = (name: string, kind: SymbolKind, handler = handlerArg) => {
      if (!handler) return undefined;
      const value = unwrap(handler);
      if (ts.isIdentifier(value)) {
        const local = lexicalDeclaration(value, value.text);
        if (!local || local.parent === file || ts.isVariableDeclaration(local) && local.parent.parent.parent === file) return value.text;
        const initializer = stableDeclaration(local) && local.initializer && unwrap(local.initializer);
        if (!initializer || !isFunctionNode(initializer)) return undefined;
        return handlerSymbol(name, kind, initializer);
      }
      if (!isFunctionNode(value)) return undefined;
      if (activeHandlers.has(value)) { limit("Recursive callback registration was not expanded."); return undefined; }
      const id = result.symbols.some(item => item.name === name) ? `${name}@${value.getStart(file)}` : name;
      const created = symbol(id, kind, value, false, { container: owner.name === "<module>" ? undefined : owner.name,
        callableSpan: { start: value.getStart(file) + 1, end: value.end } });
      if (!created) return undefined;
      activeHandlers.add(value);
      try { analyzeBody(created, value, value.body); } finally { activeHandlers.delete(value); }
      const body = value.body;
      const forwarded = body && !ts.isBlock(body) ? body :
        body && body.statements.length === 1 && ts.isReturnStatement(body.statements[0]) ? body.statements[0].expression : undefined;
      const expression = forwarded && unwrap(forwarded);
      if (expression && ts.isCallExpression(expression) && !expression.questionDotToken &&
        expression.arguments.every(arg => ts.isIdentifier(arg)) && created.calls.length === 1) created.forwarding = { line: line(expression) };
      return created.name;
    };
    /** Resolve only a local call whose source directly returns one stable callback.
     * This connects the registered callback body without claiming a runtime binding
     * for arbitrary expressions, imported wrappers, or callbacks selected by branches. */
    const returnedLocalCallback = (call: ts.CallExpression): { factory: string; callback: ts.ArrowFunction | ts.FunctionExpression } | undefined => {
      const callee = chainOf(call.expression);
      if (!callee || callee.length !== 1) return;
      const factoryName = callee[0];
      const declaration = lexicalDeclaration(call, factoryName);
      let factory: ts.FunctionLikeDeclaration | undefined;
      if (declaration && ts.isFunctionDeclaration(declaration) && declaration.body) factory = declaration;
      else if (stableDeclaration(declaration) && declaration.end < call.getStart(file) && declaration.initializer && isFunctionNode(unwrap(declaration.initializer)))
        factory = unwrap(declaration.initializer) as FunctionNode;
      if (!factory?.body || !declaration || !stableFactoryBinding(declaration, factoryName) || factory.asteriskToken ||
        ts.getModifiers(factory)?.some(modifier => modifier.kind === ts.SyntaxKind.AsyncKeyword)) return;

      const returnedValue = (expression: ts.Expression): ts.ArrowFunction | ts.FunctionExpression | undefined => {
        const value = unwrap(expression);
        if (isFunctionNode(value)) return value as ts.ArrowFunction | ts.FunctionExpression;
        if (!ts.isIdentifier(value)) return;
        const binding = lexicalDeclaration(value, value.text);
        if (stableDeclaration(binding) && binding.end < expression.getStart(file) && binding.initializer && isFunctionNode(unwrap(binding.initializer)))
          return unwrap(binding.initializer) as ts.ArrowFunction | ts.FunctionExpression;
      };
      const body = factory.body;
      if (!ts.isBlock(body)) {
        const callback = returnedValue(body as ts.Expression);
        return callback ? { factory: factoryName, callback } : undefined;
      }
      const final = body.statements.at(-1);
      if (!final || !ts.isReturnStatement(final) || !final.expression) return;
      let unsafeEarlierReturn = false;
      let returnVisits = 0;
      const inspectEarlier = (statement: ts.Statement) => {
        const visit = (child: ts.Node, depth = 0) => {
          if (++returnVisits > maxFunctionNodes || depth > maxDepth) { unsafeEarlierReturn = true; limit("Local callback factory return scan reached its syntax budget."); return; }
          if (isFunctionNode(child) || ts.isFunctionDeclaration(child)) return;
          if (ts.isReturnStatement(child)) unsafeEarlierReturn = true;
          ts.forEachChild(child, node => visit(node, depth + 1));
        };
        visit(statement);
      };
      for (const statement of body.statements.slice(0, -1)) inspectEarlier(statement);
      if (unsafeEarlierReturn) return;
      const callback = returnedValue(final.expression);
      return callback ? { factory: factoryName, callback } : undefined;
    };
    const entry = addEntry;
    if (testFile || imports(testModule)) {
      if (/^(?:test|it)$/.test(root) && (chain.length === 1 || /^(?:only|skip|todo|concurrent)$/.test(member)) && first && ts.isStringLiteralLike(first) && handlerArg && isFunctionNode(unwrap(handlerArg))) {
        handlerSymbol(`test: ${first.text}`, "test");
        return true;
      }
      if (/^(?:describe|suite)$/.test(root)) return false;
    }
    const imported = bindings.get(root);
    const binding = imported && !locals.has(root) ? bindingAt(node, root) : undefined;
    const ipcMain = binding?.specifier === "electron" && !binding.typeOnly &&
      (chain.length === 2 && binding.imported === "ipcMain" ||
        chain.length === 3 && chain[1] === "ipcMain" && (binding.imported === "*" || binding.imported === "default"));
    const label = first && (ts.isStringLiteralLike(first) || ts.isIdentifier(first)) ? labelAt(first) : undefined;
    const boundary = (type: EntryType, name: string, evidence: string, handler = handlerArg, basis: Basis = "direct") => {
      const symbol = handlerSymbol(`${type} ${name}`, "handler", handler);
      entry({ type, name, symbol: symbol ?? "", line: line(node), basis, evidence });
      return Boolean(symbol);
    };
    const vscode = binding?.specifier === "vscode" && !binding.typeOnly;
    if (!recoveredSyntax && ipcMain && /^(handle|handleOnce|on|once)$/.test(member) && args.length === 2 && label)
      return boundary("ipc-handler", `${member} ${label}`, "Electron ipcMain import and statically identified channel.");
    if (vscode && (chain.length === 3 && chain[1] === "commands" && binding.imported === "*" || chain.length === 2 && binding.imported === "commands") &&
      /^(?:registerCommand|registerTextEditorCommand)$/.test(member) && args.length >= 2) {
      return boundary("command", label ?? `Computed command @${line(node)}`, "VS Code commands API import. The command identifier may be supplied at runtime.", args[1]);
    }
    if (vscode && chain.length === 3 && binding.imported === "*" && /^(?:window|workspace|languages|debug|tasks|authentication)$/.test(chain[1]) &&
      /^(?:onDid|onWill)[A-Z]/.test(member) && first)
      return boundary("event-listener", `${chain[1]}.${member}`, "Subscription through an imported VS Code API namespace.", first);
    if (member && chain.length === 2 && eventMethod.test(member) && label && (label === "connection" || label === "message") &&
      receiverOrigin(node, root, /^ws$/, /^(?:WebSocket|WebSocketServer|Server|default)$/))
      return boundary("message-handler", label, "Listener on a ws receiver established from a constructor or declared type.", args[1], "derived");
    if (member && chain.length === 2 && eventMethod.test(member) && label &&
      receiverOrigin(node, root, /^(?:node:)?events$/, /^(?:EventEmitter|default)$/))
      return boundary("event-listener", label, "Listener on a Node EventEmitter receiver established from a constructor or declared type.", args[1], "derived");
    if (binding && !binding.typeOnly && /^(?:node:timers|timers|node-cron)$/.test(binding.specifier)) {
      const operation = chain.length === 1 ? binding.imported : chain.length === 2 && /^(?:\*|default)$/.test(binding.imported) ? member : "";
      if (/^(?:setTimeout|setInterval)$/.test(operation) && first)
        return boundary("scheduled-job", `${operation} @${line(node)}`, "Timer scheduled through a Node timers import.", first);
      if (binding.specifier === "node-cron" && operation === "schedule" && label && args[1])
        return boundary("scheduled-job", label, "Schedule and callback supplied to an imported node-cron API.", args[1]);
    }
    if (binding?.specifier === "tsyringe" && binding.imported === "container" && !binding.typeOnly &&
      chain.length === 2 && /^(?:register|registerSingleton|registerInstance)$/.test(member) && first && args[1]) {
      const provider = unwrap(args[1]);
      const property = ts.isObjectLiteralExpression(provider) && provider.properties.find(item => ts.isPropertyAssignment(item) &&
        ts.isIdentifier(item.name) && /^(?:useClass|useFactory|useValue|useToken)$/.test(item.name.text));
      return boundary("service-registration", label ?? chainOf(first)?.join(".") ?? `Service @${line(node)}`,
        "Provider registration on the imported tsyringe container. Registration does not establish which consumers resolve it.",
        property && ts.isPropertyAssignment(property) ? property.initializer : provider);
    }
    const path = [first, args[1]].map(value => labelAt(value) ?? literalText(value)).find(value => value?.startsWith("/"));
    const verbLiteral = [first, args[1]].map(arg => arg && ts.isStringLiteralLike(arg) && httpVerb.test(arg.text) ? arg.text.toUpperCase() : undefined).find(Boolean);
    const framework = imports(httpFramework);
    const express = framework && chain.length === 2 && (httpVerb.test(member) || member === "use") ? expressRegistration(node, root) : undefined;
    const routeCandidate = path !== undefined && args.length >= 2 && handlerArg && ((member && httpVerb.test(member)) || verbLiteral);
    const wrappedHandler = routeCandidate && ts.isCallExpression(unwrap(handlerArg))
      ? returnedLocalCallback(unwrap(handlerArg) as ts.CallExpression) : undefined;
    if (routeCandidate && handlerArg && (isFunctionNode(unwrap(handlerArg)) || ts.isIdentifier(unwrap(handlerArg)) || wrappedHandler)) {
      const verb = verbLiteral ?? member.toUpperCase(), name = `${verb} ${path}`;
      let routeHandler = handlerArg;
      const handlerFactory = wrappedHandler?.factory;
      if (wrappedHandler) routeHandler = wrappedHandler.callback;
      const handler = handlerSymbol(name, "handler", routeHandler);
      if (!handler) return false;
      const middleware = args.slice(0, -1).map(arg => unwrap(arg)).filter(ts.isIdentifier).map(arg => arg.text).slice(0, 6);
      entry({ type: "http-route", name, symbol: handler, line: line(node), basis: framework ? "direct" : "heuristic",
        evidence: handlerFactory
          ? `${chain.join(".")}() registers a callback directly returned by local factory ${handlerFactory}()`
          : framework ? `${chain.join(".")}() with an HTTP framework import` : `${chain.join(".")}() registers a handler for an HTTP method and path literal`,
        ...(handlerFactory ? { handlerFactory } : {}),
        ...(middleware.length ? { middleware } : {}), ...(express && !path.includes("?") ? { express } : {}) });
      return true;
    }
    if (member === "use" && framework && handlerArg && (express || isFunctionNode(unwrap(handlerArg)) || ts.isIdentifier(unwrap(handlerArg)))) {
      const name = `middleware ${literalText(first) ?? ""}@${line(node)}`.replace(" @", "@");
      const handler = handlerSymbol(name, "handler");
      if (handler || express) {
        const namespace = args.length === 1 ? "/" : label;
        const value = unwrap(handlerArg);
        const arity = isFunctionNode(value) ? value.parameters.length : undefined;
        entry({ type: "middleware", name, symbol: handler ?? "", line: line(node), basis: express ? "derived" : "heuristic",
          evidence: express ? "Middleware registration on the same lexically identified Express binding." : "use() call with an HTTP framework import.",
          ...(express ? { express: { ...express, prefix: namespace, errorHandler: arity === undefined ? undefined : arity >= 4 } } : {}) });
        return Boolean(handler);
      }
    }
    if (/^(?:registerTool|tool)$/.test(member) && imports(mcpModule) && first && args.length >= 2) {
      const knownReceiver = chain.length === 2 && receiverOrigin(node, root, mcpModule, /^(?:McpServer|Server)$/);
      if (knownReceiver || label)
        return boundary("mcp-tool", label ?? `Computed MCP tool @${line(node)}`, knownReceiver ?
          "Registration on an MCP SDK receiver identified from a constructor or declared type." : "Tool registration shape in a module importing the MCP SDK. The receiver is open.",
          handlerArg, knownReceiver ? "derived" : "heuristic");
    }
    if (member === "command" && imports(cliModule) && first && ts.isStringLiteralLike(first)) {
      entry({ type: "cli-command", name: first.text.split(" ")[0], symbol: owner.name, line: line(node), basis: "direct", evidence: `${chain.join(".")}() with a CLI framework import` });
    }
    return false;
  }

  const moduleState = new Set<string>();
  const moduleSymbol: SymbolInfo = { name: "<module>", kind: "module", line: 1, endLine: endLine(file), exported: false, signature: "", calls: [], facts: [] };
  const functionSymbol = (name: string, kind: SymbolKind, declaration: ts.Node, fn: FunctionNode, exported: boolean, extra: Partial<SymbolInfo> = {}, fields?: Record<string, string>) => {
    const created = symbol(name, kind, declaration, exported, { ...extra, callableSpan: { start: fn.getStart(file) + 1, end: fn.end } });
    if (created) analyzeBody(created, fn, fn.body, fields);
    return created;
  };
  const classSymbol = (node: ts.ClassLikeDeclaration, name: string, exported: boolean) => {
    const heritage = (token: ts.SyntaxKind) => node.heritageClauses?.filter(clause => clause.token === token)
      .flatMap(clause => clause.types.map(type => chainOf(type.expression)?.at(-1) ?? "")).filter(Boolean);
    const fields: Record<string, string> = {};
    const created = symbol(name, "class", node, exported, { extends: heritage(ts.SyntaxKind.ExtendsKeyword), implements: heritage(ts.SyntaxKind.ImplementsKeyword), members: [], fields });
    if (!created) return;
    receiverClasses.set(node, name);
    for (const member of node.members) {
      if (ts.isPropertyDeclaration(member) && ts.isIdentifier(member.name)) {
        const created = member.initializer && unwrap(member.initializer);
        const type = typeName(member.type) ?? (created && ts.isNewExpression(created) && ts.isIdentifier(created.expression) ? created.expression.text : undefined);
        if (type) fields[member.name.text] = type;
      }
      if (ts.isConstructorDeclaration(member)) for (const param of member.parameters) {
        const type = typeName(param.type);
        if (ts.isIdentifier(param.name) && type && ts.getModifiers(param)?.length) fields[param.name.text] = type;
      }
    }
    for (const member of node.members) {
      if (ts.isConstructorDeclaration(member)) {
        // `this.x = x` in a constructor gives the field its parameter's declared type.
        for (const statement of member.body?.statements ?? []) {
          const assignment = ts.isExpressionStatement(statement) && ts.isBinaryExpression(statement.expression) ? statement.expression : undefined;
          const target = assignment && chainOf(assignment.left), value = assignment && unwrap(assignment.right);
          const param = value && ts.isIdentifier(value) ? member.parameters.find(item => ts.isIdentifier(item.name) && item.name.text === value.text) : undefined;
          if (target?.[0] === "this" && target.length === 2 && param && typeName(param.type)) fields[target[1]] ??= typeName(param.type)!;
        }
        functionSymbol(`${name}.constructor`, "constructor", member, member, false, { container: name }, fields);
      } else if ((ts.isMethodDeclaration(member) || ts.isGetAccessorDeclaration(member) || ts.isSetAccessorDeclaration(member)) && ts.isIdentifier(member.name)) {
        created.members!.push(member.name.text);
        functionSymbol(`${name}.${member.name.text}`, "method", member, member, false, { container: name }, fields);
      } else if (ts.isPropertyDeclaration(member) && ts.isIdentifier(member.name) && member.initializer && isFunctionNode(member.initializer)) {
        created.members!.push(member.name.text);
        functionSymbol(`${name}.${member.name.text}`, "method", member, member.initializer, false, { container: name }, fields);
      }
    }
  };
  const variable = (declaration: ts.VariableDeclaration, exported: boolean) => {
    if (!ts.isIdentifier(declaration.name)) {
      const source = declaration.initializer && unwrap(declaration.initializer);
      const required = source && ts.isCallExpression(source) && ts.isIdentifier(source.expression) && source.expression.text === "require" ? literalText(source.arguments[0]) : undefined;
      if (required && ts.isObjectBindingPattern(declaration.name)) for (const element of declaration.name.elements) {
        if (ts.isIdentifier(element.name)) bind({ local: element.name.text, specifier: required, imported: element.propertyName && ts.isIdentifier(element.propertyName) ? element.propertyName.text : element.name.text });
      }
      return;
    }
    const name = declaration.name.text, value = declaration.initializer && unwrap(declaration.initializer);
    if (value && ts.isCallExpression(value) && ts.isIdentifier(value.expression) && value.expression.text === "require" && literalText(value.arguments[0])) {
      bind({ local: name, specifier: literalText(value.arguments[0])!, imported: "*" });
      return;
    }
    if (value && isFunctionNode(value)) { functionSymbol(name, "function", declaration, value, exported); return; }
    if (value && ts.isClassExpression(value)) { classSymbol(value, name, exported); return; }
    const type = typeName(declaration.type) ?? (value && ts.isNewExpression(value) && ts.isIdentifier(value.expression) ? value.expression.text : undefined);
    const alias = stableDeclaration(declaration) && value && ts.isIdentifier(value) ? value.text : undefined;
    const created = symbol(name, "variable", declaration, exported, { ...(type ? { type } : {}), ...(alias ? { alias } : {}) });
    if ((ts.getCombinedNodeFlags(declaration) & ts.NodeFlags.Const) === 0) moduleState.add(name);
    if (created && value && ts.isObjectLiteralExpression(value)) {
      created.members = [];
      for (const property of value.properties) {
        if (!property.name || !ts.isIdentifier(property.name)) continue;
        const fn = ts.isMethodDeclaration(property) ? property : ts.isPropertyAssignment(property) && isFunctionNode(unwrap(property.initializer)) ? unwrap(property.initializer) as FunctionNode : undefined;
        if (fn) { created.members.push(property.name.text); functionSymbol(`${name}.${property.name.text}`, "method", property, fn, false, { container: name }); }
      }
    } else if (value) analyzeBody(moduleSymbol, undefined, value);
  };

  try {
    for (const statement of file.statements) {
      if (ts.isImportDeclaration(statement) && ts.isStringLiteralLike(statement.moduleSpecifier)) {
        const specifier = statement.moduleSpecifier.text, clause = statement.importClause;
        const typeOnly = clause?.isTypeOnly || undefined;
        if (clause?.name) bind({ local: clause.name.text, specifier, imported: "default", typeOnly });
        if (clause?.namedBindings && ts.isNamespaceImport(clause.namedBindings)) bind({ local: clause.namedBindings.name.text, specifier, imported: "*", typeOnly });
        if (clause?.namedBindings && ts.isNamedImports(clause.namedBindings)) for (const element of clause.namedBindings.elements) {
          bind({ local: element.name.text, specifier, imported: (element.propertyName ?? element.name).text, typeOnly: typeOnly || element.isTypeOnly || undefined });
        }
      } else if (ts.isExportDeclaration(statement)) {
        const specifier = statement.moduleSpecifier && ts.isStringLiteralLike(statement.moduleSpecifier) ? statement.moduleSpecifier.text : undefined;
        if (!statement.exportClause && specifier) result.exports.push({ exported: "*", specifier });
        else if (statement.exportClause && ts.isNamespaceExport(statement.exportClause) && specifier) result.exports.push({ exported: statement.exportClause.name.text, specifier, imported: "*" });
        else if (statement.exportClause && ts.isNamedExports(statement.exportClause)) for (const element of statement.exportClause.elements) {
          const original = (element.propertyName ?? element.name).text;
          result.exports.push(specifier ? { exported: element.name.text, specifier, imported: original } : { exported: element.name.text, local: original });
        }
      } else if (ts.isExportAssignment(statement)) {
        const value = unwrap(statement.expression);
        if (ts.isIdentifier(value)) result.exports.push({ exported: "default", local: value.text });
        else if (isFunctionNode(value)) { functionSymbol("default", "function", statement, value, true); result.exports.push({ exported: "default", local: "default" }); }
        else analyzeBody(moduleSymbol, undefined, value);
      } else if (ts.isFunctionDeclaration(statement)) {
        const isDefault = Boolean(ts.getModifiers(statement)?.some(mod => mod.kind === ts.SyntaxKind.DefaultKeyword));
        const name = statement.name?.text ?? "default";
        functionSymbol(name, "function", statement, statement, exportedNode(statement));
        const context = statement.parameters[0]?.type;
        if (name === "activate" && statement.body && exportedNode(statement) && context && ts.isTypeReferenceNode(context) &&
          qualifiedOrigin(context, context.typeName, /^vscode$/, /^ExtensionContext$/))
          addEntry({ type: "extension-lifecycle", name, symbol: name, line: line(statement), basis: "derived",
            evidence: "Exported activation function with an imported VS Code ExtensionContext. Manifest hosting is unverified." });
        if (isDefault) result.exports.push({ exported: "default", local: name });
      } else if (ts.isClassDeclaration(statement)) {
        const name = statement.name?.text ?? "default";
        classSymbol(statement, name, exportedNode(statement));
        if (ts.getModifiers(statement)?.some(mod => mod.kind === ts.SyntaxKind.DefaultKeyword)) result.exports.push({ exported: "default", local: name });
      } else if (ts.isInterfaceDeclaration(statement)) {
        symbol(statement.name.text, "interface", statement, exportedNode(statement), {
          extends: statement.heritageClauses?.flatMap(clause => clause.types.map(type => chainOf(type.expression)?.at(-1) ?? "")).filter(Boolean),
          members: statement.members.flatMap(member => member.name && ts.isIdentifier(member.name) ? [member.name.text] : []).slice(0, 40) });
      } else if (ts.isTypeAliasDeclaration(statement)) symbol(statement.name.text, "type", statement, exportedNode(statement));
      else if (ts.isEnumDeclaration(statement)) symbol(statement.name.text, "enum", statement, exportedNode(statement));
      else if (ts.isVariableStatement(statement)) for (const declaration of statement.declarationList.declarations) variable(declaration, exportedNode(statement));
      else if (ts.isExpressionStatement(statement)) {
        // CommonJS exports: `module.exports = { a, b }`, `module.exports = name` and `exports.name = value`.
        const assignment = ts.isBinaryExpression(statement.expression) && statement.expression.operatorToken.kind === ts.SyntaxKind.EqualsToken ? statement.expression : undefined;
        const target = assignment && chainOf(assignment.left)?.join("."), value = assignment && unwrap(assignment.right);
        if (target === "module.exports" && value && ts.isObjectLiteralExpression(value)) {
          for (const property of value.properties) if (property.name && ts.isIdentifier(property.name)) {
            result.exports.push({ exported: property.name.text, local: ts.isPropertyAssignment(property) && ts.isIdentifier(property.initializer) ? property.initializer.text : property.name.text });
          }
        } else if (target === "module.exports" && value && ts.isIdentifier(value)) result.exports.push({ exported: "default", local: value.text });
        else if (target && /^(?:module\.)?exports\.\w+$/.test(target) && value && ts.isIdentifier(value)) result.exports.push({ exported: target.split(".").at(-1)!, local: value.text });
        analyzeBody(moduleSymbol, undefined, statement);
      } else if (!ts.isEmptyStatement(statement) && !ts.isModuleDeclaration(statement)) analyzeBody(moduleSymbol, undefined, statement);
    }
  } catch (error) {
    limit(error instanceof RangeError ? "Nesting exceeded the analysis depth." : "Analysis stopped on unexpected syntax.");
  }
  if (fileNodes > maxFileNodes) limit("The file exceeded the node budget; later declarations were analysed without their bodies.");
  if (/\bimport\s*\(/.test(text)) limit("Dynamic import() targets are not resolved.");
  if (moduleSymbol.calls.length || moduleSymbol.facts.length) result.symbols.push(moduleSymbol);
  for (const item of result.symbols) if (item.exported && !result.exports.some(entry => entry.exported === item.name)) result.exports.push({ exported: item.name, local: item.name });
  const deactivate = result.symbols.find(item => item.name === "deactivate" && item.kind === "function" && item.exported);
  if (deactivate && result.entries.some(entry => entry.type === "extension-lifecycle"))
    addEntry({ type: "extension-lifecycle", name: deactivate.name, symbol: deactivate.name, line: deactivate.line, basis: "derived",
      evidence: "Exported deactivation alongside a typed VS Code activation function. Manifest hosting is unverified." });

  // Framework conventions that are visible from this file alone. Next.js entries are confirmed against the manifest later.
  const appRoute = /(?:^|\/)app\/(.*?)\/?route\.[cm]?[jt]sx?$/.exec(path), appPage = /(?:^|\/)app\/(.*?)\/?page\.[jt]sx?$/.exec(path);
  const routePath = (value: string) => `/${value.split("/").filter(part => part && !/^\(.*\)$/.test(part)).join("/")}`;
  for (const item of result.symbols) {
    if (appRoute && item.exported && /^(?:GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS)$/.test(item.name)) {
      result.entries.push({ type: "next-route", name: `${item.name} ${routePath(appRoute[1])}`, symbol: item.name, line: item.line, basis: "derived", evidence: "App Router route file exporting an HTTP method" });
    }
    if (appPage && result.exports.some(entry => entry.exported === "default" && entry.local === item.name) && item.kind === "function") {
      result.entries.push({ type: "next-page", name: `page ${routePath(appPage[1])}`, symbol: item.name, line: item.line, basis: "derived", evidence: "App Router page file with a default export" });
    }
    if (item.kind === "function" && item.jsx && /^[A-Z]/.test(item.name) && item.facts.some(fact => fact.type === "event-listen" && fact.basis === "direct") && result.entries.length < 200) {
      result.entries.push({ type: "ui-component", name: item.name, symbol: item.name, line: item.line, basis: "direct", evidence: "Function returning JSX with event handler attributes" });
    }
  }
  const directive = file.statements[0];
  if (directive && ts.isExpressionStatement(directive) && ts.isStringLiteral(directive.expression) && directive.expression.text === "use server") {
    for (const item of result.symbols) if (item.exported && item.async && item.kind === "function") {
      result.entries.push({ type: "server-action", name: item.name, symbol: item.name, line: item.line, basis: "direct", evidence: "Exported async function in a \"use server\" module" });
    }
  }
  // Hand-written command dispatch: a file that reads process.argv and compares a command variable with literals.
  if (/\bprocess\.argv\b|\bparseArgs\s*\(/.test(text) && !imports(cliModule)) {
    const seen = new Set<string>();
    for (const match of text.matchAll(/\b(?:command|cmd|subcommand|action)\s*===?\s*"([a-z][\w:-]{1,40})"|\bcase\s+"([a-z][\w:-]{1,40})"\s*:/g)) {
      const name = match[1] ?? match[2];
      if (seen.has(name) || seen.size >= 80) continue;
      seen.add(name);
      const at = file.getLineAndCharacterOfPosition(match.index).line + 1;
      const owner = result.symbols.find(item => item.kind !== "module" && item.line <= at && item.endLine >= at)?.name ?? "<module>";
      result.entries.push({ type: "cli-command", name, symbol: owner, line: at, basis: "heuristic", evidence: "Command name compared with a literal in a file that reads process arguments" });
    }
  }
  return result;
}
