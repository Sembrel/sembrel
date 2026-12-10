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
export interface Edge { path: string; source: string; targetPath: string; target: string; kind: EdgeKind; resolution: Resolution; line: number; detail: string; site: number }
export interface SymbolRef { path: string; name: string }
export interface MiddlewareRegistration {
  name: string; line: number; handler?: string; status: "applicable" | "potential" | "outside-route"; reason: string;
}
export const symbolId = (ref: SymbolRef) => `${ref.path}#${ref.name}`;
export function parseSymbolId(id: string): SymbolRef {
  const at = id.indexOf("#");
  if (at <= 0 || at === id.length - 1) throw new Error("Symbol references look like path#Name.");
  return { path: id.slice(0, at), name: id.slice(at + 1) };
}

export const unavailableSource = "Published content was unavailable or over the size limit, so this file was not analysed.";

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
  if (of("cleanup").length) parts.push("calls cleanup operations in finally");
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
  private cache = new Map<string, { value: FileAnalysis | null; characters: number }>();
  private cacheCharacters = 0;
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
    const cached = this.cache.get(path);
    if (cached) return cached.value ?? undefined;
    const row = this.store.get("SELECT data FROM intel_files WHERE workspace_id=? AND path=?", this.workspace, path);
    const text = row ? String(row.data) : "";
    const value = text ? JSON.parse(text) as FileAnalysis : null;
    const maxCharacters = 8 * 1024 ** 2;
    if (text.length <= maxCharacters) {
      while (this.cache.size >= 1_500 || this.cacheCharacters + text.length > maxCharacters) {
        this.forget(this.cache.keys().next().value!);
      }
      this.cache.set(path, { value, characters: text.length });
      this.cacheCharacters += text.length;
    }
    return value ?? undefined;
  }
  forget(path: string) {
    const item = this.cache.get(path);
    if (item) {
      this.cacheCharacters -= item.characters;
      this.cache.delete(path);
    }
  }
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
  /** Follow const identifier aliases only when they end at a callable declaration. */
  callableAlias(ref: SymbolRef, hops = 0): SymbolRef | undefined {
    if (hops > 5) return;
    const item = this.symbol(ref);
    if (item && ["function", "method", "handler", "class"].includes(item.kind)) return ref;
    if (!item?.alias || item.alias === ref.name) return;
    const next = this.local(ref.path, item.alias);
    return next && "path" in next ? this.callableAlias(next, hops + 1) : undefined;
  }
  /** A method on a class, object or interface, following `extends` and, for interfaces/DI tokens, known implementers. */
  member(owner: SymbolRef, member: string, depth = 0): { refs: SymbolRef[]; inherited: boolean } {
    const info = this.symbol(owner);
    if (!info || depth > 4) return { refs: [], inherited: false };
    if (this.symbol({ path: owner.path, name: `${owner.name}.${member}` })) return { refs: [{ path: owner.path, name: `${owner.name}.${member}` }], inherited: depth > 0 };
    if (info.kind === "variable" && info.type && depth === 0) {
      const type = this.local(owner.path, info.type);
      if (type && "path" in type) {
        const direct = this.member(type, member, depth + 1);
        if (direct.refs.length) return { ...direct, inherited: true };
      }
    }
    if (info.kind === "interface" || info.kind === "type" || info.kind === "variable") {
      const implementers = this.store.all(`SELECT DISTINCT path,source FROM intel_edges INDEXED BY intel_edges_to WHERE workspace_id=? AND target_path<>'' AND target_path=? AND target=? AND kind='implements' ORDER BY path,source LIMIT 12`,
        this.workspace, owner.path, owner.name).map(row => ({ path: String(row.path), name: String(row.source) }));
      if (implementers.length) {
        return { refs: implementers.flatMap(item => this.member(item, member, depth + 1).refs).slice(0, 8), inherited: true };
      }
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
  let site = 0;
  const edge = (source: string, kind: EdgeKind, resolution: Resolution, line: number, detail: string, target?: SymbolRef) =>
    edges.push({ path, source, targetPath: target?.path ?? "", target: target?.name ?? "", kind, resolution, line, detail: detail.slice(0, 200), site });
  const lookup = (name: string) => linker.local(path, name);
  for (const symbol of file.symbols) {
    site = 0;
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
      site = call.site ?? 0;
      const parts = call.chain.split("."), root = parts[0], member = parts.at(-1)!;
      const kind: EdgeKind = call.isNew ? "instantiates" : "calls";
      for (const arg of call.args ?? []) {
        const passed = lookup(arg), info = passed && "path" in passed ? linker.symbol(passed) : undefined;
        if (info && (info.kind === "function" || info.kind === "method")) edge(symbol.name, "registers", "resolved", call.line, `${arg} passed to ${call.chain}; invocation is up to the callee`, passed as SymbolRef);
      }
      if (call.type) { if (parts.length === (root === "this" ? 3 : 2)) viaType(call, call.type, member); continue; }
      if (call.local || !/^[\w$.]+$/.test(call.chain)) { edge(symbol.name, kind, "unresolved", call.line, `${call.chain}: callee is a parameter, local value or computed expression`); continue; }
      if (root === "this" || root === "super") {
        const owner = call.receiverClass ? { path, name: call.receiverClass } : undefined;
        if (!owner) { edge(symbol.name, kind, "unresolved", call.line, `${call.chain}: no enclosing class`); continue; }
        if (root === "super" && parts.length === 1) {
          const parent = linker.symbol(owner)?.extends?.[0], target = parent ? lookup(parent) : undefined;
          if (target && "path" in target) edge(symbol.name, "calls", "inferred", call.line, `super() of ${parent}`, linker.symbol({ path: target.path, name: `${target.name}.constructor` }) ? { path: target.path, name: `${target.name}.constructor` } : target);
          continue;
        }
        if (parts.length !== 2) { edge(symbol.name, kind, "unresolved", call.line, `${call.chain}: field has no declared type`); continue; }
        const parent = root === "super" ? linker.symbol(owner)?.extends?.[0] : undefined;
        const superclass = parent ? lookup(parent) : undefined;
        const found = root === "this" ? linker.member(owner, member) :
          superclass && "path" in superclass ? linker.member(superclass, member) : { refs: [], inherited: true };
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
        const original = linker.symbol(target), actual = original?.alias ? linker.callableAlias(target) : target;
        if (!actual) { edge(symbol.name, kind, "unresolved", call.line, `${call.chain}: alias has no established callable target`); continue; }
        const info = actual === target ? original : linker.symbol(actual);
        if (call.isNew && info?.kind === "class" && linker.symbol({ path: actual.path, name: `${actual.name}.constructor` })) edge(symbol.name, "calls", "resolved", call.line, `new ${call.chain}`, { path: actual.path, name: `${actual.name}.constructor` });
        edge(symbol.name, kind, "resolved", call.line, call.chain, actual);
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
  const handlers = new Map(file.entries.map(entry => {
    const found = entry.symbol ? lookup(entry.symbol) : undefined;
    const ref = found && "path" in found ? linker.callableAlias(found) ?? found : undefined;
    return [entry, ref];
  }));
  const registrations = file.entries.filter(entry => entry.type === "middleware" && entry.express);
  for (const entry of file.entries) {
    if (entry.type.startsWith("next-") && !nextEnabled) continue;
    const ref = handlers.get(entry);
    const middleware = (entry.middleware ?? []).map(name => { const found = lookup(name); return found && "path" in found ? symbolId(found) : name; });
    const route = entry.type === "http-route" && entry.express;
    const routePath = entry.name.slice(entry.name.indexOf(" ") + 1);
    const middlewareRegistrations: MiddlewareRegistration[] = route ? registrations.filter(candidate => candidate.express!.receiver === route.receiver)
      .sort((a, b) => a.express!.site - b.express!.site).slice(0, 12).map(candidate => {
        const { site, prefix, errorHandler } = candidate.express!;
        const handler = handlers.get(candidate);
        const arity = handler && linker.symbol(handler)?.params?.length;
        const normal = errorHandler === false || arity !== undefined && arity < 4;
        const literal = prefix && /^\/[\w./-]*$/.test(prefix);
        const mount = prefix?.replace(/\/+$/, "") ?? "";
        const matches = literal && (routePath === mount || routePath.startsWith(`${mount}/`));
        const outside = site > route.site || literal && !matches && /^\/[\w./-]*$/.test(routePath) || errorHandler === true || arity === 4;
        const applicable = !outside && matches && normal && handler;
        const reason = site > route.site ? "Registered after the route in this block." :
          errorHandler === true || arity === 4 ? "Error-handling middleware." :
          outside ? "Literal mount prefix does not cover the route." :
          applicable ? "Registered earlier on the same Express binding with a matching literal mount path." :
          "The mount path, middleware function, or normal-request signature is open.";
        return { name: candidate.name, line: candidate.line, ...(handler ? { handler: symbolId(handler) } : {}),
          status: outside ? "outside-route" : applicable ? "applicable" : "potential", reason };
      }) : [];
    entries.push({ name: entry.name, type: entry.type, line: entry.line, targetPath: ref?.path ?? "", target: ref?.name ?? entry.symbol, basis: entry.basis,
      evidence: entry.evidence, data: JSON.stringify({ ...(entry.handlerFactory ? { handlerFactory: entry.handlerFactory } : {}), ...(middleware.length ? { middleware } : {}),
        ...(middlewareRegistrations.length ? { middlewareRegistrations } : {}) }) });
  }
  linker.touched.delete(path);
  return { edges, entries, targets: [...linker.touched] };
}

export interface RefreshResult {
  generation: number; analyzed: string[]; removed: string[]; relinked: number; pending: number; unavailable: number;
  fullRelink: boolean; ms: number; linking?: boolean;
}

/**
 * Brings stored analysis up to date with the published index, within a budget. Returns what changed; `pending` above
 * zero means the checkpoint still has analysis work. The worker owns continuation.
 */
export function refreshIntelligence(store: Store, workspace: string, budget: { files?: number; ms?: number; links?: number; phase?: "analysis" | "linking"; after?: string; check?: () => void; measure?: (kind: "parse" | "link" | "write", ms: number) => void } = {}): RefreshResult {
  const started = Date.now(), maxFiles = budget.files ?? 2_000, deadline = started + (budget.ms ?? 15_000);
  const save = (fn: () => void) => {
    let acquired = 0;
    store.transaction(() => { acquired = performance.now(); budget.check?.(); fn(); });
    budget.measure?.("write", performance.now() - acquired);
  };
  const previous = state(store, workspace);
  const manifest = store.all(`SELECT path,blob FROM file_index WHERE workspace_id=? AND (path LIKE '%package.json' OR path LIKE '%tsconfig%.json' OR path LIKE '%jsconfig.json')
    ORDER BY path LIMIT 200`, workspace).filter(row => /(?:^|\/)package\.json$/.test(String(row.path)) || isConfigPath(String(row.path)));
  const config = createHash("sha256").update(JSON.stringify([analyzerVersion, manifest])).digest("hex");
  const stale = budget.phase === "linking" ? [] : store.all(`SELECT f.path,f.blob,coalesce(json_extract(f.data,'$.size'),0) AS size,i.path IS NULL AS added FROM file_index f
    LEFT JOIN intel_files i INDEXED BY intel_files_progress ON i.workspace_id=f.workspace_id AND i.path=f.path
    WHERE f.workspace_id=? AND f.path>? AND (i.path IS NULL OR i.blob<>f.blob OR i.analyzer<>?)
      AND (lower(f.path) GLOB '*.[jt]s' OR lower(f.path) GLOB '*.[jt]sx' OR lower(f.path) GLOB '*.[cm][jt]s' OR lower(f.path) GLOB '*.[cm][jt]sx')
      AND lower(f.path) NOT GLOB '*.d.ts' AND lower(f.path) NOT GLOB '*.d.[cm]ts'
    ORDER BY f.path LIMIT ?`, workspace, budget.after ?? "", analyzerVersion, budget.check ? maxFiles + 1 : -1)
    .map(row => ({ path: String(row.path), blob: String(row.blob), size: Number(row.size), added: Boolean(row.added) })).filter(file => analyzable(file.path));
  const removed = budget.phase === "linking" ? [] : store.all(`SELECT i.path FROM intel_files i LEFT JOIN file_index f ON f.workspace_id=i.workspace_id AND f.path=i.path
    WHERE i.workspace_id=? AND f.path IS NULL`, workspace).map(row => String(row.path));
  const pendingLinks = store.get("SELECT 1 FROM intel_links WHERE workspace_id=? AND linked IN (0,2) LIMIT 1", workspace);
  if (previous && !stale.length && !removed.length && !pendingLinks && previous.config === config) {
    return { generation: previous.generation, analyzed: [], removed: [], relinked: 0, pending: 0, unavailable: previous.stats.unavailable, fullRelink: false, ms: Date.now() - started };
  }
  const generation = (previous?.generation ?? 0) + 1;
  const analyzed: string[] = [];
  let unavailable = 0, structural = removed.length > 0 || previous?.config !== config;
  for (let offset = 0; offset < stale.length && analyzed.length < maxFiles && (offset === 0 || Date.now() < deadline); offset += 24) {
    const batch = stale.slice(offset, Math.min(offset + 24, offset + maxFiles - analyzed.length));
    const parseStarted = performance.now();
    const texts = contents(store, workspace, batch);
    const prepared = batch.map(file => {
      const text = texts.get(file.blob);
      const limited = text === undefined || Buffer.byteLength(text) > maxSourceBytes;
      const cached = limited ? undefined : store.get("SELECT data FROM intel_file_cache WHERE workspace_id=? AND path=? AND blob=? AND analyzer=?", workspace, file.path, file.blob, analyzerVersion);
      const analysis: FileAnalysis = limited
        ? { analyzer: analyzerVersion, imports: [], exports: [], symbols: [], entries: [], limits: [unavailableSource] }
        : cached ? JSON.parse(String(cached.data)) as FileAnalysis : analyzeSource(file.path, text);
      if (limited) unavailable++;
      if (file.added) structural = true;
      const hierarchy = (data: FileAnalysis) => data.symbols.some(symbol => symbol.extends?.length || symbol.implements?.length);
      const old = store.get("SELECT data,blob,analyzer,unavailable FROM intel_files WHERE workspace_id=? AND path=?", workspace, file.path);
      return { file, old, limited, data: JSON.stringify(analysis), hierarchy: hierarchy(analysis) || Boolean(old && hierarchy(JSON.parse(String(old.data)) as FileAnalysis)),
        symbols: analysis.symbols.map(symbol => [symbol.name, symbol.kind, symbol.line, symbol.endLine, Number(symbol.exported), describeSymbol(symbol)] as const) };
    });
    budget.measure?.("parse", performance.now() - parseStarted);
    const changed = new Set(batch.map(file => file.path));
    const affected = structural ? [] : store.all("SELECT path,targets FROM intel_links WHERE workspace_id=? AND linked<>0 AND targets<>'[]'", workspace)
      .filter(row => (JSON.parse(String(row.targets)) as string[]).some(path => changed.has(path)));
    save(() => {
      if (structural && previous?.config === config) store.run("UPDATE intel_links SET linked=0 WHERE workspace_id=? AND linked<>0", workspace);
      for (const row of affected) store.run("UPDATE intel_links SET linked=0 WHERE workspace_id=? AND path=?", workspace, String(row.path));
      if (prepared.some(item => item.hierarchy) && !structural) store.run(`UPDATE intel_links SET linked=0 WHERE workspace_id=? AND linked<>0 AND EXISTS
        (SELECT 1 FROM intel_edges e WHERE e.workspace_id=intel_links.workspace_id AND e.path=intel_links.path
          AND e.resolution IN ('inferred','ambiguous','unresolved'))`, workspace);
      const insert = store.prepare("INSERT INTO intel_symbols VALUES (?,?,?,?,?,?,?,?)");
      for (const { file, old, limited, data, symbols } of prepared) {
        if (old && !old.unavailable && old.analyzer === analyzerVersion) {
          store.run("INSERT OR REPLACE INTO intel_file_cache VALUES (?,?,?,?,?)", workspace, file.path, String(old.blob), analyzerVersion, String(old.data));
          store.run("DELETE FROM intel_file_cache WHERE workspace_id=? AND path=? AND (blob<>? OR analyzer<>?)", workspace, file.path, String(old.blob), analyzerVersion);
        }
        store.run("DELETE FROM intel_files WHERE workspace_id=? AND path=?", workspace, file.path);
        store.run("INSERT INTO intel_files (workspace_id,path,blob,analyzer,linked,generation,data,unavailable,symbol_count) VALUES (?,?,?,?,0,?,?,?,?)", workspace, file.path, file.blob, analyzerVersion, generation, data, Number(limited), symbols.length);
        store.run("INSERT INTO intel_links(workspace_id,path) VALUES (?,?)", workspace, file.path);
        for (const symbol of symbols) insert.run(workspace, file.path, ...symbol);
        analyzed.push(file.path);
      }
    });
  }
  const removedBatch = removed.slice(0, maxFiles);
  for (let offset = 0; offset < removedBatch.length; offset += 24) save(() => {
    store.run("UPDATE intel_links SET linked=0 WHERE workspace_id=? AND linked<>0", workspace);
    for (const path of removedBatch.slice(offset, offset + 24)) {
      store.run("DELETE FROM intel_files WHERE workspace_id=? AND path=?", workspace, path);
      store.run("DELETE FROM intel_file_cache WHERE workspace_id=? AND path=?", workspace, path);
    }
  });
  const remaining = stale.length - analyzed.length + removed.length - removedBatch.length;
  // Linking waits until every stale file is analysed, so edges never point at declarations from two different snapshots.
  let relinked = 0;
  if (!remaining) {
    const frameworks = new Set(previous?.config === config ? previous.stats.frameworks : []);
    if (previous?.config !== config) {
      // The configuration fingerprint includes every manifest inspected below.
      // Reuse its declarations across bounded linking slices.
      const packages = manifest.filter(item => /(?:^|\/)package\.json$/.test(String(item.path))).slice(0, 40)
        .map(row => ({ path: String(row.path), blob: String(row.blob), size: 0 }));
      const texts = contents(store, workspace, packages);
      for (const { blob } of packages) {
        try {
          const parsed = JSON.parse(texts.get(blob) ?? "{}") as Record<string, Record<string, string> | undefined>;
          for (const name of frameworkPackages) if (parsed.dependencies?.[name] ?? parsed.devDependencies?.[name] ?? parsed.peerDependencies?.[name]) frameworks.add(name);
        } catch { /* an unreadable manifest declares nothing */ }
      }
    }
    const updateState = (next: number, stats: State["stats"]) => store.run(`INSERT INTO intel_state VALUES (?,?,?,?,?) ON CONFLICT(workspace_id) DO UPDATE SET generation=excluded.generation,config=excluded.config,
      updated_at=excluded.updated_at,stats=excluded.stats`, workspace, next, config, Date.now(), JSON.stringify(stats));
    if (previous?.config !== config) save(() => {
      store.run("UPDATE intel_links SET linked=0 WHERE workspace_id=? AND linked<>0", workspace);
      updateState(previous?.generation ?? 0, { frameworks: [...frameworks].sort(), unavailable: 0 });
    });
    const linker = new Linker(store, workspace);
    let processed = 0;
    const isDispatch = (edge: Edge) => edge.kind === "calls" && /has no analysed member|through declared type|implementations of/.test(edge.detail);
    const dispatchClause = "kind='calls' AND (detail LIKE '%has no analysed member%' OR detail LIKE '%through declared type%' OR detail LIKE '%implementations of%')";
    const link = (phase: number) => {
      while (processed < (budget.links ?? Infinity) && (processed === 0 || Date.now() < deadline || budget.links === undefined)) {
        const paths = store.all("SELECT path FROM intel_links WHERE workspace_id=? AND linked=? ORDER BY path LIMIT ?", workspace, phase, Math.min(24, (budget.links ?? Infinity) - processed));
        if (!paths.length) break;
        const linkStarted = performance.now();
        const batch: { path: string; entries: ReturnType<typeof linkFile>["entries"]; targets: string;
          writes: Edge[]; changed: boolean; needsDispatch: boolean }[] = [];
        let rows = 0;
        for (const row of paths) {
          const path = String(row.path);
          const { edges, entries, targets } = linkFile(linker, path, frameworks.has("next"));
          const dispatch = edges.filter(isDispatch);
          const prior = phase === 2 ? store.all(`SELECT path,source,target_path AS targetPath,target,kind,resolution,line,detail,site FROM intel_edges
            WHERE workspace_id=? AND path=? AND ${dispatchClause} ORDER BY rowid`, workspace, path) : undefined;
          const changed = phase === 0 || JSON.stringify(prior) !== JSON.stringify(dispatch);
          const writes = changed ? edges : [];
          batch.push({ path, entries, targets: JSON.stringify(targets), writes, changed, needsDispatch: phase === 0 && dispatch.length > 0 });
          rows += 1 + writes.length + (phase === 0 ? entries.length : 0) + (changed ? prior?.length ?? 0 : 0);
          if (rows >= 1_024 || (budget.links !== undefined && Date.now() >= deadline)) break;
        }
        budget.measure?.("link", performance.now() - linkStarted);
        save(() => {
          const edge = store.prepare("INSERT INTO intel_edges VALUES (?,?,?,?,?,?,?,?,?,?)");
          const entry = store.prepare("INSERT INTO intel_entries VALUES (?,?,?,?,?,?,?,?,?,?)");
          for (const { path, entries, targets, writes, changed, needsDispatch } of batch) {
            if (changed) {
              store.run("DELETE FROM intel_edges WHERE workspace_id=? AND path=?", workspace, path);
              for (const item of writes) edge.run(workspace, path, item.source, item.targetPath, item.target, item.kind, item.resolution, item.line, item.detail, item.site);
            }
            if (phase === 0) {
              store.run("DELETE FROM intel_entries WHERE workspace_id=? AND path=?", workspace, path);
              for (const item of entries) entry.run(workspace, path, item.name, item.type, item.line, item.targetPath, item.target, item.basis, item.evidence, item.data);
              relinked++;
            }
            store.run("UPDATE intel_links SET linked=?,targets=? WHERE workspace_id=? AND path=?", needsDispatch ? 2 : 1, targets, workspace, path);
            processed++;
          }
        });
      }
    };
    link(0);
    const unfinished = (phase: number) => Boolean(store.get("SELECT 1 FROM intel_links WHERE workspace_id=? AND linked=? LIMIT 1", workspace, phase));
    if (!unfinished(0)) link(2);
    if (!unfinished(0) && !unfinished(2)) {
      unavailable = Number(store.get("SELECT count(*) AS total FROM intel_files WHERE workspace_id=? AND unavailable=1", workspace)?.total ?? 0);
      save(() => { updateState(generation, { frameworks: [...frameworks].sort(), unavailable }); });
      return { generation, analyzed, removed, relinked, pending: 0, unavailable, fullRelink: structural, ms: Date.now() - started };
    }
  }
  return { generation: previous?.generation ?? 0, analyzed, removed: removedBatch, relinked, pending: remaining,
    linking: !remaining, unavailable, fullRelink: false, ms: Date.now() - started };
}

export interface Evidence { path: string; line: number; blob: string }

/** Read access to stored analysis for one workspace, with a per-request cache. */
export class Intelligence {
  readonly store: Store; readonly workspace: string; readonly linker: Linker;
  private blobs = new Map<string, string>();
  readonly cacheSynthesis: ((save: () => void) => void) | undefined;
  constructor(store: Store, workspace: string, cacheSynthesis?: (save: () => void) => void) { this.cacheSynthesis = cacheSynthesis; this.store = store; this.workspace = workspace; this.linker = new Linker(store, workspace); }
  generation() { return state(this.store, this.workspace)?.generation ?? 0; }
  frameworks() { return state(this.store, this.workspace)?.stats.frameworks ?? []; }
  symbol(ref: SymbolRef) { return this.linker.symbol(ref); }
  blob(path: string) {
    let blob = this.blobs.get(path);
    if (blob === undefined) { blob = String(this.store.get("SELECT blob FROM intel_files WHERE workspace_id=? AND path=?", this.workspace, path)?.blob ?? ""); this.blobs.set(path, blob); }
    return blob;
  }
  evidence(path: string, line: number): Evidence { return { path, line, blob: this.blob(path) }; }
  /** Read only bounded published file blobs, including declarative files outside the TS/JS index. */
  publishedFiles(paths: string[]) {
    const unique = [...new Set(paths)].slice(0, 48);
    if (!unique.length) return [];
    const files = this.store.all(`SELECT path,blob,json_extract(data,'$.size') AS size FROM file_index
      WHERE workspace_id=? AND path IN (${unique.map(() => "?").join(",")})`, this.workspace, ...unique)
      .map(row => ({ path: String(row.path), blob: String(row.blob), size: Number(row.size) }))
      .filter(file => Number.isFinite(file.size) && file.size >= 0 && file.size <= 64_000);
    const texts = contents(this.store, this.workspace, files);
    return files.flatMap(file => {
      const text = texts.get(file.blob);
      return text !== undefined && Buffer.byteLength(text) <= 64_000 ? [{ ...file, text }] : [];
    });
  }
  publishedText(path: string) {
    const blob = this.blob(path);
    const file = this.store.get(`SELECT json_extract(data,'$.size') AS size FROM file_index
      WHERE workspace_id=? AND path=? AND blob=?`, this.workspace, path, blob);
    const size = Number(file?.size);
    if (!file || !blob || !Number.isFinite(size) || size > maxSourceBytes) return undefined;
    return contents(this.store, this.workspace, [{ path, blob, size }]).get(blob);
  }
  private edges(direction: "incoming" | "outgoing", where: string, ...values: (string | number)[]) {
    const index = direction === "incoming" ? "INDEXED BY intel_edges_to" : "";
    return this.store.all(`SELECT path,source,target_path AS targetPath,target,kind,resolution,line,detail,site FROM intel_edges ${index} WHERE workspace_id=? AND ${where}`, this.workspace, ...values) as unknown as Edge[];
  }
  private out = new Map<string, Edge[]>();
  private tested = new Map<string, { test: string; path: string; line: number; direct: boolean }[]>();
  outgoing(ref: SymbolRef) {
    const key = symbolId(ref);
    let edges = this.out.get(key);
    if (!edges) { edges = this.edges("outgoing", "path=? AND source=? ORDER BY line", ref.path, ref.name); if (this.out.size < 5_000) this.out.set(key, edges); }
    return edges;
  }
  incoming(ref: SymbolRef, limit = 200) { return this.edges("incoming", "target_path<>'' AND target_path=? AND target=? ORDER BY path,line LIMIT ?", ref.path, ref.name, limit); }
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
  site?: number; candidates?: { id: string; source: Evidence }[]; expansion?: "already-expanded" | "depth-limit";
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
    truncated ||= !!info.truncated;
    unresolved += info.untyped ?? 0;
    const bySite = new Map<number, Edge[]>();
    for (const edge of intel.outgoing(ref)) {
      if (edge.kind !== "calls" && edge.kind !== "instantiates") continue;
      const key = edge.site || -edge.line;
      const edges = bySite.get(key);
      if (edges) edges.push(edge); else bySite.set(key, [edge]);
    }
    const events = [...info.facts.map(fact => ({ line: fact.line, site: 0, fact })),
      ...info.calls.map(call => ({ line: call.line, site: call.site ?? 0, call }))].sort((a, b) => a.line - b.line || a.site - b.site);
    for (const event of events) {
      if (steps.length >= maxSteps) { truncated = true; return; }
      if ("fact" in event) {
        steps.push({ depth, kind: event.fact.type, symbol: id, detail: event.fact.detail, source: intel.evidence(ref.path, event.line), conditional: conditional || event.fact.conditional,
          basis: event.fact.basis, ...(event.fact.target ? { target: event.fact.target } : {}) });
        continue;
      }
      const edges = bySite.get(event.site || -event.line);
      const cond = conditional || event.call.conditional, source = intel.evidence(ref.path, event.line);
      const context = { depth, symbol: id, site: event.site, source, conditional: cond };
      if (!edges?.length) {
        unresolved++;
        steps.push({ ...context, kind: "unresolved", detail: `${event.call.chain}: no linked declaration`, resolution: "unresolved" });
        continue;
      }
      const choices = new Map(edges.filter(edge => edge.resolution === "ambiguous" && edge.targetPath)
        .map(edge => [`${edge.targetPath}#${edge.target}`, edge]));
      if (choices.size) {
        unresolved++;
        steps.push({ ...context, kind: "unresolved", detail: `${event.call.chain}: implementation is ambiguous`, resolution: "ambiguous",
          candidates: [...choices].map(([id, edge]) => ({ id, source: intel.evidence(edge.targetPath, intel.symbol({ path: edge.targetPath, name: edge.target })?.line ?? 1) })) });
        continue;
      }
      if (edges.every(edge => edge.resolution === "external")) { external++; continue; }
      const targets = new Map(edges.filter(edge => edge.resolution !== "external")
        .map(edge => [`${edge.targetPath}#${edge.target}`, edge]));
      for (const edge of targets.values()) {
        if (steps.length >= maxSteps) { truncated = true; return; }
        if (!edge.targetPath) { unresolved++; steps.push({ ...context, kind: "unresolved", detail: edge.detail, resolution: edge.resolution }); continue; }
        const target = { path: edge.targetPath, name: edge.target }, targetId = symbolId(target);
        const repeat = seen.has(targetId);
        steps.push({ ...context, kind: "call", detail: edge.detail, resolution: edge.resolution, target: targetId,
          ...(repeat ? { expansion: "already-expanded" as const } : depth >= maxDepth ? { expansion: "depth-limit" as const } : {}) });
        if (repeat) repeated++;
        else if (depth < maxDepth) walk(target, depth + 1, cond);
        else truncated = true;
      }
    }
  };
  walk(entry, 0, false);
  return { entry: symbolId(entry), steps, symbols: [...seen], unresolved, external, repeated, truncated };
}

export const testPath = (path: string) => isTestPath(path) || /\.(?:test|spec)\./.test(path);
