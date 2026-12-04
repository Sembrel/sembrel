import { createHash } from "node:crypto";
import { posix } from "node:path";
import ts from "typescript";
import type { GitFile } from "./git.ts";
import type { Finding, Kind } from "./model.ts";

/** Import path aliases declared by a tsconfig.json or jsconfig.json (compilerOptions.baseUrl and paths). */
export interface ProjectConfig { baseUrl?: string; paths?: Record<string, string[]>; extends?: string }

export interface IndexedFile extends GitFile {
  findings: Finding[];
  /** Module specifiers as written: relative ones, and non-relative ones that a path alias may resolve. */
  imports: string[];
  printedCode?: string;
  extractor?: number;
  config?: ProjectConfig;
}

/** Bump when extraction output changes so existing repositories re-extract on their next sync. */
export const extractorVersion = 6;

/** JSON with comments and trailing commas, as tsconfig allows. Returns undefined when it still is not JSON. */
function parseConfig(text: string): ProjectConfig | undefined {
  let out = "", inString = false;
  for (let i = 0; i < text.length; i++) {
    const char = text[i];
    if (inString) { out += char; if (char === "\\") out += text[++i] ?? ""; else if (char === "\"") inString = false; continue; }
    if (char === "\"") { inString = true; out += char; continue; }
    if (char === "/" && text[i + 1] === "/") { while (i < text.length && text[i] !== "\n") i++; out += "\n"; continue; }
    if (char === "/" && text[i + 1] === "*") { i += 2; while (i < text.length && !(text[i] === "*" && text[i + 1] === "/")) i++; i++; continue; }
    out += char;
  }
  try {
    const json = JSON.parse(out.replace(/,(\s*[}\]])/g, "$1"));
    const options = json?.compilerOptions ?? {};
    const config: ProjectConfig = {};
    if (typeof options.baseUrl === "string") config.baseUrl = options.baseUrl.slice(0, 300);
    if (options.paths && typeof options.paths === "object") {
      config.paths = Object.fromEntries(Object.entries(options.paths as Record<string, unknown>).slice(0, 200)
        .filter((entry): entry is [string, string[]] => Array.isArray(entry[1]) && entry[1].every(target => typeof target === "string"))
        .map(([pattern, targets]) => [pattern.slice(0, 300), targets.slice(0, 10).map(target => target.slice(0, 300))]));
    }
    if (typeof json?.extends === "string" && json.extends.startsWith(".")) config.extends = json.extends.slice(0, 300);
    return config;
  } catch {
    return undefined;
  }
}

const methods = new Set(["GET", "POST", "PUT", "PATCH", "DELETE", "HEAD", "OPTIONS"]);
const code = /\.[cm]?[jt]sx?$/i;
const testFile = /(?:^|\/)(?:tests?|__tests__)\/|\.(?:test|spec)\.[^.]+$/i;
const dependencies = ["next", "react", "express", "fastify", "@nestjs/core", "vue", "svelte", "prisma",
  "@prisma/client", "drizzle-orm", "next-auth", "@auth/core", "passport", "@modelcontextprotocol/sdk"];
const printer = ts.createPrinter({ newLine: ts.NewLineKind.LineFeed });

function digest(value: string) {
  return createHash("sha256").update(value).digest("hex").slice(0, 24);
}

function responseStatuses(body: ts.Node) {
  const results = new Set<number>();
  function visit(node: ts.Node) {
    if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression) &&
      (node.expression.name.text === "json" || node.expression.name.text === "redirect") &&
      ts.isIdentifier(node.expression.expression) && /^(?:NextResponse|Response)$/.test(node.expression.expression.text)) {
      const options = node.arguments[1];
      if (options && ts.isObjectLiteralExpression(options)) {
        for (const property of options.properties) {
          if (ts.isPropertyAssignment(property) && (ts.isIdentifier(property.name) || ts.isStringLiteral(property.name)) &&
            property.name.text === "status" && ts.isNumericLiteral(property.initializer)) {
            const status = Number(property.initializer.text);
            if (status >= 100 && status <= 599) results.add(status);
          }
        }
      }
    }
    ts.forEachChild(node, visit);
  }
  visit(body);
  const statuses = [...results].sort((a, b) => a - b);
  return statuses.length ? ` Explicit response statuses in the handler: ${statuses.join(", ")}.` : "";
}

export function entityId(workspace: string, key: string) {
  return digest(`${workspace}:${key}`);
}

export function extract(file: GitFile, text: string | undefined, commit: string | null, snapshot?: string): IndexedFile {
  const findings: Finding[] = [];
  const imports = new Set<string>();
  let printedCode: string | undefined;
  function add(key: string, kind: Kind, name: string, observed: string, line: number) {
    if (findings.some(finding => finding.key === key)) return;
    findings.push({ key, kind, name, observed, sources: [{ path: file.path, line, blob: file.blob, commit, ...(snapshot ? { snapshot } : {}) }] });
  }

  if (text === undefined) return { ...file, findings, imports: [], extractor: extractorVersion };
  const path = file.path;
  if (/(?:^|\/)(?:tsconfig(?:\.[\w-]+)?|jsconfig)\.json$/i.test(path)) {
    return { ...file, findings, imports: [], extractor: extractorVersion, config: parseConfig(text) };
  }
  if (/(^|\/)package\.json$/.test(path)) {
    try {
      const pkg = JSON.parse(text);
      const listed = dependencies.filter(name =>
        Object.hasOwn(pkg?.dependencies ?? {}, name) || Object.hasOwn(pkg?.devDependencies ?? {}, name));
      const name = typeof pkg?.name === "string" && /^[\w@./-]{1,120}$/.test(pkg.name) ? pkg.name : posix.dirname(path);
      add(`package:${path}`, "system", name === "." ? "Application package" : name,
        `Package manifest${listed.length ? ` declares ${listed.join(", ")}` : " defines a package"}.`, 1);
    } catch {
      // Invalid JSON does not establish a package.
    }
  } else if (path.endsWith(".md")) {
    const isDecision = /(?:^|\/)(?:adr|adrs|decisions)\//i.test(path);
    const isReadme = /(?:^|\/)readme\.md$/i.test(path);
    if (isDecision || isReadme) {
      const lines = text.split(/\r?\n/);
      const index = lines.findIndex(line => /^#\s+\S/.test(line));
      const title = index < 0 ? posix.basename(path, ".md") : lines[index].replace(/^#\s+/, "").trim().slice(0, 130);
      // Quote the first paragraph so the record is searchable; it remains repository evidence, not approved intent.
      const paragraph = lines.slice(index + 1).join("\n").split(/\n\s*\n/).map(block => block.replace(/\s+/g, " ").trim())
        .find(block => block && !block.startsWith("#") && !block.startsWith("```"))?.slice(0, 280);
      add(`doc:${path}`, isDecision ? "decision" : "system", title,
        `${isDecision ? "Decision record" : "README"}${paragraph ? `: â€œ${paragraph}${paragraph.length === 280 ? "â€¦" : ""}â€` : " with no summary paragraph."}`,
        Math.max(1, index + 1));
    }
  } else if (/\.(prisma|sql)$/.test(path)) {
    // Match line by line: a multiline pattern with leading \s* is quadratic on whitespace-heavy files.
    const pattern = path.endsWith(".prisma")
      ? /^[ \t]*model[ \t]+([A-Za-z_]\w*)[ \t]*\{/
      : /^[ \t]*CREATE[ \t]+TABLE[ \t]+(?:IF[ \t]+NOT[ \t]+EXISTS[ \t]+)?["`]?([A-Za-z_]\w*)/i;
    text.split("\n").forEach((line, index) => {
      const match = pattern.exec(line);
      if (match) add(`data:${path}:${match[1]}`, "system", match[1], `${path.endsWith(".prisma") ? "Prisma model" : "SQL table"} declaration.`, index + 1);
    });
  } else if (code.test(path)) {
    const source = ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true);
    printedCode = digest(printer.printFile(source));
    const lineOf = (node: ts.Node) => source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1;
    const exports = new Map<string, ts.Node>();
    const isModuleExports = (node: ts.Node) => ts.isPropertyAccessExpression(node) && ts.isIdentifier(node.expression) &&
      node.expression.text === "module" && node.name.text === "exports";
    for (const node of source.statements) {
      // Non-relative specifiers are kept too: a path alias (for example "@/lib/db") may map them to a file here.
      if ((ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) && node.moduleSpecifier &&
        ts.isStringLiteral(node.moduleSpecifier) && importable(node.moduleSpecifier.text)) imports.add(node.moduleSpecifier.text);
      if (ts.isVariableStatement(node)) {
        for (const declaration of node.declarationList.declarations) {
          const call = declaration.initializer;
          if (!call || !ts.isCallExpression(call) || !ts.isIdentifier(call.expression) || call.expression.text !== "require") continue;
          const argument = call.arguments[0];
          if (argument && ts.isStringLiteral(argument) && importable(argument.text)) imports.add(argument.text);
        }
      }
      if (ts.isExpressionStatement(node) && ts.isBinaryExpression(node.expression) &&
        node.expression.operatorToken.kind === ts.SyntaxKind.EqualsToken) {
        const { left, right } = node.expression;
        if (isModuleExports(left)) {
          if (ts.isObjectLiteralExpression(right)) {
            for (const entry of right.properties) {
              if (entry.name && (ts.isIdentifier(entry.name) || ts.isStringLiteral(entry.name))) exports.set(entry.name.text, entry);
            }
          } else if (ts.isIdentifier(right)) exports.set(right.text, node);
        } else if (ts.isPropertyAccessExpression(left) && (isModuleExports(left.expression) ||
          (ts.isIdentifier(left.expression) && left.expression.text === "exports"))) {
          exports.set(left.name.text, node);
        }
      }
      if (!ts.canHaveModifiers(node) || !ts.getModifiers(node)?.some(mod => mod.kind === ts.SyntaxKind.ExportKeyword)) continue;
      if (ts.isVariableStatement(node)) {
        for (const declaration of node.declarationList.declarations) {
          if (ts.isIdentifier(declaration.name)) exports.set(declaration.name.text, declaration);
        }
      } else if ((ts.isFunctionDeclaration(node) || ts.isClassDeclaration(node)) && node.name) {
        exports.set(node.name.text, node);
      }
    }
    const app = /(?:^|\/)app\/(?:(.*)\/)?(page|route)\.[cm]?[jt]sx?$/.exec(path);
    const pages = /(?:^|\/)pages\/(.+)\.[cm]?[jt]sx?$/.exec(path);
    if (app) {
      const parts = (app[1] ?? "").split("/").filter(Boolean);
      if (!parts.some(part => part.startsWith("_") || /^\(\.\.?\)/.test(part) || part.startsWith("(...)"))) {
        const route = `/${parts.filter(part => !part.startsWith("(") && !part.startsWith("@")).join("/")}`;
        if (app[2] === "page") add(`page:${path}`, "feature", route, `App Router page at ${route}.`, 1);
        for (const [method, node] of exports) {
          if (app[2] === "route" && methods.has(method)) {
            add(`api:${path}:${method}`, "feature", `${method} ${route}`,
              `Exports a ${method} handler for ${route}.${responseStatuses(node)}`, lineOf(node));
          }
        }
      }
    } else if (pages && !/(?:^|\/)_/.test(pages[1])) {
      const route = `/${pages[1].replace(/(?:^|\/)index$/, "")}`;
      add(`page:${path}`, "feature", route, `Pages Router ${route.startsWith("/api/") ? "API entry" : "page"} at ${route}.`, 1);
    }

    for (const node of source.statements) {
      if (!ts.isExpressionStatement(node) || !ts.isCallExpression(node.expression)) continue;
      const call = node.expression;
      if (!ts.isPropertyAccessExpression(call.expression) || !call.arguments.length ||
        !ts.isIdentifier(call.expression.expression) || !/^(app|router|server|fastify)$/i.test(call.expression.expression.text) ||
        !ts.isStringLiteral(call.arguments[0]) || !call.arguments[0].text.startsWith("/")) continue;
      const method = call.expression.name.text.toUpperCase();
      if (!methods.has(method)) continue;
      const route = call.arguments[0].text.slice(0, 200);
      add(`api:${path}:${method}:${route}`, "feature", `${method} ${route}`,
        `A router-like object registers a ${method} handler for ${route}; mount prefixes and middleware are not verified.`, lineOf(node));
    }

    if (testFile.test(path)) {
      const calls = new Set(["test", "it", "describe"]);
      const test = source.statements.find(node => ts.isExpressionStatement(node) && ts.isCallExpression(node.expression) &&
        ts.isIdentifier(node.expression.expression) && calls.has(node.expression.expression.text) &&
        node.expression.arguments.length > 0 && ts.isStringLiteralLike(node.expression.arguments[0]));
      if (test) add(`test:${path}`, "system", `${posix.basename(path)} tests`, "File declares a test or test suite.",
        lineOf(test));
    } else if (!findings.length && exports.size) {
      const names = [...exports.keys()];
      const display = posix.basename(path).replace(code, "");
      const area = posix.basename(posix.dirname(path));
      add(`module:${path}`, "system", display === "index" && area !== "." ? area : display,
        `Exports ${names.slice(0, 40).join(", ")}${names.length > 40 ? ` and ${names.length - 40} more` : ""}.`, lineOf(exports.values().next().value!));
    }
  }
  if (snapshot && !findings.length) add(`file:${path}`, "system", posix.basename(path),
    `Indexed source file in ${posix.dirname(path) === "." ? "the project root" : posix.dirname(path)}.`, 1);
  return { ...file, findings, imports: [...imports], printedCode, extractor: extractorVersion };
}

const importable = (specifier: string) => specifier.length <= 300 && !/^(?:node:|[a-z]+:\/\/|data:)/i.test(specifier);

/**
 * Resolves each file's imports to indexed files: relative specifiers against the importing file, non-relative ones
 * through the path aliases (compilerOptions.paths, then baseUrl) of the nearest tsconfig.json or jsconfig.json that
 * contains the file. A specifier nothing resolves (an npm package, or a file outside the index) adds no link.
 */
export type DependencyFile = Pick<IndexedFile, "path" | "imports" | "config"> & { findings: Pick<Finding, "key">[] };

const extensions = [".ts", ".tsx", ".js", ".jsx", ".mts", ".cts", ".mjs", ".cjs"];

/**
 * Import resolution against a set of indexed paths. `has` answers whether a path is indexed, so callers can resolve
 * against an in-memory manifest or an indexed database table without loading every file. Only config files
 * (tsconfig/jsconfig with parsed compiler options) are needed up front.
 */
export function importResolver(configFiles: DependencyFile[], has: (path: string) => boolean) {
  const byPath = new Map(configFiles.map(file => [file.path, file]));
  const lookup = (base: string) => [base, ...extensions.map(ext => `${base}${ext}`),
    ...extensions.map(ext => `${base.replace(/\.[cm]?jsx?$/, "")}${ext}`),
    ...extensions.map(ext => `${base}/index${ext}`)].find(has);
  // Effective alias settings per config file, following relative `extends` inside the repository.
  const configs = configFiles.filter(file => file.config).map(file => {
    let paths: Record<string, string[]> | undefined, baseUrl: string | undefined, pathsDir = "", baseDir = "";
    let current: DependencyFile | undefined = file;
    for (let hops = 0; current?.config && hops < 8; hops++) {
      const dir = posix.dirname(current.path) === "." ? "" : posix.dirname(current.path);
      if (!paths && current.config.paths) { paths = current.config.paths; pathsDir = dir; }
      if (baseUrl === undefined && current.config.baseUrl !== undefined) { baseUrl = current.config.baseUrl; baseDir = dir; }
      const parent: string | undefined = current.config.extends;
      if (!parent) break;
      const target = posix.normalize(posix.join(dir, parent));
      current = byPath.get(target) ?? byPath.get(`${target}.json`);
    }
    // Paths resolve against baseUrl when one is set, otherwise against the config that declares them.
    const root = baseUrl !== undefined ? posix.normalize(posix.join(baseDir, baseUrl)) : pathsDir;
    const scope = posix.dirname(file.path) === "." ? "" : posix.dirname(file.path);
    const primary = /(?:^|\/)(?:tsconfig|jsconfig)\.json$/i.test(file.path) ? 0 : 1;
    // Exact aliases take precedence; wildcard aliases use the longest matching prefix.
    const aliases = Object.entries(paths ?? {}).sort(([a], [b]) =>
      Number(a.includes("*")) - Number(b.includes("*")) || b.indexOf("*") - a.indexOf("*"));
    return { scope, primary, root: root === "." ? "" : root, aliases, baseUrl: baseUrl !== undefined };
  })
    .sort((a, b) => b.scope.length - a.scope.length || a.primary - b.primary);
  const byScope = new Map(configs.toReversed().map(config => [config.scope || ".", config]));
  const configFor = (path: string) => {
    let dir = posix.dirname(path);
    while (dir !== ".") {
      const config = byScope.get(dir);
      if (config) return config;
      dir = posix.dirname(dir);
    }
    return byScope.get(".");
  };
  const resolveAlias = (path: string, specifier: string) => {
    const config = configFor(path);
    if (!config) return undefined;
    for (const [pattern, targets] of config.aliases) {
      const star = pattern.indexOf("*");
      const matched = star < 0 ? (specifier === pattern ? "" : undefined)
        : specifier.startsWith(pattern.slice(0, star)) && specifier.endsWith(pattern.slice(star + 1)) && specifier.length >= pattern.length - 1
          ? specifier.slice(star, specifier.length - (pattern.length - star - 1)) : undefined;
      if (matched === undefined) continue;
      for (const target of targets) {
        const found = lookup(posix.normalize(posix.join(config.root, target.replace("*", matched))));
        if (found) return found;
      }
      break;
    }
    return config.baseUrl ? lookup(posix.normalize(posix.join(config.root, specifier))) : undefined;
  };
  /** The indexed path a specifier in `path` refers to, or undefined. Never the importing file itself. */
  return (path: string, specifier: string) => {
    const target = specifier.startsWith(".") ? lookup(posix.normalize(posix.join(posix.dirname(path), specifier))) : resolveAlias(path, specifier);
    return target === path ? undefined : target;
  };
}

/**
 * Invalidation keys for import resolution. A specifier can only resolve to a file whose stem matches the specifier's
 * last segment (before its first dot), or to an index file inside a directory of that name. Exact path aliases are
 * the exception, so their keys are added by `aliasStems`. `specifierStemSql` must stay identical to `specifierStem`.
 */
export function specifierStem(specifier: string) {
  const segment = specifier.slice(specifier.lastIndexOf("/") + 1), dot = segment.indexOf(".");
  return dot === 0 || !segment ? "index" : dot > 0 ? segment.slice(0, dot) : segment;
}
export const specifierStemSql = (value: string) => {
  const seg = `replace(${value}, rtrim(${value}, replace(${value}, '/', '')), '')`;
  return `(CASE WHEN ${seg}='' OR instr(${seg},'.')=1 THEN 'index' WHEN instr(${seg},'.')>1 THEN substr(${seg},1,instr(${seg},'.')-1) ELSE ${seg} END)`;
};
export function fileStems(path: string) {
  const parts = path.split("/"), stem = specifierStem(parts.at(-1)!);
  return stem === "index" && parts.length > 1 ? [stem, parts.at(-2)!] : [stem];
}
/**
 * Specifier keys for exact (non-wildcard) aliases whose targets could name a file with one of these stems. Returns
 * null when a wildcard target appends path segments (for example `src/<name>/main`), because the stem rule cannot bound those.
 */
export function aliasStems(configFiles: DependencyFile[], stems: string[]) {
  const keys = new Set<string>();
  for (const file of configFiles) {
    for (const [pattern, targets] of Object.entries(file.config?.paths ?? {})) {
      if (targets.some(target => target.slice(target.indexOf("*") + 1).includes("/") && target.includes("*"))) return null;
      if (!pattern.includes("*") && targets.some(target => fileStems(target).some(stem => stems.includes(stem)))) keys.add(specifierStem(pattern));
    }
  }
  return [...keys];
}

export const isConfigPath = (path: string) => /(?:^|\/)(?:tsconfig(?:\.[\w-]+)?|jsconfig)\.json$/i.test(path);

/** Relationships one resolved import produces: every finding in the importer to every finding in the target. */
export function* importEdges(from: Pick<DependencyFile, "findings">, to: Pick<DependencyFile, "findings">) {
  for (const source of from.findings) {
    for (const target of to.findings) {
      yield { from: source.key, to: target.key, label: source.key.startsWith("test:") ? "tests (imports)" : "imports" };
    }
  }
}

/** Every resolved (importer, target) pair in a complete manifest. */
export function* resolvedImports(files: DependencyFile[]) {
  const byPath = new Map(files.map(file => [file.path, file]));
  const resolve = importResolver(files.filter(file => file.config), path => byPath.has(path));
  for (const file of files) {
    const seen = new Set<string>();
    for (const specifier of file.imports) {
      const target = resolve(file.path, specifier);
      if (!target || seen.has(target)) continue;
      seen.add(target);
      yield [file, byPath.get(target)!] as const;
    }
  }
}

export function* dependencyEdges(files: DependencyFile[]) {
  for (const [from, to] of resolvedImports(files)) yield* importEdges(from, to);
}

export const connect = (files: IndexedFile[]) => [...dependencyEdges(files)];
