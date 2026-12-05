import { createHash } from "node:crypto";
import { isConfigPath, importResolver } from "./analyze.ts";
import type { DependencyFile } from "./analyze.ts";
import { analyzable, analyzeSource, analyzerVersion } from "./code-analysis.ts";
import type { Basis, CallSite, Fact, FileAnalysis, SymbolInfo } from "./code-analysis.ts";
import { maxSourceBytes, readBlobs } from "./git.ts";
import { currentLocalFile } from "./local-source.ts";
import { isTestPath } from "./model.ts";
import { projectSelection } from "./service.ts";
import type { Store } from "./store.ts";

/**
 * Intrinsic code intelligence: persistent, incrementally maintained symbol, relationship and behaviour analysis of the
 * published index. Analysis is content-addressed per file blob; cross-file links are recomputed only for files whose
 * own content or resolved import targets changed. Nothing here creates concepts, requirements or approvals.
 */

/**
 * resolved: followed a declaration, import or export binding. inferred: followed a declared type or class hierarchy.
 * ambiguous: several candidates. unresolved: decided at run time or outside analysed syntax. external: a package or
 * unindexed module.
 */
export type Resolution = "resolved" | "inferred" | "ambiguous" | "unresolved" | "external";
export type EdgeKind = "calls" | "instantiates" | "extends" | "implements" | "registers" | "references";
export interface Edge { path: string; source: string; targetPath: string; target: string; kind: EdgeKind; resolution: Resolution; line: number; detail: string }
export interface SymbolRef { path: string; name: string }
export const symbolId = (ref: SymbolRef) => `${ref.path}#${ref.name}`;
export function parseSymbolId(id: string): SymbolRef {
  const at = id.indexOf("#");
  if (at <= 0 || at === id.length - 1) throw new Error("Symbol references look like path#Name.");
  return { path: id.slice(0, at), name: id.slice(at + 1) };
}

const frameworkPackages = ["next", "react", "express", "fastify", "koa", "hono", "@modelcontextprotocol/sdk", "commander", "yargs", "prisma",
  "@prisma/client", "drizzle-orm", "typeorm", "mongoose", "vitest", "jest", "vue", "svelte", "@nestjs/core", "electron"];
type State = { generation: number; config: string; updatedAt: number; stats: { frameworks: string[]; unavailable: number } };

function state(store: Store, workspace: string): State | undefined {
  const row = store.get("SELECT generation,config,updated_at AS updatedAt,stats FROM intel_state WHERE workspace_id=?", workspace);
  return row && { generation: Number(row.generation), config: String(row.config), updatedAt: Number(row.updatedAt), stats: JSON.parse(String(row.stats)) as State["stats"] };
}

/** One-line deterministic description of what a symbol's body does, built only from recorded facts. */
export function describeSymbol(symbol: SymbolInfo) {
  const of = (...types: Fact["type"][]) => symbol.facts.filter(fact => types.includes(fact.type));
  const targets = (facts: Fact[]) => [...new Set(facts.map(fact => fact.target ?? fact.detail))].slice(0, 4).join(", ");
  const parts: string[] = [];
  const auth = of("authorization"), validation = of("validation"), writes = of("db-write"), reads = of("db-read");
  if (auth.length) parts.push(`checks authorization (${targets(auth)})`);
  if (validation.length) parts.push(`validates input (${validation.length} check${validation.length > 1 ? "s" : ""})`);
  if (of("guard").length) parts.push(`${of("guard").length} guard${of("guard").length > 1 ? "s" : ""} with early exit`);
  if (writes.length) parts.push(`writes ${targets(writes)}`);
  if (reads.length) parts.push(`reads ${targets(reads)}`);
  if (of("transaction").length) parts.push("uses a transaction");
  if (of("fs-write").length) parts.push("writes files");
  if (of("fs-read").length) parts.push("reads files");
  if (of("network").length) parts.push("makes network requests");
  if (of("process").length) parts.push("spawns processes");
  if (of("event-emit").length) parts.push(`emits ${targets(of("event-emit"))}`);
  if (of("event-listen").length) parts.push(`listens for ${targets(of("event-listen"))}`);
  if (of("state").length) parts.push(`mutates ${targets(of("state"))}`);
  if (of("retry").length) parts.push("retries");
  if (of("throw").length) parts.push(`throws in ${of("throw").length} place${of("throw").length > 1 ? "s" : ""}`);
  if (of("catch").length) parts.push("catches errors");
  if (of("cleanup").length) parts.push("releases resources in finally");
  const head = symbol.kind === "class" ? `class${symbol.extends?.length ? ` extending ${symbol.extends.join(", ")}` : ""}${symbol.implements?.length ? ` implementing ${symbol.implements.join(", ")}` : ""}`
    : symbol.kind === "interface" ? `interface with ${symbol.members?.length ?? 0} members` : `${symbol.async ? "async " : ""}${symbol.kind}${symbol.params ? `(${symbol.params.join(", ")})` : ""}`;
  return `${head}${parts.length ? `: ${parts.join("; ")}` : symbol.calls.length ? `: calls ${[...new Set(symbol.calls.map(call => call.chain))].slice(0, 4).join(", ")}` : ""}`.slice(0, 400);
}

/** Loads published source for analysis: retained blobs, then Git objects, then the live file when its hash still matches. */
function contents(store: Store, workspace: string, files: { path: string; blob: string; size: number }[]) {
  const project = store.workspace(workspace), found = new Map<string, string>();
  const missing: typeof files = [];
  for (const file of files) {
    const text = store.get("SELECT content FROM source_blobs WHERE workspace_id=? AND blob=?", workspace, file.blob)?.content;
    if (typeof text === "string") found.set(file.blob, text); else missing.push(file);
  }
  if (!missing.length) return found;
  if (project.repo && !project.snapshot) {
    try { for (const [blob, text] of readBlobs(project.repo, missing.filter(file => file.size <= maxSourceBytes))) found.set(blob, text); } catch { /* reported as unavailable */ }
  } else if (project.sourceMode === "live") {
    let selection: ReturnType<typeof projectSelection> | undefined;
    try { selection = projectSelection(store, workspace); } catch { /* the original location is gone */ }
    for (const file of selection ? missing : []) {
      try {
        const current = currentLocalFile(selection!, file.path);
        if (createHash("sha256").update(current.bytes).digest("hex") === file.blob) found.set(file.blob, current.text);
      } catch { /* changed, removed or excluded since it was indexed */ }
    }
  }
  return found;
}

/** Resolves names across files using persisted per-file analyses. Loads files on demand and keeps a bounded cache. */
export class Linker {
  private cache = new Map<string, FileAnalysis | null>();
  private resolve: (path: string, specifier: string) => string | undefined;
  private store: Store;
  private workspace: string;
  touched = new Set<string>();
  constructor(store: Store, workspace: string) {
    this.store = store; this.workspace = workspace;
    const configs = store.all("SELECT path,data FROM file_index WHERE workspace_id=? AND (path LIKE '%tsconfig%.json' OR path LIKE '%jsconfig.json')", workspace)
      .filter(row => isConfigPath(String(row.path))).map(row => ({ ...(JSON.parse(String(row.data)) as DependencyFile), path: String(row.path) }));
    const known = new Map<string, boolean>();
    const has = (path: string) => {
      let value = known.get(path);
      if (value === undefined) { value = Boolean(store.get("SELECT 1 FROM file_index WHERE workspace_id=? AND path=?", workspace, path)); known.set(path, value); }
      return value;
    };
    const resolver = importResolver(configs, has), resolved = new Map<string, string | undefined>();
    this.resolve = (path, specifier) => {
      const key = `${path}\n${specifier}`;
      if (!resolved.has(key)) resolved.set(key, resolver(path, specifier));
      return resolved.get(key);
    };
  }
  file(path: string): FileAnalysis | undefined {
    let value = this.cache.get(path);
    if (value === undefined) {
      const row = this.store.get("SELECT data FROM intel_files WHERE workspace_id=? AND path=?", this.workspace, path);
      value = row ? JSON.parse(String(row.data)) as FileAnalysis : null;
      if (this.cache.size >= 1_500) this.cache.delete(this.cache.keys().next().value!);
      this.cache.set(path, value);
    }
    return value ?? undefined;
  }
  forget(path: string) { this.cache.delete(path); }
  symbol(ref: SymbolRef) { return this.file(ref.path)?.symbols.find(item => item.name === ref.name); }
  target(path: string, specifier: string) {
    const target = this.resolve(path, specifier);
    if (target) this.touched.add(target);
    return target;
  }
  /** The declaration an exported name refers to, following re-exports and `export *` for a few hops. */
  exported(path: string, name: string, hops = 0): SymbolRef | undefined {
    const file = this.file(path);
    if (!file || hops > 6) return undefined;
    this.touched.add(path);
    for (const item of file.exports) {
      if (item.exported !== name) continue;
      if (item.specifier) {
        const target = this.target(path, item.specifier);
        if (!target) return undefined;
        return item.imported === "*" ? { path: target, name: "*" } : this.exported(target, item.imported ?? name, hops + 1);
      }
      const found = this.local(path, item.local ?? name, hops + 1);
      return found && "path" in found ? found : undefined;
    }
    for (const item of file.exports) {
      const target = item.exported === "*" && item.specifier ? this.target(path, item.specifier) : undefined;
      const found = target && name !== "default" ? this.exported(target, name, hops + 1) : undefined;
      if (found) return found;
    }
    return undefined;
  }
  /** What a top-level name in `path` refers to: a local declaration, an imported declaration, or an external module. */
  local(path: string, name: string, hops = 0): SymbolRef | { external: string } | undefined {
    const file = this.file(path);
    if (!file) return undefined;
    if (file.symbols.some(item => item.name === name)) return { path, name };
    const binding = file.imports.find(item => item.local === name);
    if (!binding) return undefined;
    const target = this.target(path, binding.specifier);
    if (!target) return /^[./]/.test(binding.specifier) ? undefined : { external: binding.specifier };
    return binding.imported === "*" ? { path: target, name: "*" } : this.exported(target, binding.imported, hops + 1);
  }
  /** A method on a class, object or interface, following `extends` and, for interfaces, known implementers. */
  member(owner: SymbolRef, member: string, depth = 0): { refs: SymbolRef[]; inherited: boolean } {
    const info = this.symbol(owner);
    if (!info || depth > 4) return { refs: [], inherited: false };
    if (this.symbol({ path: owner.path, name: `${owner.name}.${member}` })) return { refs: [{ path: owner.path, name: `${owner.name}.${member}` }], inherited: depth > 0 };
    if (info.kind === "variable" && info.type && depth === 0) {
      const type = this.local(owner.path, info.type);
      if (type && "path" in type) return { ...this.member(type, member, depth + 1), inherited: true };
    }
    if (info.kind === "interface" || info.kind === "type") {
      const implementers = this.store.all(`SELECT DISTINCT path,source FROM intel_edges WHERE workspace_id=? AND target_path=? AND target=? AND kind='implements' LIMIT 12`,
        this.workspace, owner.path, owner.name).map(row => ({ path: String(row.path), name: String(row.source) }));
      return { refs: implementers.flatMap(item => this.member(item, member, depth + 1).refs).slice(0, 8), inherited: true };
    }
    for (const parent of info.extends ?? []) {
      const target = this.local(owner.path, parent);
      const found = target && "path" in target ? this.member(target, member, depth + 1) : undefined;
      if (found?.refs.length) return { refs: found.refs, inherited: true };
    }
    return { refs: [], inherited: false };
  }
}

function linkFile(linker: Linker, path: string, nextEnabled: boolean) {
  const file = linker.file(path);
  const edges: Edge[] = [], entries: { name: string; type: string; line: number; targetPath: string; target: string; basis: Basis; evidence: string; data: string }[] = [];
  if (!file) return { edges, entries, targets: [] as string[] };
  linker.touched = new Set();
  const edge = (source: string, kind: EdgeKind, resolution: Resolution, line: number, detail: string, target?: SymbolRef) =>
    edges.push({ path, source, targetPath: target?.path ?? "", target: target?.name ?? "", kind, resolution, line, detail: detail.slice(0, 200) });
  const lookup = (name: string) => linker.local(path, name);
  for (const symbol of file.symbols) {
    for (const [kind, names] of [["extends", symbol.extends], ["implements", symbol.implements]] as const) for (const name of names ?? []) {
      const target = lookup(name);
      if (target && "path" in target) edge(symbol.name, kind, "resolved", symbol.line, name, target);
      else edge(symbol.name, kind, target ? "external" : "unresolved", symbol.line, target ? `${name} from ${target.external}` : `${name}: no declaration or import found`);
    }
    const viaType = (call: CallSite, type: string, member: string) => {
      const owner = lookup(type);
      // An undeclared type name is a global or library type; there is no project declaration to link to.
      if (!owner) return;
      if (!("path" in owner)) return edge(symbol.name, "calls", "external", call.line, `${call.chain}: ${type} from ${owner.external}`);
      const { refs } = linker.member(owner, member);
      if (refs.length === 1) edge(symbol.name, "calls", "inferred", call.line, `${call.chain} through declared type ${type}`, refs[0]);
      else if (refs.length) for (const ref of refs) edge(symbol.name, "calls", "ambiguous", call.line, `${call.chain}: ${refs.length} implementations of ${type}.${member}`, ref);
      else edge(symbol.name, "calls", "unresolved", call.line, `${call.chain}: ${type} has no analysed member ${member}`);
    };
    for (const call of symbol.calls) {
      const parts = call.chain.split("."), root = parts[0], member = parts.at(-1)!;
      const kind: EdgeKind = call.isNew ? "instantiates" : "calls";
      for (const arg of call.args ?? []) {
        const passed = lookup(arg), info = passed && "path" in passed ? linker.symbol(passed) : undefined;
        if (info && (info.kind === "function" || info.kind === "method")) edge(symbol.name, "registers", "resolved", call.line, `${arg} passed to ${call.chain}; invocation is up to the callee`, passed as SymbolRef);
      }
      if (call.type) { if (parts.length === (root === "this" ? 3 : 2)) viaType(call, call.type, member); continue; }
      if (call.local || !/^[\w$.]+$/.test(call.chain)) { edge(symbol.name, kind, "unresolved", call.line, `${call.chain}: callee is a parameter, local value or computed expression`); continue; }
      if (root === "this" || root === "super") {
        const owner = symbol.container ? { path, name: symbol.container } : undefined;
        if (!owner) { edge(symbol.name, kind, "unresolved", call.line, `${call.chain}: no enclosing class`); continue; }
        if (root === "super" && parts.length === 1) {
          const parent = linker.symbol(owner)?.extends?.[0], target = parent ? lookup(parent) : undefined;
          if (target && "path" in target) edge(symbol.name, "calls", "inferred", call.line, `super() of ${parent}`, linker.symbol({ path: target.path, name: `${target.name}.constructor` }) ? { path: target.path, name: `${target.name}.constructor` } : target);
          continue;
        }
        if (parts.length !== 2) { edge(symbol.name, kind, "unresolved", call.line, `${call.chain}: field has no declared type`); continue; }
        const found = linker.member(owner, member);
        const own = root === "this" && !found.inherited;
        if (found.refs.length === 1) edge(symbol.name, kind, own ? "resolved" : "inferred", call.line, own ? call.chain : `${call.chain} through the class hierarchy`, found.refs[0]);
        else edge(symbol.name, kind, "unresolved", call.line, `${call.chain}: no analysed member ${member}`);
        continue;
      }
      const target = lookup(root);
      // No declaration or import: a global, an ambient declaration or a nested helper. None is a project symbol.
      if (!target) continue;
      if (!("path" in target)) { edge(symbol.name, kind, "external", call.line, `${call.chain} from ${target.external}`); continue; }
      if (parts.length === 1) {
        const info = linker.symbol(target);
        if (call.isNew && info?.kind === "class" && linker.symbol({ path: target.path, name: `${target.name}.constructor` })) edge(symbol.name, "calls", "resolved", call.line, `new ${call.chain}`, { path: target.path, name: `${target.name}.constructor` });
        edge(symbol.name, kind, "resolved", call.line, call.chain, target);
        continue;
      }
      if (target.name === "*") {
        const found = parts.length === 2 ? linker.exported(target.path, member) : undefined;
        if (found) edge(symbol.name, kind, "resolved", call.line, call.chain, found);
        else edge(symbol.name, kind, "unresolved", call.line, `${call.chain}: not an analysed export of ${target.path}`);
        continue;
      }
      const found = parts.length === 2 ? linker.member(target, member) : { refs: [], inherited: false };
      if (found.refs.length === 1) edge(symbol.name, kind, found.inherited ? "inferred" : "resolved", call.line, found.inherited ? `${call.chain} through declared type or hierarchy` : call.chain, found.refs[0]);
      else if (found.refs.length) for (const ref of found.refs) edge(symbol.name, kind, "ambiguous", call.line, `${call.chain}: ${found.refs.length} candidates`, ref);
      else {
        const info = linker.symbol(target), declared = info?.kind === "variable" && info.type ? linker.local(target.path, info.type) : undefined;
        edge(symbol.name, "references", "resolved", call.line, `${root} used as the receiver of ${call.chain}`, target);
        if (declared && !("path" in declared)) edge(symbol.name, kind, "external", call.line, `${call.chain}: ${info!.type} from ${declared.external}`);
        else edge(symbol.name, kind, "unresolved", call.line, `${call.chain}: member of a value whose shape is not analysed`);
      }
    }
  }
  for (const entry of file.entries) {
    if (entry.type.startsWith("next-") && !nextEnabled) continue;
    const target = lookup(entry.symbol), ref = target && "path" in target ? target : undefined;
    const middleware = (entry.middleware ?? []).map(name => { const found = lookup(name); return found && "path" in found ? symbolId(found) : name; });
    entries.push({ name: entry.name, type: entry.type, line: entry.line, targetPath: ref?.path ?? "", target: ref?.name ?? entry.symbol, basis: entry.basis,
      evidence: entry.evidence, data: JSON.stringify(middleware.length ? { middleware } : {}) });
  }
  linker.touched.delete(path);
  return { edges, entries, targets: [...linker.touched] };
}

export interface RefreshResult {
  generation: number; analyzed: string[]; removed: string[]; relinked: number; pending: number; unavailable: number;
  fullRelink: boolean; ms: number;
}

/**
 * Brings stored analysis up to date with the published index, within a budget. Returns what changed; `pending` above
 * zero means the budget ran out and another call continues. Safe to call before every read.
 */
export function refreshIntelligence(store: Store, workspace: string, budget: { files?: number; ms?: number } = {}): RefreshResult {
  const started = Date.now(), maxFiles = budget.files ?? 2_000, deadline = started + (budget.ms ?? 15_000);
  const previous = state(store, workspace);
  const manifest = store.all(`SELECT path,blob FROM file_index WHERE workspace_id=? AND (path LIKE '%package.json' OR path LIKE '%tsconfig%.json' OR path LIKE '%jsconfig.json')
    ORDER BY path LIMIT 200`, workspace).filter(row => /(?:^|\/)package\.json$/.test(String(row.path)) || isConfigPath(String(row.path)));
  const config = createHash("sha256").update(JSON.stringify([analyzerVersion, manifest])).digest("hex");
  const stale = store.all(`SELECT f.path,f.blob,coalesce(json_extract(f.data,'$.size'),0) AS size,i.path IS NULL AS added FROM file_index f
    LEFT JOIN intel_files i ON i.workspace_id=f.workspace_id AND i.path=f.path
    WHERE f.workspace_id=? AND (i.path IS NULL OR i.blob<>f.blob OR i.analyzer<>?) ORDER BY f.path`, workspace, analyzerVersion)
    .map(row => ({ path: String(row.path), blob: String(row.blob), size: Number(row.size), added: Boolean(row.added) })).filter(file => analyzable(file.path));
  const removed = store.all(`SELECT i.path FROM intel_files i LEFT JOIN file_index f ON f.workspace_id=i.workspace_id AND f.path=i.path
    WHERE i.workspace_id=? AND f.path IS NULL`, workspace).map(row => String(row.path));
  const pendingLinks = Number(store.get("SELECT count(*) AS total FROM intel_files WHERE workspace_id=? AND linked=0", workspace)?.total);
  if (previous && !stale.length && !removed.length && !pendingLinks && previous.config === config) {
    return { generation: previous.generation, analyzed: [], removed: [], relinked: 0, pending: 0, unavailable: previous.stats.unavailable, fullRelink: false, ms: Date.now() - started };
  }
  const generation = (previous?.generation ?? 0) + 1;
  const analyzed: string[] = [];
  let unavailable = 0, structural = removed.length > 0 || previous?.config !== config;
  const heritage = (path: string) => JSON.stringify(store.all(`SELECT source,target_path,target,kind FROM intel_edges WHERE workspace_id=? AND path=? AND kind IN ('extends','implements') ORDER BY source,target`, workspace, path));
  const before = new Map<string, string>();
  for (let offset = 0; offset < stale.length && analyzed.length < maxFiles && Date.now() < deadline; offset += 40) {
    const batch = stale.slice(offset, Math.min(offset + 40, offset + maxFiles - analyzed.length));
    const texts = contents(store, workspace, batch);
    store.transaction(() => {
      for (const file of batch) {
        const text = texts.get(file.blob);
        const analysis: FileAnalysis = text === undefined || Buffer.byteLength(text) > maxSourceBytes
          ? { analyzer: analyzerVersion, imports: [], exports: [], symbols: [], entries: [], limits: ["Published content was unavailable or over the size limit, so this file was not analysed."] }
          : analyzeSource(file.path, text);
        if (text === undefined) unavailable++;
        if (file.added) structural = true; else before.set(file.path, heritage(file.path));
        store.run("DELETE FROM intel_files WHERE workspace_id=? AND path=?", workspace, file.path);
        store.run("INSERT INTO intel_files (workspace_id,path,blob,analyzer,linked,generation,data) VALUES (?,?,?,?,0,?,?)", workspace, file.path, file.blob, analyzerVersion, generation, JSON.stringify(analysis));
        for (const symbol of analysis.symbols) {
          store.run("INSERT INTO intel_symbols VALUES (?,?,?,?,?,?,?,?)", workspace, file.path, symbol.name, symbol.kind, symbol.line, symbol.endLine, Number(symbol.exported), describeSymbol(symbol));
        }
        analyzed.push(file.path);
      }
    });
  }
  for (const path of removed) store.run("DELETE FROM intel_files WHERE workspace_id=? AND path=?", workspace, path);
  const remaining = stale.length - analyzed.length;
  // Linking waits until every stale file is analysed, so edges never point at declarations from two different snapshots.
  let relinked = 0;
  if (!remaining) {
    const frameworks = new Set<string>();
    for (const row of manifest.filter(item => /(?:^|\/)package\.json$/.test(String(item.path))).slice(0, 40)) {
      const text = contents(store, workspace, [{ path: String(row.path), blob: String(row.blob), size: 0 }]).get(String(row.blob));
      try {
        const parsed = JSON.parse(text ?? "{}") as Record<string, Record<string, string> | undefined>;
        for (const name of frameworkPackages) if (parsed.dependencies?.[name] ?? parsed.devDependencies?.[name] ?? parsed.peerDependencies?.[name]) frameworks.add(name);
      } catch { /* an unreadable manifest declares nothing */ }
    }
    if (structural) store.run("UPDATE intel_files SET linked=0 WHERE workspace_id=?", workspace);
    else if (analyzed.length) {
      // Dependents are files whose last link pass touched a changed file, directly or through re-exports.
      const changed = new Set(analyzed);
      for (const row of store.all("SELECT path,targets FROM intel_files WHERE workspace_id=? AND linked=1", workspace)) {
        if ((JSON.parse(String(row.targets)) as string[]).some(target => changed.has(target))) store.run("UPDATE intel_files SET linked=0 WHERE workspace_id=? AND path=?", workspace, String(row.path));
      }
    }
    const linker = new Linker(store, workspace);
    const link = (paths: string[]) => {
      for (let offset = 0; offset < paths.length; offset += 200) store.transaction(() => {
        for (const path of paths.slice(offset, offset + 200)) {
          const { edges, entries, targets } = linkFile(linker, path, frameworks.has("next"));
          store.run("DELETE FROM intel_edges WHERE workspace_id=? AND path=?", workspace, path);
          store.run("DELETE FROM intel_entries WHERE workspace_id=? AND path=?", workspace, path);
          for (const item of edges) store.run("INSERT INTO intel_edges VALUES (?,?,?,?,?,?,?,?,?)", workspace, path, item.source, item.targetPath, item.target, item.kind, item.resolution, item.line, item.detail);
          for (const item of entries) store.run("INSERT INTO intel_entries VALUES (?,?,?,?,?,?,?,?,?,?)", workspace, path, item.name, item.type, item.line, item.targetPath, item.target, item.basis, item.evidence, item.data);
          store.run("UPDATE intel_files SET linked=1,targets=? WHERE workspace_id=? AND path=?", JSON.stringify(targets), workspace, path);
          relinked++;
        }
      });
    };
    const unlinked = () => store.all("SELECT path FROM intel_files WHERE workspace_id=? AND linked=0 ORDER BY path", workspace).map(row => String(row.path));
    link(unlinked());
    // A changed class hierarchy alters interface dispatch in files that never import the changed file.
    const shifted = [...before].filter(([path, value]) => heritage(path) !== value).map(([path]) => path);
    if (shifted.length && !structural) {
      store.run("UPDATE intel_files SET linked=0 WHERE workspace_id=? AND EXISTS (SELECT 1 FROM intel_edges e WHERE e.workspace_id=intel_files.workspace_id AND e.path=intel_files.path AND e.resolution IN ('inferred','ambiguous','unresolved'))", workspace);
      link(unlinked());
    } else if (structural) {
      // Interface implementers are only complete after every file's heritage edges exist, so dispatch is linked again.
      const dispatch = store.all("SELECT DISTINCT path FROM intel_edges WHERE workspace_id=? AND (detail LIKE '%has no analysed member%' OR detail LIKE '%through declared type%' OR detail LIKE '%implementations of%')", workspace).map(row => String(row.path));
      relinked -= dispatch.length;
      link(dispatch);
    }
    store.run(`INSERT INTO intel_state VALUES (?,?,?,?,?) ON CONFLICT(workspace_id) DO UPDATE SET generation=excluded.generation,config=excluded.config,
      updated_at=excluded.updated_at,stats=excluded.stats`, workspace, generation, config, Date.now(),
    JSON.stringify({ frameworks: [...frameworks].sort(), unavailable: unavailable + (structural ? 0 : previous?.stats.unavailable ?? 0) }));
    return { generation, analyzed, removed, relinked, pending: 0, unavailable, fullRelink: structural, ms: Date.now() - started };
  }
  store.run(`INSERT INTO intel_state VALUES (?,?,?,?,?) ON CONFLICT(workspace_id) DO UPDATE SET updated_at=excluded.updated_at`, workspace,
    previous?.generation ?? 0, previous?.config ?? "", Date.now(), JSON.stringify(previous?.stats ?? { frameworks: [], unavailable }));
  return { generation: previous?.generation ?? 0, analyzed, removed, relinked, pending: remaining, unavailable, fullRelink: false, ms: Date.now() - started };
}

export interface Evidence { path: string; line: number; blob: string }

/** Read access to stored analysis for one workspace, with a per-request cache. */
export class Intelligence {
  readonly store: Store; readonly workspace: string; readonly linker: Linker;
  private blobs = new Map<string, string>();
  constructor(store: Store, workspace: string) { this.store = store; this.workspace = workspace; this.linker = new Linker(store, workspace); }
  generation() { return state(this.store, this.workspace)?.generation ?? 0; }
  frameworks() { return state(this.store, this.workspace)?.stats.frameworks ?? []; }
  symbol(ref: SymbolRef) { return this.linker.symbol(ref); }
  blob(path: string) {
    let blob = this.blobs.get(path);
    if (blob === undefined) { blob = String(this.store.get("SELECT blob FROM intel_files WHERE workspace_id=? AND path=?", this.workspace, path)?.blob ?? ""); this.blobs.set(path, blob); }
    return blob;
  }
  evidence(path: string, line: number): Evidence { return { path, line, blob: this.blob(path) }; }
  private edges(where: string, ...values: (string | number)[]) {
    return this.store.all(`SELECT path,source,target_path AS targetPath,target,kind,resolution,line,detail FROM intel_edges WHERE workspace_id=? AND ${where}`, this.workspace, ...values) as unknown as Edge[];
  }
  private out = new Map<string, Edge[]>();
  private tested = new Map<string, { test: string; path: string; line: number; direct: boolean }[]>();
  outgoing(ref: SymbolRef) {
    const key = symbolId(ref);
    let edges = this.out.get(key);
    if (!edges) { edges = this.edges("path=? AND source=? ORDER BY line", ref.path, ref.name); if (this.out.size < 5_000) this.out.set(key, edges); }
    return edges;
  }
  incoming(ref: SymbolRef, limit = 200) { return this.edges("target_path=? AND target=? ORDER BY path,line LIMIT ?", ref.path, ref.name, limit); }
  /** Tests whose body reaches the symbol through resolved or inferred calls, at most two calls away. */
  tests(ref: SymbolRef) {
    const known = this.tested.get(symbolId(ref));
    if (known) return known;
    const found = new Map<string, { test: string; path: string; line: number; direct: boolean }>();
    const visit = (target: SymbolRef, depth: number) => {
      for (const edge of this.incoming(target, 80)) {
        if (edge.resolution !== "resolved" && edge.resolution !== "inferred") continue;
        if (edge.source.startsWith("test: ")) {
          const key = `${edge.path}#${edge.source}`;
          if (!found.has(key) || depth === 0) found.set(key, { test: edge.source.slice(6), path: edge.path, line: edge.line, direct: depth === 0 });
        } else if (depth < 1 && edge.kind === "calls" && found.size < 40) visit({ path: edge.path, name: edge.source }, depth + 1);
      }
    };
    visit(ref, 0);
    const result = [...found.values()].slice(0, 20);
    if (this.tested.size < 5_000) this.tested.set(symbolId(ref), result);
    return result;
  }
}

export interface TraceStep {
  depth: number; kind: "enter" | Fact["type"] | "call" | "unresolved"; symbol: string; detail: string; source: Evidence;
  conditional: boolean; basis?: Basis; resolution?: Resolution; target?: string;
}
export interface Trace { entry: string; steps: TraceStep[]; symbols: string[]; unresolved: number; external: number; repeated: number; truncated: boolean }

/**
 * Follows calls from one symbol in source order. Each function's facts and calls are listed by line, and resolved or
 * inferred callees are expanded once. This is a static reading of the source, not an execution trace: conditional steps
 * may not run, and ordering across awaited or deferred callbacks is not established.
 */
export function trace(intel: Intelligence, entry: SymbolRef, budget: { depth?: number; steps?: number } = {}): Trace {
  const maxDepth = budget.depth ?? 5, maxSteps = budget.steps ?? 80;
  const steps: TraceStep[] = [], seen = new Set<string>();
  let unresolved = 0, external = 0, repeated = 0, truncated = false;
  const walk = (ref: SymbolRef, depth: number, conditional: boolean) => {
    const info = intel.symbol(ref), id = symbolId(ref);
    if (!info) return;
    seen.add(id);
    const byLine = new Map<number, Edge[]>();
    for (const edge of intel.outgoing(ref)) {
      if (edge.kind === "calls" || edge.kind === "instantiates") byLine.set(edge.line, [...(byLine.get(edge.line) ?? []), edge]);
    }
    const events = [...info.facts.map(fact => ({ line: fact.line, fact })), ...info.calls.map(call => ({ line: call.line, call }))].sort((a, b) => a.line - b.line);
    const expanded = new Set<string>();
    for (const event of events) {
      if (steps.length >= maxSteps) { truncated = true; return; }
      if ("fact" in event) {
        steps.push({ depth, kind: event.fact.type, symbol: id, detail: event.fact.detail, source: intel.evidence(ref.path, event.line), conditional: conditional || event.fact.conditional,
          basis: event.fact.basis, ...(event.fact.target ? { target: event.fact.target } : {}) });
        continue;
      }
      for (const edge of byLine.get(event.line) ?? []) {
        const key = `${edge.line}:${edge.targetPath}#${edge.target}:${edge.detail}`;
        if (expanded.has(key)) continue;
        expanded.add(key);
        const cond = conditional || event.call.conditional;
        if (edge.resolution === "external") { external++; continue; }
        if (!edge.targetPath) { unresolved++; steps.push({ depth, kind: "unresolved", symbol: id, detail: edge.detail, source: intel.evidence(ref.path, edge.line), conditional: cond, resolution: edge.resolution }); continue; }
        const target = { path: edge.targetPath, name: edge.target }, targetId = symbolId(target);
        const repeat = seen.has(targetId);
        // A callee already expanded on this path is not listed again; the first mention carries its behaviour.
        if (repeat) { repeated++; continue; }
        steps.push({ depth, kind: "call", symbol: id, detail: edge.detail, source: intel.evidence(ref.path, edge.line), conditional: cond,
          resolution: edge.resolution, target: targetId });
        if (depth < maxDepth && edge.resolution !== "ambiguous") walk(target, depth + 1, cond);
        else if (depth >= maxDepth) truncated = true;
      }
    }
  };
  walk(entry, 0, false);
  return { entry: symbolId(entry), steps, symbols: [...seen], unresolved, external, repeated, truncated };
}

export const testPath = (path: string) => isTestPath(path) || /\.(?:test|spec)\./.test(path);
