import { posix as path } from "node:path";
import { parseTree, type Node, type ParseError } from "jsonc-parser";
import type { Evidence, Intelligence } from "./intelligence.ts";

export interface DeclaredBoundary {
  label: string;
  kind: "package-entry" | "launch-script" | "extension-entry" | "activation-condition" | "configured-mcp" | "runtime-dependency";
  source: Evidence;
  declaredTarget?: string;
  sourceTarget?: string;
  candidateTarget?: string;
  configMapping?: Evidence;
  transport?: "stdio" | "http" | "sse" | "unknown";
}

type File = ReturnType<Intelligence["publishedFiles"]>[number];
const properties = (node?: Node) => node?.type === "object" ? node.children ?? [] : [];
const nameOf = (property: Node) => String(property.children?.[0]?.value ?? "");
const single = (node: Node | undefined, name: string) => {
  const items = properties(node).filter(item => nameOf(item) === name);
  return items.length === 1 ? items[0].children?.[1] : undefined;
};
const string = (node?: Node): string | undefined => node?.type === "string" ? node.value : undefined;
const document = (file: File) => {
  const errors: ParseError[] = [];
  try {
    const result = parseTree(file.text, errors, { allowTrailingComma: true });
    return errors.length === 0 && result?.type === "object" ? result : undefined;
  } catch { return undefined; }
};
const evidence = (file: File, node: Node): Evidence => ({
  path: file.path, blob: file.blob, line: file.text.slice(0, node.offset).split("\n").length,
});
// Repository-relative filenames only. Never interpret a URL, shell fragment or package specifier.
const resolvePath = (dir: string, target: string) => {
  if (!/^(?:\.\.?\/)?[\w.-]+(?:\/[\w.-]+)*$/.test(target)) return;
  const joined = path.normalize(path.join(dir, target));
  return !joined.startsWith("../") && joined !== ".." ? joined : undefined;
};
const relative = (base: string, child: string) => {
  const result = path.relative(base, child);
  return result && !result.startsWith("../") && result !== ".." ? result : undefined;
};
const sourceExtension = (file: string) => /\.[cm]?[jt]sx?$/.test(file) && !/\.d\.[cm]?ts$/.test(file);

function packageEntries(file: File, root: Node, indexed: Set<string>, configs: File[]) {
  const result: DeclaredBoundary[] = [];
  const dir = path.dirname(file.path), extension = Boolean(string(single(single(root, "engines"), "vscode")));
  const add = (node: Node | undefined, label: string, kind: DeclaredBoundary["kind"], value = string(node)) => {
    if (!node || value === undefined) return;
    const resolved = resolvePath(dir, value);
    if (!resolved) return;
    const boundary: DeclaredBoundary = { label, kind, source: evidence(file, node), declaredTarget: resolved };
    if (sourceExtension(resolved) && indexed.has(resolved)) boundary.sourceTarget = resolved;
    if (!boundary.sourceTarget && /\.[cm]?js$/.test(resolved)) {
      for (const config of configs) {
        if (path.dirname(config.path) !== dir && !relative(dir, config.path)) continue;
        const options = single(document(config), "compilerOptions");
        const out = single(options, "outDir"), rootNode = single(options, "rootDir");
        const outPath = out && string(out) && resolvePath(path.dirname(config.path), string(out)!);
        const rootPath = rootNode && string(rootNode) && resolvePath(path.dirname(config.path), string(rootNode)!);
        const emitted = outPath && relative(outPath, resolved);
        if (!out || !outPath || !rootPath || !emitted) continue;
        const source = path.join(rootPath, emitted.replace(/\.([cm]?)js$/, ".$1ts"));
        if (indexed.has(source)) {
          boundary.candidateTarget = source;
          boundary.configMapping = evidence(config, out);
          break;
        }
      }
      if (!boundary.candidateTarget) {
        const base = path.basename(resolved).replace(/\.([cm]?)js$/, ".$1ts");
        const candidates = [path.join(dir, base), path.join(dir, "src", base)].filter(item => indexed.has(item));
        if (candidates.length === 1) boundary.candidateTarget = candidates[0];
      }
    }
    result.push(boundary);
  };
  add(single(root, "main"), extension ? "Extension host entry" : "Package main entry", extension ? "extension-entry" : "package-entry");
  if (extension) {
    add(single(root, "browser"), "Browser extension host entry", "extension-entry");
    for (const activation of (single(root, "activationEvents")?.children ?? []).slice(0, 4)) {
      const value = string(activation), prefix = value?.split(":")[0];
      if (prefix && /^(?:\*|on[A-Za-z]+|workspaceContains)$/.test(prefix))
        result.push({ kind: "activation-condition", label: prefix === "*" ? "Unconditional activation declaration" : `Activation trigger ${prefix}`, source: evidence(file, activation) });
    }
  } else {
    for (const property of properties(single(root, "dependencies")).slice(0, 100)) {
      const name = nameOf(property);
      if (["next", "electron", "express", "fastify", "@nestjs/core"].includes(name))
        result.push({kind:"runtime-dependency",label:"Manifest declares " + name + " as a runtime dependency; host bootstrap unverified", source:evidence(file,property)});
    }
    const bin = single(root, "bin");
    add(bin, "Package executable", "package-entry");
    for (const property of properties(bin).slice(0, 4)) add(single(bin, nameOf(property)), "Package executable", "package-entry");
    for (const field of ["start", "dev"]) {
      const entry = single(single(root, "scripts"), field), command = string(entry);
      const match = command && /^\s*node\s+(\.?[\w./-]+)\s*$/.exec(command);
      if (match) add(entry, `Declared ${field} command runs a Node file`, "launch-script", match[1]);
      else if (entry && command) result.push({ label: `Declared ${field} script has an unsupported command shape`, kind: "launch-script", source: evidence(file, entry) });
    }
    const exported = single(root, "exports");
    add(string(exported) ? exported : single(exported, "."), "Package export entry", "package-entry");
  }
  return result;
}

export function declaredBoundaries(intel: Intelligence, mode: "startup" | "extension" | "mcp", directories: string[], indexed: Set<string>) {
  const isConfig = /(?:^|\/)(?:\.mcp\.json|mcp\.json)$/;
  const paths = mode === "mcp"
    ? intel.store.all(`SELECT path FROM file_index WHERE workspace_id=? AND
        (path IN ('.mcp.json','.vscode/mcp.json','mcp.json') OR path LIKE '%/.mcp.json' OR path LIKE '%/.vscode/mcp.json')
        ORDER BY length(path),path LIMIT 24`, intel.workspace).map(row => String(row.path)).filter(item => isConfig.test(item))
    : (mode === "startup" ? ["package.json", "tsconfig.json", "src/tsconfig.json"] : []).concat(directories.slice(0, 7).flatMap(directory => {
      const dir = directory === "." ? "" : directory;
      const parts = dir.split("/").filter(Boolean);
      return [dir, ...parts.slice(-3).map((_, index) => parts.slice(0, parts.length - 1 - index).join("/"))]
        .flatMap(value => [path.join(value, "package.json"), path.join(value, "tsconfig.json")]);
    }));
  if (mode === "startup" && !directories.length) {
    const packages = intel.store.all(`SELECT path FROM file_index WHERE workspace_id=? AND
      (path='package.json' OR path LIKE '%/package.json') ORDER BY path LIMIT 2`, intel.workspace);
    if (packages.length === 1) {
      const manifest = String(packages[0].path), directory = path.dirname(manifest);
      const joinDir = (name: string) => directory === "." ? name : path.join(directory, name);
      paths.push(manifest, joinDir("tsconfig.json"), joinDir("src/tsconfig.json"));
    }
  }
  const files = intel.publishedFiles(paths), configs = files.filter(file => path.basename(file.path) === "tsconfig.json");
  const boundaries: DeclaredBoundary[] = [];
  for (const file of files) {
    if (path.basename(file.path) === "tsconfig.json") continue;
    const root = document(file);
    if (!root) continue;
    if (mode !== "mcp") {
      boundaries.push(...packageEntries(file, root, indexed, configs).filter(item => mode !== "extension" ||
        item.kind === "extension-entry" || item.kind === "activation-condition"));
      continue;
    }
    const definitions = single(root, file.path.endsWith(".mcp.json") ? "mcpServers" : "servers") ??
      single(root, "mcpServers") ?? single(root, "servers");
    for (const property of properties(definitions).slice(0, 24)) {
      const key = nameOf(property), value = property.children?.[1], transport = string(single(value, "type"));
      if (!single(definitions,key) || value?.type !== "object") continue;
      const transportKind = transport === "stdio" || (!transport && string(single(value, "command"))) ? "stdio" :
        transport === "http" || transport === "sse" ? transport : "unknown";
      boundaries.push({ kind: "configured-mcp", label: /^[\w.-]{1,64}$/.test(key) ? key : "Configured server",
        source: evidence(file, property), transport: transportKind });
    }
  }
  return { boundaries, inspected: files.length, fileLimit: mode === "mcp" ? 24 : 48 };
}
