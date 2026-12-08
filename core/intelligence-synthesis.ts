import { createHash } from "node:crypto";
import { posix } from "node:path";
import { z } from "zod";
import { projectBriefing } from "./briefing.ts";
import type { ProjectBriefingOptions } from "./briefing.ts";
import { analyzerVersion } from "./code-analysis.ts";
import type { Basis, Fact } from "./code-analysis.ts";
import { evaluateConcept, interpretConcepts, type World } from "./conceptual-reasoning.ts";
import { composeEffects } from "./effect-composition.ts";
import { SummarySession } from "./behavior-summary.ts";
import { loadSummary, saveSummary, summaryRevision, summaryProfile } from "./behavior-summary-cache.ts";
import { summarySource } from "./behavior-summary-source.ts";
import { discloseDerived, discloseSummary } from "./derived-disclosure.ts";
import { Intelligence, parseSymbolId, symbolId, testPath, trace } from "./intelligence.ts";
import { intelligenceState } from "./intelligence-state.ts";
import type { Evidence, SymbolRef, Trace } from "./intelligence.ts";
import { tokens } from "./model.ts";
import { semanticFacts } from "./semantic-facts.ts";
import { baselineSemanticPack, bundledSemanticPack, semanticProfiles } from "./semantic-contracts.ts";
import type { Store } from "./store.ts";

/**
 * Higher-level understanding assembled from stored symbol facts and resolved relationships: subsystems, feature
 * candidates, implementation patterns, candidate invariants and behavioural paths. Every claim carries the evidence
 * and the kind of inference it rests on. Nothing here is approved intent or verification.
 */

/** extracted: read from source. derived: follows from extracted facts and resolved links. heuristic: naming or shape. */
export type Inference = "extracted" | "derived" | "heuristic";
export interface Claim { claim: string; inference: Inference; evidence: Evidence[]; symbols?: string[] }
const inference = (basis: Basis): Inference => basis === "direct" ? "extracted" : basis;
const weakest = (items: Inference[]): Inference => items.includes("heuristic") ? "heuristic" : items.includes("derived") ? "derived" : "extracted";
const provenance = { origin: "intrinsic-analysis", analyzer: `sembrel-code-analysis@${analyzerVersion}`, approved: false as const };
export const analysisNotice = "Static analysis of published source. Conditional steps may not execute, and source order is not runtime order. Not approved intent and not verification.";

const cached = <T>(intel: Intelligence, kind: string, key: string, basis: string, build: () => T): T & { computedAtGeneration: number } => {
  const row = intel.store.get("SELECT basis,generation,data FROM intel_synthesis WHERE workspace_id=? AND kind=? AND key=?", intel.workspace, kind, key);
  if (row && row.basis === basis) return { ...(JSON.parse(String(row.data)) as T), computedAtGeneration: Number(row.generation) };
  const data = build(), generation = intel.generation();
  intel.cacheSynthesis?.(() => intel.store.run(`INSERT INTO intel_synthesis VALUES (?,?,?,?,?,?) ON CONFLICT(workspace_id,kind,key) DO UPDATE SET basis=excluded.basis,
    generation=excluded.generation,data=excluded.data`, intel.workspace, kind, key, basis, generation, JSON.stringify(data)));
  return { ...data, computedAtGeneration: generation };
};

/** Groups source files into subsystems by directory; a large flat directory is split by shared file-name prefix. */
export function subsystemKeys(paths: string[]) {
  const dirs = new Map<string, string[]>();
  for (const path of paths) {
    const dir = posix.dirname(path);
    const files = dirs.get(dir);
    if (files) files.push(path); else dirs.set(dir, [path]);
  }
  const keys = new Map<string, string>();
  for (const [dir, files] of dirs) {
    const label = dir === "." ? "(root)" : dir;
    if (files.length <= 14) { for (const file of files) keys.set(file, label); continue; }
    const prefix = (file: string) => posix.basename(file).split(/[-_.]/)[0].toLowerCase();
    const counts = new Map<string, number>();
    for (const file of files) counts.set(prefix(file), (counts.get(prefix(file)) ?? 0) + 1);
    for (const file of files) keys.set(file, (counts.get(prefix(file)) ?? 0) >= 3 ? `${label}/${prefix(file)}-*` : `${label}/*`);
  }
  return keys;
}

function sourcePaths(intel: Intelligence) {
  return intel.store.all("SELECT path FROM intel_files WHERE workspace_id=? ORDER BY path", intel.workspace).map(row => String(row.path));
}
const placeholders = (items: unknown[]) => items.map(() => "?").join(",");

function buildSubsystem(intel: Intelligence, key: string, members: string[], keys: Map<string, string>) {
  const analysed = members.slice(0, 80), marks = placeholders(analysed);
  const incoming = new Map<string, number>();
  for (const row of intel.store.all(`SELECT target_path AS path,target,count(*) AS total FROM intel_edges INDEXED BY intel_edges_to WHERE workspace_id=? AND target_path<>'' AND target_path IN (${marks})
    AND path NOT IN (${marks}) GROUP BY target_path,target`, intel.workspace, ...analysed, ...analysed)) incoming.set(`${row.path}#${row.target}`, Number(row.total));
  const tables = new Map<string, { reads: Evidence[]; writes: Evidence[]; inference: Inference[] }>();
  const effects = new Map<Fact["type"], { count: number; evidence: Evidence[]; details: string[]; inference: Inference[] }>();
  const exportedSymbols: { id: string; summary: string; evidence: Evidence; uses: number; doc?: string }[] = [];
  const limits: string[] = [];
  let symbols = 0, truncated = 0;
  for (const path of analysed) {
    const file = intel.linker.file(path);
    if (!file) continue;
    limits.push(...file.limits.map(note => `${path}: ${note}`));
    for (const symbol of file.symbols) {
      symbols++;
      if (symbol.truncated) truncated++;
      const row = intel.store.get("SELECT summary FROM intel_symbols WHERE workspace_id=? AND path=? AND name=?", intel.workspace, path, symbol.name);
      if (symbol.exported && symbol.kind !== "type" && symbol.kind !== "interface") {
        exportedSymbols.push({ id: symbolId({ path, name: symbol.name }), summary: String(row?.summary ?? ""), evidence: intel.evidence(path, symbol.line),
          uses: incoming.get(`${path}#${symbol.name}`) ?? 0, ...(symbol.doc ? { doc: symbol.doc } : {}) });
      }
      for (const fact of symbol.facts) {
        const evidence = intel.evidence(path, fact.line);
        if ((fact.type === "db-read" || fact.type === "db-write") && fact.target) {
          const table = tables.get(fact.target) ?? { reads: [], writes: [], inference: [] };
          const list = fact.type === "db-read" ? table.reads : table.writes;
          if (list.length < 3) list.push(evidence);
          table.inference.push(inference(fact.basis));
          tables.set(fact.target, table);
        }
        const effect = effects.get(fact.type) ?? { count: 0, evidence: [], details: [], inference: [] };
        effect.count++;
        if (effect.evidence.length < 3) { effect.evidence.push(evidence); effect.details.push(`${symbol.name}: ${fact.detail}`); }
        effect.inference.push(inference(fact.basis));
        effects.set(fact.type, effect);
      }
    }
  }
  const neighbours = (direction: "out" | "in") => {
    const counts = new Map<string, number>();
    const rows = direction === "out"
      ? intel.store.all(`SELECT target_path AS other,count(*) AS total FROM intel_edges WHERE workspace_id=? AND path IN (${marks}) AND target_path<>'' AND target_path NOT IN (${marks}) GROUP BY target_path`, intel.workspace, ...analysed, ...analysed)
      : intel.store.all(`SELECT path AS other,count(*) AS total FROM intel_edges INDEXED BY intel_edges_to WHERE workspace_id=? AND target_path<>'' AND target_path IN (${marks}) AND path NOT IN (${marks}) GROUP BY path`, intel.workspace, ...analysed, ...analysed);
    for (const row of rows) {
      const other = String(row.other);
      if (testPath(other)) continue;
      const name = keys.get(other) ?? posix.dirname(other);
      counts.set(name, (counts.get(name) ?? 0) + Number(row.total));
    }
    return [...counts].sort((a, b) => b[1] - a[1]).slice(0, 8).map(([subsystem, links]) => ({ subsystem, links }));
  };
  const tests = intel.store.all(`SELECT path,source,min(line) AS line,count(*) AS links FROM intel_edges INDEXED BY intel_edges_to WHERE workspace_id=? AND target_path<>'' AND target_path IN (${marks}) AND source LIKE 'test: %'
    AND resolution IN ('resolved','inferred') GROUP BY path,source ORDER BY links DESC LIMIT 12`, intel.workspace, ...analysed)
    .map(row => ({ test: String(row.source).slice(6), ...intel.evidence(String(row.path), Number(row.line)), association: "calls or instantiates a symbol in this subsystem" }));
  const entryPoints = intel.store.all(`SELECT name,type,path,line,basis FROM intel_entries WHERE workspace_id=? AND (path IN (${marks}) OR target_path IN (${marks})) ORDER BY type,name LIMIT 30`,
    intel.workspace, ...analysed, ...analysed).map(row => ({ name: String(row.name), type: String(row.type), inference: inference(row.basis as Basis), evidence: intel.evidence(String(row.path), Number(row.line)) }));
  const resolution = Object.fromEntries(intel.store.all(`SELECT resolution,count(*) AS total FROM intel_edges WHERE workspace_id=? AND path IN (${marks}) GROUP BY resolution`, intel.workspace, ...analysed)
    .map(row => [String(row.resolution), Number(row.total)]));
  const top = exportedSymbols.sort((a, b) => b.uses - a.uses || a.id.localeCompare(b.id)).slice(0, 6);
  const effect = (type: Fact["type"]) => effects.get(type);
  const claims: Claim[] = top.map(item => ({ claim: `${item.id.split("#")[1]} — ${item.summary}${item.uses ? ` (used from ${item.uses} place${item.uses > 1 ? "s" : ""} outside this subsystem)` : ""}`,
    inference: "derived", evidence: [item.evidence], symbols: [item.id] }));
  const written = [...tables].filter(([, value]) => value.writes.length), read = [...tables].filter(([, value]) => value.reads.length && !value.writes.length);
  if (written.length) claims.push({ claim: `Writes ${written.map(([name]) => name).slice(0, 8).join(", ")}.`, inference: weakest(written.flatMap(([, value]) => value.inference)), evidence: written.flatMap(([, value]) => value.writes.slice(0, 1)).slice(0, 6) });
  if (read.length) claims.push({ claim: `Reads ${read.map(([name]) => name).slice(0, 8).join(", ")} without writing them.`, inference: weakest(read.flatMap(([, value]) => value.inference)), evidence: read.flatMap(([, value]) => value.reads.slice(0, 1)).slice(0, 6) });
  const describe: [Fact["type"], (count: number) => string][] = [
    ["authorization", count => `Contains ${count} authorization check${count > 1 ? "s" : ""}.`], ["validation", count => `Validates input in ${count} place${count > 1 ? "s" : ""}.`],
    ["transaction", count => `Uses transactions in ${count} place${count > 1 ? "s" : ""}.`], ["retry", count => `Retries in ${count} place${count > 1 ? "s" : ""}.`],
    ["network", count => `Makes network requests in ${count} place${count > 1 ? "s" : ""}.`], ["fs-write", count => `Writes files in ${count} place${count > 1 ? "s" : ""}.`],
    ["fs-read", count => `Reads files in ${count} place${count > 1 ? "s" : ""}.`], ["process", count => `Spawns processes in ${count} place${count > 1 ? "s" : ""}.`],
    ["event-emit", count => `Emits events in ${count} place${count > 1 ? "s" : ""}.`], ["cleanup", count => `Releases resources in ${count} finally block${count > 1 ? "s" : ""}.`],
    ["catch", count => `Catches errors in ${count} place${count > 1 ? "s" : ""}.`]];
  for (const [type, text] of describe) {
    const found = effect(type);
    if (found) claims.push({ claim: `${text} For example ${found.details[0]}.`, inference: weakest(found.inference), evidence: found.evidence });
  }
  const dependsOn = neighbours("out"), dependents = neighbours("in");
  const unresolved = (resolution.unresolved ?? 0) + (resolution.ambiguous ?? 0);
  const summary = [`${members.length} file${members.length > 1 ? "s" : ""}, ${symbols} analysed symbols.`,
    entryPoints.length ? `Exposes ${entryPoints.length} entry point${entryPoints.length > 1 ? "s" : ""} (${[...new Set(entryPoints.map(item => item.type))].join(", ")}).` : "",
    written.length ? `Writes ${written.map(([name]) => name).slice(0, 5).join(", ")}.` : "", read.length ? `Reads ${read.map(([name]) => name).slice(0, 5).join(", ")}.` : "",
    effect("authorization") ? `${effect("authorization")!.count} authorization check${effect("authorization")!.count > 1 ? "s" : ""}.` : "",
    dependsOn.length ? `Calls into ${dependsOn.slice(0, 4).map(item => item.subsystem).join(", ")}.` : "",
    dependents.length ? `Used by ${dependents.slice(0, 4).map(item => item.subsystem).join(", ")}.` : "",
    tests.length ? `${tests.length} associated test${tests.length > 1 ? "s" : ""}.` : ""].filter(Boolean).join(" ");
  return { key, files: members.slice(0, 40), fileCount: members.length, symbols, summary, claims, entryPoints, dependsOn, dependents,
    persistence: [...tables].slice(0, 20).map(([table, value]) => ({ table, reads: value.reads, writes: value.writes, inference: weakest(value.inference) })),
    tests,
    uncertainty: { unresolvedCalls: resolution.unresolved ?? 0, ambiguousCalls: resolution.ambiguous ?? 0, externalCalls: resolution.external ?? 0, symbolsOverBudget: truncated,
      notes: [...limits.slice(0, 6), ...(members.length > analysed.length ? [`Only the first ${analysed.length} of ${members.length} files were read for this description.`] : []),
        ...(unresolved ? [`${unresolved} call sites could not be tied to one declaration, so dependencies listed here may be incomplete.`] : [])] },
    relationshipSemantics: "dependsOn and dependents count resolved or inferred static references, not observed runtime calls.", ...provenance };
}

function subsystemIndex(intel: Intelligence) {
  const paths = sourcePaths(intel).filter(path => !testPath(path)), keys = subsystemKeys(paths);
  const groups = new Map<string, string[]>();
  for (const [path, key] of keys) {
    const files = groups.get(key);
    if (files) files.push(path); else groups.set(key, [path]);
  }
  return { keys, groups: [...groups].sort((a, b) => b[1].length - a[1].length || a[0].localeCompare(b[0])) };
}

export function subsystem(intel: Intelligence, key: string, index = subsystemIndex(intel)) {
  const members = index.groups.find(([name]) => name === key)?.[1];
  if (!members) throw new Error("No analysed subsystem has that key. List subsystems first.");
  const listed = members.slice(0, 80), marks = placeholders(listed);
  const edges = ["path", "target_path"].map(column => intel.store.all(`SELECT path,source,target_path,target,kind,resolution,line FROM intel_edges ${column === "target_path" ? "INDEXED BY intel_edges_to" : ""}
    WHERE workspace_id=? AND ${column} IN (${marks}) ${column === "target_path" ? "AND target_path<>''" : ""}
    ORDER BY path,source,target_path,target,kind,resolution,line`, intel.workspace, ...listed));
  const entries = ["path", "target_path"].map(column => intel.store.all(`SELECT path,name,type,line,target_path,target,basis FROM intel_entries
    WHERE workspace_id=? AND ${column} IN (${marks}) ORDER BY path,line,name,type,target_path,target,basis`, intel.workspace, ...listed));
  const fingerprint = [
    intel.store.all(`SELECT blob FROM intel_files WHERE workspace_id=? AND path IN (${marks}) ORDER BY path`, intel.workspace, ...listed).map(row => row.blob),
    edges.map(rows => rows.map(row => [row, index.keys.get(String(row.path)), index.keys.get(String(row.target_path)), intel.blob(String(row.path))])),
    entries,
  ];
  const basis = createHash("sha256").update(JSON.stringify([analyzerVersion, members, fingerprint])).digest("hex");
  return cached(intel, "subsystem", key, basis, () => buildSubsystem(intel, key, members, index.keys));
}

const verbs = new Set(["get", "list", "create", "update", "delete", "add", "remove", "set", "post", "put", "patch", "handle", "on", "do", "run", "start", "stop", "manage",
  "inspect", "propose", "record", "report", "refresh", "fetch", "load", "save", "show", "find", "search", "new", "edit", "view", "api", "v1", "v2", "tool", "page", "all",
  "head", "options", "use", "submit", "click", "change", "render", "make", "process", "execute", "open", "close", "read", "write", "by", "for", "to", "of", "the", "and", "id"]);
const uiWords = new Set(["form", "list", "page", "view", "button", "panel", "dialog", "modal", "table", "card", "editor", "screen", "item", "row", "menu", "bar", "app", "layout"]);
const singular = (word: string) => word.length > 3 && word.endsWith("ies") ? `${word.slice(0, -3)}y` : word.length > 3 && /(?:ss|us|is)$/.test(word) ? word
  : word.length > 4 && /(?:ches|shes|xes|sses)$/.test(word) ? word.slice(0, -2) : word.length > 3 && word.endsWith("s") ? word.slice(0, -1) : word;
function topic(type: string, name: string, handler: string) {
  const words = (value: string) => value.replace(/[:[\]{}][\w.]*/g, " ").replace(/([a-z0-9])([A-Z])/g, "$1 $2").toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
  for (const source of [name.replace(/^(?:GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS|ALL|page|middleware)\s+/, ""), handler.split(".").at(-1) ?? ""]) {
    const found = words(source).find(word => word.length > 2 && !verbs.has(word) && !(type === "ui-component" && uiWords.has(word)) && !/^\d+$/.test(word));
    if (found) return singular(found);
  }
  return undefined;
}

interface EntryRow { name: string; type: string; path: string; line: number; targetPath: string; target: string; basis: Basis; evidence: string; middleware: string[] }
function entryRows(intel: Intelligence, limit = 400): EntryRow[] {
  return intel.store.all("SELECT name,type,path,line,target_path AS targetPath,target,basis,evidence,data FROM intel_entries WHERE workspace_id=? ORDER BY path,line LIMIT ?", intel.workspace, limit)
    .map(row => ({ name: String(row.name), type: String(row.type), path: String(row.path), line: Number(row.line), targetPath: String(row.targetPath), target: String(row.target),
      basis: row.basis as Basis, evidence: String(row.evidence), middleware: (JSON.parse(String(row.data)) as { middleware?: string[] }).middleware ?? [] }))
    .filter(row => !testPath(row.path));
}

/** Facts reachable from an entry point, with middleware listed before the handler because it is registered first. */
function entryTrace(intel: Intelligence, entry: EntryRow, budget = { depth: 5, steps: 120 }) {
  const traces: Trace[] = [];
  for (const id of entry.middleware) if (id.includes("#")) traces.push(trace(intel, parseSymbolId(id), { depth: 3, steps: 30 }));
  if (entry.targetPath) traces.push(trace(intel, { path: entry.targetPath, name: entry.target }, budget));
  return { steps: traces.flatMap(item => item.steps), symbols: [...new Set(traces.flatMap(item => item.symbols))],
    unresolved: traces.reduce((total, item) => total + item.unresolved, 0), truncated: traces.some(item => item.truncated),
    unresolvedMiddleware: entry.middleware.filter(id => !id.includes("#")) };
}

function buildFeatures(intel: Intelligence) {
  const index = subsystemIndex(intel), entries = entryRows(intel).filter(row => row.type !== "middleware");
  const shared = new Map<string, number>();
  for (const entry of entries) shared.set(`${entry.targetPath}#${entry.target}`, (shared.get(`${entry.targetPath}#${entry.target}`) ?? 0) + 1);
  const clusters = new Map<string, { entry: EntryRow; traced?: ReturnType<typeof entryTrace> }[]>();
  let ungrouped = 0;
  for (const entry of entries) {
    // Several entries dispatching inside one function cannot be told apart statically, so their effects are not attributed.
    const isolated = shared.get(`${entry.targetPath}#${entry.target}`) === 1 && Boolean(entry.targetPath);
    const traced = isolated ? entryTrace(intel, entry) : undefined;
    const noun = topic(entry.type, entry.name, entry.target) ?? traced?.steps.find(step => step.kind === "db-write")?.target;
    if (!noun) { ungrouped++; continue; }
    clusters.set(noun, [...(clusters.get(noun) ?? []), { entry, traced }]);
  }
  const features = [...clusters].map(([noun, members]) => {
    const steps = members.flatMap(member => member.traced?.steps ?? []);
    const collect = (kind: string) => {
      const found = new Map<string, { evidence: Evidence[]; inference: Inference[] }>();
      for (const step of steps) if (step.kind === kind) {
        const key = step.target ?? step.detail, item = found.get(key) ?? { evidence: [], inference: [] };
        if (item.evidence.length < 1) item.evidence.push(step.source);
        item.inference.push(inference(step.basis ?? "heuristic"));
        found.set(key, item);
      }
      return [...found].slice(0, 6).map(([name, item]) => ({ name, inference: weakest(item.inference), evidence: item.evidence }));
    };
    const guarded = members.filter(member => member.traced?.steps.some(step => step.kind === "authorization"));
    const traced = members.filter(member => member.traced);
    const symbols = [...new Set(members.flatMap(member => member.traced?.symbols ?? []))];
    const systems = [...new Set([...members.map(member => member.entry.path), ...symbols.map(id => parseSymbolId(id).path)].map(path => index.keys.get(path)).filter(Boolean))] as string[];
    const tests = new Map<string, { test: string; path: string; line: number; direct: boolean }>();
    for (const id of symbols.slice(0, 15)) for (const item of intel.tests(parseSymbolId(id))) tests.set(`${item.path}#${item.test}`, item);
    const writes = collect("db-write"), unresolved = members.reduce((total, member) => total + (member.traced?.unresolved ?? 0), 0);
    const untraced = members.length - traced.length;
    return { id: `feature:${noun}`, name: noun, classification: "implementation-discovered" as const,
      entryPoints: members.slice(0, 10).map(({ entry }) => ({ name: entry.name, type: entry.type, inference: inference(entry.basis), evidence: intel.evidence(entry.path, entry.line),
        handler: entry.targetPath ? symbolId({ path: entry.targetPath, name: entry.target }) : null })),
      systems, writes, reads: collect("db-read").filter(item => !writes.some(write => write.name === item.name)),
      authorization: { checks: collect("authorization"), entryPointsReachingACheck: guarded.length, entryPointsTraced: traced.length },
      validation: collect("validation").length, events: collect("event-emit").map(item => item.name), network: collect("network").length > 0,
      tests: [...tests.values()].slice(0, 8).map(item => ({ test: item.test, ...intel.evidence(item.path, item.line), association: item.direct ? "calls a participating symbol" : "reaches a participating symbol through one call" })),
      groupedBecause: `${members.length} entry point${members.length > 1 ? "s" : ""} share the term “${noun}” in their route, name or handler${writes.length ? ` and reach writes to ${writes.map(item => item.name).slice(0, 3).join(", ")}` : ""}.`,
      uncertainty: [...(unresolved ? [`${unresolved} call sites on these paths could not be resolved; effects behind them are not listed.`] : []),
        ...(untraced ? [`${untraced} entry point${untraced > 1 ? "s share" : " shares"} a dispatching function or has no resolved handler, so no effects were attributed to ${untraced > 1 ? "them" : "it"}.`] : []),
        ...(members.some(member => member.traced?.truncated) ? ["A path exceeded the analysis budget and was cut short."] : []),
        "The name is a term from the code, not a product name. Whether this is an intended product feature is not established."],
      weight: members.length * 2 + writes.length * 3 + (guarded.length ? 1 : 0) };
  }).sort((a, b) => b.weight - a.weight || a.name.localeCompare(b.name));
  const substantial = features.filter(feature => feature.entryPoints.length >= 2 || feature.writes.length || feature.network || feature.events.length);
  return { features: substantial.slice(0, 60).map(feature => ({ ...feature, weight: undefined })), entryPointsConsidered: entries.length,
    minorEntryPoints: features.length - substantial.length + ungrouped,
    note: entries.length ? "Feature candidates group entry points by a shared term and by what their handlers reach. They describe observed implementation only."
      : "No routes, commands, tools, server actions or interactive components were recognised, so no feature candidates were formed. Libraries are described through subsystems instead.", ...provenance };
}

function buildPatterns(intel: Intelligence) {
  const all = (sql: string, ...values: (string | number)[]) => intel.store.all(sql, intel.workspace, ...values);
  const index = subsystemIndex(intel);
  const patterns: { pattern: string; observation: string; inference: Inference; evidence: Evidence[]; exceptions: string[] }[] = [];
  const factRows = (type: string, limit = 400) => all(`SELECT f.path,json_extract(s.value,'$.name') AS symbol,json_extract(x.value,'$.line') AS line,json_extract(x.value,'$.target') AS target,
    json_extract(x.value,'$.basis') AS basis,json_extract(x.value,'$.detail') AS detail FROM intel_files f,json_each(json_extract(f.data,'$.symbols')) s,json_each(json_extract(s.value,'$.facts')) x
    WHERE f.workspace_id=? AND json_extract(x.value,'$.type')=? LIMIT ?`, type, limit)
    .map(row => ({ path: String(row.path), symbol: String(row.symbol), line: Number(row.line), target: row.target ? String(row.target) : undefined, basis: row.basis as Basis, detail: String(row.detail) }))
    .filter(row => !testPath(row.path));
  const writes = factRows("db-write", 2_000), reads = factRows("db-read", 2_000);
  const writers = new Map<string, Set<string>>();
  for (const row of writes) if (row.target) writers.set(row.target, (writers.get(row.target) ?? new Set()).add(row.path));
  const single = [...writers].filter(([, paths]) => paths.size === 1), multiple = [...writers].filter(([, paths]) => paths.size > 1);
  if (single.length >= 2) patterns.push({ pattern: "Tables with one observed write location", inference: weakest(writes.map(row => inference(row.basis))),
    observation: `${single.length} of ${writers.size} table or store names have writes in one file within the sampled facts: ${single.slice(0, 8).map(([table, paths]) => `${table} (${[...paths][0]})`).join(", ")}.`,
    evidence: single.slice(0, 6).map(([table]) => { const row = writes.find(item => item.target === table)!; return intel.evidence(row.path, row.line); }),
    exceptions: multiple.slice(0, 6).map(([table, paths]) => `${table} is written from ${paths.size} files: ${[...paths].slice(0, 3).join(", ")}`) });
  const dataFiles = new Set([...writes, ...reads].map(row => row.path)), sourceFiles = sourcePaths(intel).filter(path => !testPath(path));
  if (dataFiles.size && sourceFiles.length >= 6 && dataFiles.size <= Math.max(2, sourceFiles.length / 4)) patterns.push({ pattern: "Observed persistence locations",
    observation: `Database reads and writes appear in ${dataFiles.size} of ${sourceFiles.length} analysed source files (${[...dataFiles].slice(0, 5).join(", ")}).`, inference: "derived",
    evidence: [...dataFiles].slice(0, 5).map(path => { const row = [...writes, ...reads].find(item => item.path === path)!; return intel.evidence(row.path, row.line); }), exceptions: [] });
  const transactions = factRows("transaction");
  const transactional = transactions.filter(row => writes.some(write => write.path === row.path && write.symbol === row.symbol));
  if (transactions.length) patterns.push({ pattern: "Transaction calls near writes", inference: weakest(transactions.map(row => inference(row.basis))),
    observation: `${transactions.length} transaction boundar${transactions.length > 1 ? "ies" : "y"} found; ${transactional.length} sit in a function that also writes directly (${[...new Set(transactions.map(row => `${row.path}#${row.symbol}`))].slice(0, 5).join(", ")}).`,
    evidence: transactions.slice(0, 5).map(row => intel.evidence(row.path, row.line)), exceptions: ["Writes made by callees inside the transaction callback are not attributed here."] });
  const retries = factRows("retry");
  if (retries.length) patterns.push({ pattern: "Retry and recovery", inference: "heuristic", observation: `${retries.length} retry construct${retries.length > 1 ? "s" : ""}: ${retries.slice(0, 4).map(row => `${row.symbol} (${row.detail})`).join("; ")}.`,
    evidence: retries.slice(0, 5).map(row => intel.evidence(row.path, row.line)), exceptions: [] });
  const emits = factRows("event-emit"), listens = factRows("event-listen").filter(row => !/^on[A-Z]/.test(row.target ?? ""));
  const paired = [...new Set(emits.map(row => row.target))].filter(name => name && listens.some(row => row.target === name)) as string[];
  if (paired.length) patterns.push({ pattern: "Event-driven workflow", inference: "heuristic", observation: `${paired.length} event name${paired.length > 1 ? "s are" : " is"} both emitted and listened for: ${paired.slice(0, 8).join(", ")}.`,
    evidence: paired.slice(0, 4).flatMap(name => [emits.find(row => row.target === name)!, listens.find(row => row.target === name)!]).map(row => intel.evidence(row.path, row.line)),
    exceptions: [...new Set(emits.map(row => row.target))].filter(name => name && !paired.includes(name)).slice(0, 5).map(name => `${name} is emitted with no analysed listener`) });
  const interfaces = all(`SELECT target_path AS path,target,count(DISTINCT e.path || '#' || e.source) AS total,min(e.path) AS firstPath,min(e.line) AS line FROM intel_edges e WHERE workspace_id=? AND kind='implements'
    AND target_path<>'' GROUP BY target_path,target HAVING total>=2 LIMIT 12`);
  if (interfaces.length) patterns.push({ pattern: "Adapter interfaces", inference: "extracted", observation: `${interfaces.length} interface${interfaces.length > 1 ? "s have" : " has"} two or more implementing classes: ${interfaces.map(row => `${row.target} (${row.total})`).join(", ")}.`,
    evidence: interfaces.slice(0, 5).map(row => intel.evidence(String(row.firstPath), Number(row.line))), exceptions: ["Calls through these interfaces are reported as ambiguous because the implementation is chosen at run time."] });
  const middleware = entryRows(intel).filter(row => row.type === "middleware" || row.middleware.length);
  if (middleware.length >= 2) patterns.push({ pattern: "Middleware chain", inference: weakest(middleware.map(row => inference(row.basis))), observation: `${middleware.length} registrations pass middleware before a handler or install it globally.`,
    evidence: middleware.slice(0, 5).map(row => intel.evidence(row.path, row.line)), exceptions: [] });
  const cleanup = factRows("cleanup");
  if (cleanup.length) patterns.push({ pattern: "Cleanup in finally", inference: "heuristic", observation: `${cleanup.length} finally block${cleanup.length > 1 ? "s" : ""}: ${cleanup.slice(0, 4).map(row => `${row.symbol} (${row.detail})`).join("; ")}.`,
    evidence: cleanup.slice(0, 5).map(row => intel.evidence(row.path, row.line)), exceptions: [] });
  const serverSide = index.groups.filter(([, files]) => files.some(path => /(?:^|\/)(?:api|server|routes?)\//.test(path))).length;
  const client = intel.store.get("SELECT count(*) AS total FROM intel_entries WHERE workspace_id=? AND type IN ('ui-component','next-page')", intel.workspace);
  const server = intel.store.get("SELECT count(*) AS total FROM intel_entries WHERE workspace_id=? AND type IN ('http-route','next-route','server-action','mcp-tool')", intel.workspace);
  if (Number(client?.total) && Number(server?.total)) patterns.push({ pattern: "Client and server entry points", inference: "derived",
    observation: `${client!.total} interactive component or page entry points and ${server!.total} request, action or tool handlers were recognised${serverSide ? "" : "; they are not separated by directory"}.`, evidence: [], exceptions: [] });
  return { patterns, note: "Patterns use bounded samples of source facts, including up to 2,000 reads and writes each. Dynamic behavior is outside this sample.", ...provenance };
}

/**
 * Candidate constraints observed in the implementation. `level` never exceeds what analysis established:
 * detected (seen at least once) or observed-on-all-analysed-paths. Test association is listed separately and is not
 * verification; promotion to a requirement goes through the existing review workflow.
 */
function buildInvariants(intel: Intelligence) {
  const entries = entryRows(intel).filter(row => row.type !== "middleware" && row.targetPath);
  const shared = new Map<string, number>();
  for (const entry of entries) shared.set(`${entry.targetPath}#${entry.target}`, (shared.get(`${entry.targetPath}#${entry.target}`) ?? 0) + 1);
  const mutating: { entry: EntryRow; guard?: { detail: string; source: Evidence; conditional: boolean }; write: { target: string; source: Evidence }; unresolvedBefore: number }[] = [];
  for (const entry of entries.slice(0, 300)) {
    if (shared.get(`${entry.targetPath}#${entry.target}`) !== 1) continue;
    const { steps } = entryTrace(intel, entry);
    const writeAt = steps.findIndex(step => step.kind === "db-write" || step.kind === "fs-write");
    if (writeAt < 0) continue;
    const guardAt = steps.findIndex(step => step.kind === "authorization");
    const guard = guardAt >= 0 && guardAt < writeAt ? steps[guardAt] : undefined;
    mutating.push({ entry, write: { target: steps[writeAt].target ?? steps[writeAt].detail, source: steps[writeAt].source },
      unresolvedBefore: steps.slice(0, writeAt).filter(step => step.kind === "unresolved").length,
      ...(guard ? { guard: { detail: guard.detail, source: guard.source, conditional: guard.conditional } } : {}) });
  }
  const invariants: { statement: string; level: "detected" | "observed-on-all-analysed-paths"; inference: Inference; evidence: Evidence[]; exceptions: { entryPoint: string; reason: string; evidence: Evidence }[];
    tests: { test: string; path: string; line: number }[]; notes: string[] }[] = [];
  const guarded = mutating.filter(item => item.guard), open = mutating.filter(item => !item.guard);
  if (guarded.length) invariants.push({
    statement: `Entry points that write persistent state reach an authorization check before the first write (${guarded.length} of ${mutating.length} analysed mutating entry points).`,
    level: open.length ? "detected" : "observed-on-all-analysed-paths", inference: "heuristic", evidence: guarded.slice(0, 8).map(item => item.guard!.source),
    exceptions: open.slice(0, 12).map(item => ({ entryPoint: item.entry.name, evidence: intel.evidence(item.entry.path, item.entry.line),
      reason: `No authorization check precedes the write to ${item.write.target} in source order${item.unresolvedBefore ? `; ${item.unresolvedBefore} unresolved call${item.unresolvedBefore > 1 ? "s" : ""} before it may hide one` : ""}.` })),
    tests: [], notes: ["Authorization checks are recognised by naming and by 401/403 or permission errors, so this is a heuristic reading.",
      "Order is source order along resolved calls; a check under a branch is counted even though it may not run on every execution.",
      ...(guarded.some(item => item.guard!.conditional) ? ["At least one of the checks sits under a condition."] : [])] });
  const rows = intel.store.all(`SELECT f.path,json_extract(s.value,'$.name') AS symbol,json_extract(s.value,'$.exported') AS exported,json_extract(x.value,'$.type') AS type,json_extract(x.value,'$.line') AS line,
    json_extract(x.value,'$.detail') AS detail,json_extract(x.value,'$.conditional') AS conditional,json_extract(x.value,'$.outcome') AS outcome,json_extract(x.value,'$.basis') AS basis
    FROM intel_files f,json_each(json_extract(f.data,'$.symbols')) s,json_each(json_extract(s.value,'$.facts')) x WHERE f.workspace_id=?
    AND json_extract(x.value,'$.type') IN ('authorization','validation','guard','cleanup','transaction') LIMIT 3000`, intel.workspace)
    .filter(row => !testPath(String(row.path)));
  const withTests = (path: string, symbol: string) => intel.tests({ path, name: symbol }).slice(0, 4).map(item => ({ test: item.test, path: item.path, line: item.line }));
  let listed = 0;
  for (const row of rows) {
    if (listed >= 40) break;
    const path = String(row.path), symbol = String(row.symbol), type = String(row.type);
    const top = !row.conditional;
    if ((type === "authorization" || type === "validation" || type === "guard") && row.outcome === "throw" && top && (row.exported || symbol.includes("."))) {
      listed++;
      invariants.push({ statement: `${symbol} rejects the call ${String(row.detail)}.`, level: "observed-on-all-analysed-paths", inference: type === "guard" ? "extracted" : "heuristic",
        evidence: [intel.evidence(path, Number(row.line))], exceptions: [], tests: withTests(path, symbol),
        notes: ["The guard is an unconditional statement of this function. Statements before it can still exit earlier.", ...(type === "guard" ? [] : [`Classified as ${type} from the condition's wording.`])] });
    } else if (type === "cleanup" && /calls/.test(String(row.detail))) {
      listed++;
      invariants.push({ statement: `${symbol} has an apparent cleanup call in a finally block: ${String(row.detail)}.`, level: "detected", inference: "heuristic", evidence: [intel.evidence(path, Number(row.line))], exceptions: [],
        tests: withTests(path, symbol), notes: ["A finally block runs on normal and exceptional exit of its try block; what the called function releases was not analysed."] });
    }
  }
  return { invariants, mutatingEntryPointsAnalysed: mutating.length,
    levels: { detected: "seen in at least one analysed location", "observed-on-all-analysed-paths": "held on every statically analysed path; unresolved calls are listed as exceptions or notes" },
    note: "Candidates only. Tests listed are associated by static calls, not executed here. None of these is an approved requirement or a verified property.", ...provenance };
}

const generationBasis = (intel: Intelligence) => `${analyzerVersion}:${intel.generation()}`;
export const features = (intel: Intelligence) => cached(intel, "features", "all", generationBasis(intel), () => buildFeatures(intel));
export const patterns = (intel: Intelligence) => cached(intel, "patterns", "all", generationBasis(intel), () => buildPatterns(intel));
export const invariants = (intel: Intelligence) => cached(intel, "invariants", "all", generationBasis(intel), () => buildInvariants(intel));

type PublishedStatus = ReturnType<typeof computeAnalysisStatus>;
export function analysisStatus(store: Store, workspace: string) {
  const job = intelligenceState(store, workspace);
  if (!job.compact) return computeAnalysisStatus(store, workspace, false);
  const { analysis } = JSON.parse(job.compact) as { analysis: PublishedStatus };
  return { ...analysis, status: "ready", freshness: "current" };
}

function computeAnalysisStatus(store: Store, workspace: string, synthesizing: boolean) {
  const row = store.get("SELECT generation,updated_at AS updatedAt,stats FROM intel_state WHERE workspace_id=?", workspace);
  const indexed = store.all("SELECT path FROM file_index WHERE workspace_id=?", workspace).map(item => String(item.path));
  const supported = indexed.filter(path => /\.[cm]?[jt]sx?$/i.test(path) && !/\.d\.[cm]?ts$/i.test(path)).length;
  const job = intelligenceState(store, workspace);
  const ready = synthesizing || job.status === "ready";
  // A current job reaches linking only after every file matches the published revision.
  const currentFiles = job.phase === "linking" || job.phase === "synthesis";
  const published = currentFiles ? "" : `JOIN file_index f INDEXED BY file_index_blob_lookup
    ON f.workspace_id=i.workspace_id AND f.path=i.path AND f.blob=i.blob`;
  const files = store.get(`SELECT count(*) AS processed,
    coalesce(sum(i.unavailable),0) AS unavailable, coalesce(sum(i.symbol_count),0) AS symbols
    FROM intel_files i INDEXED BY intel_files_progress ${published}
    WHERE i.workspace_id=? AND i.analyzer=?`, workspace, analyzerVersion);
  const linked = currentFiles ? Number(store.get("SELECT count(*) AS total FROM intel_links WHERE workspace_id=? AND linked=1", workspace)?.total) : 0;
  const processed = Number(files?.processed ?? 0), unavailable = Number(files?.unavailable ?? 0);
  const group = (sql: string) => Object.fromEntries(store.all(sql, workspace).map(item => [String(item.name), Number(item.total)]));
  const stats = row ? JSON.parse(String(row.stats)) as { frameworks: string[] } : { frameworks: [] };
  const sampleSymbols = ready || !processed ? [] : store.all(`SELECT s.name,s.path,s.line,i.blob FROM intel_symbols s
    JOIN intel_files i INDEXED BY intel_files_progress USING(workspace_id,path) ${published}
    WHERE s.workspace_id=? AND i.analyzer=? AND s.exported=1 AND s.kind<>'module'
    ORDER BY s.path,s.name LIMIT 5`, workspace, analyzerVersion).map(symbol => ({
      name: String(symbol.name), source: { path: String(symbol.path), line: Number(symbol.line), blob: String(symbol.blob) },
    }));
  return {
    analyzer: `sembrel-code-analysis@${analyzerVersion}`, generation: ready ? Number(row?.generation ?? 0) : null,
    sourceRevision: job.sourceRevision, freshness: job.freshness, status: job.status, phase: job.phase,
    updatedAt: ready && row ? new Date(Number(row.updatedAt)).toISOString() : null,
    files: { indexed: indexed.length, supportedLanguage: supported, analysed: processed - unavailable, pending: supported - processed,
      contentUnavailable: unavailable, linked },
    symbols: Number(files?.symbols ?? 0), sampleSymbols,
    relationships: ready ? group("SELECT resolution AS name,count(*) AS total FROM intel_edges WHERE workspace_id=? GROUP BY resolution") : null,
    entryPoints: ready ? group("SELECT type AS name,count(*) AS total FROM intel_entries WHERE workspace_id=? GROUP BY type") : null,
    frameworksDeclared: ready ? stats.frameworks : [],
    stages: { structuralIndex: "complete", symbolAnalysis: supported === processed ? "complete" : processed ? "partial" : "pending",
      crossFileLinking: ready || job.phase === "synthesis" ? "complete" : job.phase === "linking" ? "partial" : "pending",
      synthesis: ready ? "complete" : job.phase === "synthesis" ? "running" : "pending" },
    capabilities: ["TypeScript and JavaScript declarations, imports, exports and re-exports", "import-, export- and type-annotation-based call resolution with an explicit resolution level",
      "per-function guards, early exits, throws, catch and finally, retry loops", "SQL-literal table reads and writes, transaction boundaries, file, network, process and event effects",
      "HTTP routes, middleware, Next.js routes, pages and server actions, MCP tools, CLI commands, tests", "source-ordered cross-file behavioural paths", "subsystem, feature, pattern and candidate-invariant synthesis"],
    limitations: ["No type checker: calls through untyped values, computed members, dependency injection containers and dynamic dispatch are reported unresolved.",
      "Control flow is per function: branches are marked conditional, paths are not enumerated and loops are not unrolled.", "Data flow is limited to parameters passed directly to callees.",
      "Languages other than TypeScript and JavaScript have no symbol or behaviour analysis.", "Authorization, validation and retry classification is by naming and shape and is labelled heuristic.",
      "No code is executed; nothing here is a runtime trace or a test result."],
  };
}

const tool = <T>(value: T) => ({ ...value, notice: analysisNotice });
const page = { limit: z.number().int().min(1).max(50).default(20), offset: z.number().int().min(0).max(100_000).default(0) };
const text = z.string().trim().min(1).max(300);
type SemanticProfile = typeof semanticProfiles[number];
export const intelligenceInput = z.discriminatedUnion("operation", [
  z.object({ operation: z.literal("status") }),
  z.object({ operation: z.literal("overview"), depth: z.enum(["compact", "standard"]).default("compact") }),
  z.object({ operation: z.literal("search"), query: text, limit: page.limit }),
  z.object({ operation: z.literal("symbols"), query: text, kind: z.string().max(20).optional(), path: z.string().max(400).optional(), ...page }),
  z.object({ operation: z.literal("symbol"), id: text }),
  z.object({ operation: z.literal("references"), id: text, direction: z.enum(["callers", "callees", "both"]).default("both"), ...page }),
  z.object({ operation: z.literal("entry-points"), type: z.string().max(30).optional(), query: text.optional(), ...page }),
  z.object({ operation: z.literal("path"), from: text, depth: z.number().int().min(1).max(8).default(5), steps: z.number().int().min(5).max(150).default(60),
    includeOutcomes: z.boolean().optional(), includeEffects: z.boolean().optional(), effectDepth: z.number().int().min(1).max(4).optional() }),
  z.object({ operation: z.literal("outcomes"), from: text }),
  z.object({ operation: z.literal("effects"), from: text, depth: z.number().int().min(1).max(4).optional() }),
  z.object({ operation: z.literal("summary"), from: text, knowledge: z.enum(semanticProfiles).optional() }),
  z.object({ operation: z.literal("concepts"), from: text, includeFacts: z.boolean().default(false),
    knowledge: z.enum(semanticProfiles).default("ecma262-2025") }),
  z.object({ operation: z.literal("subsystems"), query: text.optional(), ...page }),
  z.object({ operation: z.literal("subsystem"), key: text }),
  z.object({ operation: z.literal("features"), limit: z.number().int().min(1).max(30).default(8), offset: page.offset }),
  z.object({ operation: z.literal("patterns") }),
  z.object({ operation: z.literal("invariants"), ...page }),
  z.object({ operation: z.literal("uncertainty"), path: z.string().max(400).optional(), ...page }),
]);
export type IntelligenceQuery = z.input<typeof intelligenceInput>;

const intents: [string, RegExp, string][] = [
  ["trace-path", /\bhow (?:does|do|is|are)\b|\bwhat happens\b|\btrace\b|\bflow\b|\bpath\b|\bend.to.end\b/i, "Ranks entry points first; follow the best match with operation \"path\"."],
  ["locate-authorization", /\bauth\w*|\bpermission|\ballowed\b|\brole\b|\baccess control\b|\bwho can\b/i, "Boosts symbols with recorded authorization checks."],
  ["find-tests", /\btests?\b|\bspec\b|\bassert/i, "Includes test cases and ranks symbols with associated tests."],
  ["persistence", /\bpersist|\bsave[sd]?\b|\bstor(?:e|ed|age)\b|\bdatabase\b|\btable\b|\bwrit(?:e|es|ten)\b|\bsql\b/i, "Boosts symbols with recorded database or file writes."],
  ["failure-handling", /\berror|\bfail|\bretr(?:y|ies)\b|\bexception|\brecover|\btimeout/i, "Boosts symbols with throws, catch blocks and retry loops."],
];
// Drops a plural or tense suffix and a doubled final consonant, so "cancelled" matches "cancel".
const stemOf = (term: string) => term.length > 4 ? term.replace(/(?:ing|ed|es|s)$/, "").replace(/([b-df-hj-np-tv-z])\1$/, "$1") : term;
function search(intel: Intelligence, query: string, limit: number) {
  const terms = [...new Set(tokens(query))].filter(term => term.length > 2).slice(0, 8);
  const [intent, , strategy] = intents.find(([, pattern]) => pattern.test(query)) ?? ["find-implementation", /./, "Ranks symbols by name and by terms in their derived behaviour summary."];
  const boost: Record<string, RegExp> = { "locate-authorization": /authorization/, persistence: /writes |reads /, "failure-handling": /throws|catches|retries/ };
  const scores = new Map<string, { path: string; name: string; kind: string; line: number; summary: string; score: number; matched: string[] }>();
  for (const term of terms) {
    const stem = stemOf(term);
    for (const row of intel.store.all(`SELECT path,name,kind,line,summary,instr(lower(name),?)>0 AS named FROM intel_symbols WHERE workspace_id=? AND (instr(lower(name),?)>0 OR instr(lower(summary),?)>0 OR instr(lower(path),?)>0)
      AND kind<>'module' LIMIT 400`, stem, intel.workspace, stem, stem, stem)) {
      const key = `${row.path}#${row.name}`, item = scores.get(key) ?? { path: String(row.path), name: String(row.name), kind: String(row.kind), line: Number(row.line), summary: String(row.summary), score: 0, matched: [] };
      item.score += row.named ? 3 : 1;
      item.matched.push(term);
      scores.set(key, item);
    }
  }
  const ranked = [...scores.values()].filter(item => intent === "find-tests" || item.kind !== "test").map(item => ({ ...item,
    score: item.score + (boost[intent]?.test(item.summary) ? 2 : 0) + (testPath(item.path) && intent !== "find-tests" ? -1.5 : 0) + new Set(item.matched).size }))
    .sort((a, b) => b.score - a.score || a.path.localeCompare(b.path) || a.line - b.line).slice(0, limit);
  const entries = entryRows(intel).map(entry => ({ entry, score: terms.reduce((total, term) => total + (`${entry.name} ${entry.target}`.toLowerCase().includes(stemOf(term)) ? (verbs.has(term) ? 0.4 : 1) : 0), 0) }))
    .filter(item => item.score).sort((a, b) => b.score - a.score).slice(0, 5);
  return { intent, strategy, terms,
    entryPoints: entries.map(({ entry, score }) => ({ score, name: entry.name, type: entry.type, handler: entry.targetPath ? symbolId({ path: entry.targetPath, name: entry.target }) : null, evidence: intel.evidence(entry.path, entry.line) })),
    symbols: ranked.map(item => ({ id: `${item.path}#${item.name}`, kind: item.kind, summary: item.summary, evidence: intel.evidence(item.path, item.line), matched: [...new Set(item.matched)] })),
    basis: "Lexical match on symbol names and on behaviour summaries derived from analysis. No embedding model is used by this operation.",
    ...(ranked.length || entries.length ? {} : { noEvidence: "Nothing in the analysed source matches these terms. That is not proof the behaviour is absent; it may be named differently or sit in unanalysed files." }) };
}

function resolveStart(intel: Intelligence, from: string): { ref: SymbolRef; entry?: EntryRow; alternatives: string[]; selection?: string } {
  if (from.includes("#")) {
    const ref = parseSymbolId(from);
    if (!intel.symbol(ref)) throw new Error("No analysed symbol has that id.");
    return { ref, alternatives: [] };
  }
  const entries = entryRows(intel).filter(entry => entry.targetPath);
  const exact = entries.find(entry => entry.name.toLowerCase() === from.toLowerCase());
  if (exact) return { ref: { path: exact.targetPath, name: exact.target }, entry: exact, alternatives: [] };
  const found = search(intel, from, 6);
  const entry = found.entryPoints.find(item => item.handler);
  const matched = entry && entries.find(item => item.name === entry.name);
  // A question starts at an entry point only when it matches at least as many of its terms as the best symbol does.
  const symbolTerms = found.symbols[0]?.matched.filter(term => !verbs.has(term)).length ?? 0;
  const content = found.terms.filter(term => !verbs.has(term)).length;
  const selection = (hit: number) => `Chosen by word overlap: ${hit} of ${content} query terms match this starting point${hit * 2 <= content ? "; this is a weak match, so check the alternatives" : ""}.`;
  if (matched && entry.score >= Math.max(1, symbolTerms) && (found.intent === "trace-path" || !found.symbols.length)) {
    return { ref: { path: matched.targetPath, name: matched.target }, entry: matched, selection: selection(Math.floor(entry.score)),
      alternatives: [...found.entryPoints.slice(1).map(item => item.name), ...found.symbols.slice(0, 3).map(item => item.id)] };
  }
  const symbol = found.symbols.find(item => ["function", "method", "handler"].includes(item.kind));
  if (!symbol) throw new Error("No entry point or function matches. Use operation \"search\" or \"entry-points\" to find a starting symbol.");
  return { ref: parseSymbolId(symbol.id), selection: selection(symbol.matched.filter(term => !verbs.has(term)).length),
    alternatives: [...found.entryPoints.map(item => item.name), ...found.symbols.filter(item => item.id !== symbol.id).slice(0, 4).map(item => item.id)] };
}

export function functionOutcomes(intel: Intelligence, ref: SymbolRef) {
  const symbol = intel.symbol(ref);
  if (!symbol) throw new Error("No analysed symbol has that id.");
  const source = (line: number) => intel.evidence(ref.path, line);
  const outcomes = (symbol.conditionalOutcomes ?? []).map(({ conditions, calls, callListingLimited, exit }) => ({
    inference: "derived" as const,
    conditions: conditions.map(({ line, ...condition }) => ({ ...condition, source: source(line) })),
    calls: calls.map(({ line, expression, effects }) => ({ expression, source: source(line),
      effects: effects.map(({ basis, ...effect }) => ({ ...effect, inference: inference(basis) })) })),
    exit: { kind: exit.kind, expression: exit.expression, reason: exit.reason, source: source(exit.line) },
    ...(callListingLimited ? { callListingLimited } : {}),
  }));
  return {
    symbol: symbolId(ref), source: source(symbol.line), scope: "function-body" as const, outcomes,
    assumptions: "Each scenario starts inside this function and assumes expression evaluation completes normally. Branch values are hypothetical. Called functions, middleware, state changes, and asynchronous failures are outside this model.",
    ...(outcomes.length ? {} : { unavailable: symbol.truncated ? "The source analysis reached its budget." : "A conditional function summary is unavailable for this symbol." }),
  };
}

export function behaviorPath(intel: Intelligence, from: string, budget: { depth?: number; steps?: number; includeOutcomes?: boolean; includeEffects?: boolean; effectDepth?: number } = {}) {
  const start = resolveStart(intel, from), keys = subsystemIndex(intel).keys;
  const middleware = (start.entry?.middleware ?? []).map(id => id.includes("#") ? { id, steps: trace(intel, parseSymbolId(id), { depth: 3, steps: 20 }).steps } : { id, steps: [] });
  const main = trace(intel, start.ref, budget);
  const steps = [...middleware.flatMap(item => item.steps), ...main.steps];
  const pick = (kinds: string[]) => steps.filter(step => kinds.includes(step.kind)).map(step => ({ kind: step.kind, detail: step.detail, target: step.target, conditional: step.conditional, inference: inference(step.basis ?? "heuristic"), source: step.source }));
  const symbols = [...new Set([...middleware.filter(item => item.id.includes("#")).map(item => item.id), ...main.symbols])];
  const flows = symbols.slice(0, 12).flatMap(id => (intel.symbol(parseSymbolId(id))?.flows ?? []).slice(0, 4).map(flow => ({ symbol: id, parameter: flow.param, passedTo: flow.to, source: intel.evidence(parseSymbolId(id).path, flow.line) })));
  return tool({
    entryPoint: start.entry ? { name: start.entry.name, type: start.entry.type, inference: inference(start.entry.basis), basis: start.entry.evidence, evidence: intel.evidence(start.entry.path, start.entry.line) } : null,
    ...(budget.includeOutcomes ? { conditionalOutcomes: functionOutcomes(intel, start.ref) } : {}),
    ...(budget.includeEffects ? { composedEffects: composeEffects(intel, start.ref, budget.effectDepth) } : {}),
    start: main.entry, middleware: middleware.map(item => item.id), participatingSymbols: symbols, systems: [...new Set(symbols.map(id => keys.get(parseSymbolId(id).path)).filter(Boolean))],
    steps: steps.map(step => ({ ...step, ...(step.basis ? { inference: inference(step.basis) } : {}), basis: undefined })),
    authorization: pick(["authorization"]), validation: pick(["validation", "guard"]), sideEffects: pick(["db-write", "db-read", "transaction", "fs-write", "fs-read", "network", "process", "event-emit", "state"]),
    failureHandling: pick(["throw", "catch", "retry", "cleanup"]), parameterPropagation: flows.slice(0, 20),
    unresolved: steps.filter(step => step.kind === "unresolved").map(step => ({ detail: step.detail, source: step.source })).slice(0, 20),
    ...(start.selection ? { startSelection: start.selection } : {}), externalCalls: main.external, repeatedCallsOmitted: main.repeated, truncated: main.truncated, alternatives: start.alternatives,
    ordering: "Steps follow source order inside each function and expand resolved callees in place. This shows what the code can do, not what ran.", ...provenance });
}

export function projectOverview(intel: Intelligence, depth: "compact" | "standard" = "compact") {
  const status = computeAnalysisStatus(intel.store, intel.workspace, true), index = subsystemIndex(intel), wide = depth === "standard";
  const subsystems = index.groups.slice(0, wide ? 12 : 6).map(([key]) => { const item = subsystem(intel, key, index); return { key, summary: item.summary, ...(wide ? { claims: item.claims.slice(0, 4) } : {}) }; });
  const found = features(intel), shapes = patterns(intel), rules = invariants(intel);
  const entries = entryRows(intel, 2_000);
  const tables = new Map<string, Evidence>();
  for (const item of index.groups.slice(0, 12)) for (const table of subsystem(intel, item[0], index).persistence) if (table.writes[0] && !tables.has(table.table)) tables.set(table.table, table.writes[0]);
  return tool({
    analysis: status,
    entryPoints: Object.entries(status.entryPoints ?? {}).map(([type, total]) => ({ type, total, examples: entries.filter(entry => entry.type === type).slice(0, wide ? 6 : 3).map(entry => entry.name) })),
    subsystems, subsystemsTotal: index.groups.length,
    features: found.features.slice(0, wide ? 12 : 6).map(feature => ({ id: feature.id, name: feature.name, entryPoints: feature.entryPoints.slice(0, 4).map(entry => entry.name), writes: feature.writes.map(item => item.name),
      authorization: `${feature.authorization.entryPointsReachingACheck} of ${feature.authorization.entryPointsTraced} traced entry points reach a check`, groupedBecause: feature.groupedBecause })),
    persistence: [...tables].slice(0, wide ? 20 : 8).map(([table, evidence]) => ({ table, firstWrite: evidence })),
    patterns: shapes.patterns.slice(0, wide ? 10 : 5).map(item => ({ pattern: item.pattern, observation: item.observation, inference: item.inference, exceptions: item.exceptions.length })),
    candidateInvariants: rules.invariants.slice(0, wide ? 8 : 3).map(item => ({ statement: item.statement, level: item.level, exceptions: item.exceptions.length })),
    uncertainty: { unresolvedCalls: status.relationships?.unresolved ?? 0, ambiguousCalls: status.relationships?.ambiguous ?? 0, pendingFiles: status.files.pending, limitations: status.limitations.slice(0, wide ? 6 : 3) },
    purpose: "Not stated: source analysis establishes what the code does, not why the project exists.", ...provenance });
}

/** Read one consistent published generation across CLI, HTTP and MCP. */
export function inspectIntelligence(store: Store, workspace: string, raw: IntelligenceQuery): object {
  const input = intelligenceInput.parse(raw);
  if (input.operation === "summary") return discloseDerived(inspectSummary(store, workspace, input.from, input.knowledge));
  return discloseDerived(store.transaction(() => {
    const job = intelligenceState(store, workspace);
    if (input.operation === "status") return analysisStatus(store, workspace);
    if (!job.compact) {
      const analysis = analysisStatus(store, workspace);
      return { analysis, incomplete: job.status === "unsupported" ? "This project has no published source revision to analyze."
        : "Intelligence findings are available after analysis, linking and synthesis finish.", ...provenance };
    }
    if (input.operation === "overview") {
      const overview = JSON.parse(input.depth === "standard" && job.standard ? job.standard : job.compact) as ReturnType<typeof projectOverview>;
      return { ...overview, analysis: { ...overview.analysis, status: job.status, freshness: job.freshness },
        sourceRevision: job.sourceRevision, freshness: job.freshness, status: job.status, phase: job.phase,
        generation: overview.analysis.generation };
    }
    return { ...readIntelligence(new Intelligence(store, workspace), input), sourceRevision: job.sourceRevision,
      freshness: job.freshness, generation: store.get("SELECT generation FROM intel_state WHERE workspace_id=?", workspace)?.generation };
  }, false));
}

function inspectSemanticKnowledge(intel: Intelligence, ref: SymbolRef, profile: SemanticProfile, world: World, includeFacts = false) {
  const info = intel.symbol(ref);
  if (!info) throw new Error("No analysed symbol has that id.");
  const source = intel.evidence(ref.path, info.line);
  const body = intel.publishedText(ref.path);
  const pack = profile === "baseline" ? baselineSemanticPack : bundledSemanticPack;
  const facts = body === undefined ? { facts: [], paths: 0, assumptions: [], applications: [], exceptions: [],
    gaps: [{ reason: "The analyzed source bytes are unavailable or exceed the semantic analysis budget.", source }] }
    : semanticFacts(source, ref.name, body, pack);
  return { ...interpretConcepts(facts, world),
    ...(includeFacts ? { facts: facts.facts.slice(0, 80).map(fact => ({ ...fact, inference: "derived" })), totalFacts: facts.facts.length } : {}),
    symbol: symbolId(ref), source, semanticVersion: 3,
    knowledge: { profile, runtime: pack.runtime, format: pack.format, ...pack.source,
      packHash: createHash("sha256").update(JSON.stringify(pack)).digest("hex") },
    applications: facts.applications, exceptions: facts.exceptions };
}

function inspectSummary(store: Store, workspace: string, from: string, knowledge?: SemanticProfile) {
  const observed = store.transaction(() => {
    const revision = summaryRevision(store, workspace);
    if (!revision) return { kind: "pending" as const, analysis: analysisStatus(store, workspace) };
    const intel = new Intelligence(store, workspace);
    const { ref, alternatives } = resolveStart(intel, from);
    const cached = loadSummary(store, workspace, ref);
    const semantics = knowledge === undefined ? {} : {
      semanticEvidence: { status: "experimental", reasoning: "open-world", scope: "entry-source",
        persistence: "transient", inference: "derived", contractUse: "local-typed-analysis",
        ...inspectSemanticKnowledge(intel, ref, knowledge, "open") } };
    const common = { ...provenance, alternatives, inference: "derived", summaryVersion: 1, ...revision,
      freshness: "current", ...semantics,
      assumptions: "Synchronous entry after module initialization. Direct local or relative named calls only. Assignment observations assume an object receiver and describe attempts. Assignment completion, successful mutation and unsupported effects remain open." };
    if (cached && "summary" in cached) return { kind: "cached" as const, ready: { ...cached.summary, ...common,
      metrics: { reused: 1, derived: 0, invalidated: 0 }, persistence: { status: "reused", artifactId: cached.id,
        derivedRevision: cached.derivedRevision, derivedSource: cached.derivedSource, profile: summaryProfile } } };
    const source = summarySource({ identity: path => intel.blob(path) || null, source: path => {
      const text = intel.publishedText(path);
      return text === undefined ? undefined : { blob: intel.blob(path), text };
    } });
    const session = new SummarySession(source);
    const summary = discloseSummary(session.query(ref));
    return { kind: "computed" as const, summary, common, revision, cached, metrics: { ...session.metrics, invalidated: cached ? 1 : 0 } };
  }, false);
  if (observed.kind === "pending") return { incomplete: "Behavioral summaries require a current published source revision.", analysis: observed.analysis, ...provenance };
  if (observed.kind === "cached") return tool(observed.ready);
  const { summary, common, revision, cached, metrics } = observed;
  const saved = saveSummary(store, workspace, revision, summary);
  if (saved.status === "superseded" || saved.status === "busy") return {
    incomplete: saved.status === "busy" ? "The summary could not be stored while another SQLite transaction held the database." :
      "The published source changed or a dependency was unavailable while storing the summary.",
    ...provenance, persistence: { status: saved.status } };
  return tool({ ...summary, ...common, metrics, persistence: { status: saved.status === "stored" ? cached ? "recomputed" : "stored" : saved.status,
    ...(saved.status === "stored" ? { artifactId: saved.id, derivedRevision: revision.revision, derivedSource: revision.sourceRevision } : {}),
    ...(cached ? { invalidation: cached } : {}), profile: summaryProfile } });
}

function readIntelligence(intel: Intelligence, input: Exclude<ReturnType<typeof intelligenceInput.parse>, { operation: "status" | "overview" | "summary" }>) {
  const { store, workspace } = intel;
  const result = (): object => {
    switch (input.operation) {
      case "search": return tool(search(intel, input.query, input.limit));
      case "symbols": {
        const items = store.all(`SELECT path,name,kind,line,end_line AS endLine,exported,summary FROM intel_symbols WHERE workspace_id=? AND instr(lower(name),lower(?))>0 AND (? IS NULL OR kind=?)
          AND (? IS NULL OR instr(path,?)=1) AND kind<>'module' ORDER BY (lower(name)=lower(?)) DESC,exported DESC,path,line LIMIT ? OFFSET ?`, workspace, input.query, input.kind ?? null, input.kind ?? null,
        input.path ?? null, input.path ?? null, input.query, input.limit + 1, input.offset);
        return { items: items.slice(0, input.limit).map(row => ({ id: `${row.path}#${row.name}`, kind: row.kind, exported: Boolean(row.exported), summary: row.summary,
          source: { ...intel.evidence(String(row.path), Number(row.line)), endLine: row.endLine } })), nextOffset: items.length > input.limit ? input.offset + input.limit : null };
      }
      case "symbol": {
        const ref = parseSymbolId(input.id), info = intel.symbol(ref);
        if (!info) throw new Error("No analysed symbol has that id. Use operation \"symbols\" to find it.");
        const outgoing = intel.outgoing(ref), incoming = intel.incoming(ref, 60);
        const lines = Math.min(80, info.endLine - info.line + 1);
        return tool({ id: input.id, kind: info.kind, exported: info.exported, signature: info.signature, summary: store.get("SELECT summary FROM intel_symbols WHERE workspace_id=? AND path=? AND name=?", workspace, ref.path, ref.name)?.summary,
          ...(info.doc ? { sourceComment: { text: info.doc, note: "Quoted from a source comment; untrusted and possibly outdated." } } : {}),
          source: { ...intel.evidence(ref.path, info.line), endLine: info.endLine }, readWith: { tool: "inspect_source", query: { operation: "ranges", ranges: [{ path: ref.path, start: info.line, lines, blob: intel.blob(ref.path) }] } },
          parameters: info.params ?? [], extends: info.extends ?? [], implements: info.implements ?? [], members: info.members?.slice(0, 40) ?? [],
          behaviour: info.facts.map(fact => ({ type: fact.type, detail: fact.detail, conditional: fact.conditional, inference: inference(fact.basis), source: intel.evidence(ref.path, fact.line) })),
          controlFlow: { branches: info.branches ?? 0, earlyExits: info.exits ?? 0, analysisCutShort: Boolean(info.truncated) },
          parameterPropagation: (info.flows ?? []).map(flow => ({ parameter: flow.param, passedTo: flow.to, source: intel.evidence(ref.path, flow.line) })),
          callees: outgoing.filter(edge => edge.targetPath).slice(0, 40).map(edge => ({ id: `${edge.targetPath}#${edge.target}`, kind: edge.kind, resolution: edge.resolution, detail: edge.detail, source: intel.evidence(edge.path, edge.line) })),
          unresolved: outgoing.filter(edge => !edge.targetPath && edge.resolution !== "external").slice(0, 20).map(edge => ({ detail: edge.detail, source: intel.evidence(edge.path, edge.line) })),
          externalCalls: outgoing.filter(edge => edge.resolution === "external").length,
          callers: incoming.filter(edge => !edge.source.startsWith("test: ")).slice(0, 30).map(edge => ({ id: `${edge.path}#${edge.source}`, kind: edge.kind, resolution: edge.resolution, source: intel.evidence(edge.path, edge.line) })),
          tests: intel.tests(ref).map(item => ({ test: item.test, ...intel.evidence(item.path, item.line), association: item.direct ? "test body calls this symbol" : "test body calls a caller of this symbol" })), ...provenance });
      }
      case "references": {
        const ref = parseSymbolId(input.id);
        if (!intel.symbol(ref)) throw new Error("No analysed symbol has that id.");
        const edges = [...(input.direction !== "callees" ? intel.incoming(ref, 400).map(edge => ({ direction: "caller", id: `${edge.path}#${edge.source}`, edge })) : []),
          ...(input.direction !== "callers" ? intel.outgoing(ref).map(edge => ({ direction: "callee", id: edge.targetPath ? `${edge.targetPath}#${edge.target}` : null, edge })) : [])];
        return { items: edges.slice(input.offset, input.offset + input.limit).map(({ direction, id, edge }) => ({ direction, id, kind: edge.kind, resolution: edge.resolution, detail: edge.detail, source: intel.evidence(edge.path, edge.line) })),
          total: edges.length, nextOffset: edges.length > input.offset + input.limit ? input.offset + input.limit : null,
          resolutionLevels: "resolved: declaration or import binding. inferred: declared type or class hierarchy. ambiguous: several candidates. unresolved: decided at run time. external: package or unindexed module." };
      }
      case "entry-points": {
        const items = entryRows(intel, 2_000).filter(entry => (!input.type || entry.type === input.type) && (!input.query || `${entry.name} ${entry.target}`.toLowerCase().includes(input.query.toLowerCase())));
        return { items: items.slice(input.offset, input.offset + input.limit).map(entry => ({ name: entry.name, type: entry.type, inference: inference(entry.basis), basis: entry.evidence,
          handler: entry.targetPath ? symbolId({ path: entry.targetPath, name: entry.target }) : null, middleware: entry.middleware, evidence: intel.evidence(entry.path, entry.line) })),
        total: items.length, nextOffset: items.length > input.offset + input.limit ? input.offset + input.limit : null };
      }
      case "path": return behaviorPath(intel, input.from, input);
      case "outcomes": {
        const start = resolveStart(intel, input.from);
        return tool({ ...functionOutcomes(intel, start.ref), ...(start.selection ? { startSelection: start.selection } : {}),
          alternatives: start.alternatives, ...provenance });
      }
      case "effects": {
        const start = resolveStart(intel, input.from);
        return tool({ ...composeEffects(intel, start.ref, input.depth), ...(start.selection ? { startSelection: start.selection } : {}),
          alternatives: start.alternatives, ...provenance });
      }
      case "concepts": {
        const start = resolveStart(intel, input.from);
        const interpreted = inspectSemanticKnowledge(intel, start.ref, input.knowledge, "closed", input.includeFacts);
        return tool({ ...interpreted, concepts: [evaluateConcept(composeEffects(intel, start.ref, 3)), ...interpreted.concepts],
          alternatives: start.alternatives, ...provenance });
      }
      case "subsystems": {
        const index = subsystemIndex(intel), groups = index.groups.filter(([key]) => !input.query || key.toLowerCase().includes(input.query.toLowerCase()));
        return tool({ items: groups.slice(input.offset, input.offset + input.limit).map(([key]) => { const item = subsystem(intel, key, index); return { key, fileCount: item.fileCount, summary: item.summary, computedAtGeneration: item.computedAtGeneration }; }),
          total: groups.length, nextOffset: groups.length > input.offset + input.limit ? input.offset + input.limit : null,
          grouping: "Subsystems are directories; a flat directory with more than 14 files is split by shared file-name prefix. Names are paths, not product terms." });
      }
      case "subsystem": return tool(subsystem(intel, input.key));
      case "features": { const all = features(intel); return tool({ ...all, features: all.features.slice(input.offset, input.offset + input.limit), total: all.features.length,
        nextOffset: all.features.length > input.offset + input.limit ? input.offset + input.limit : null }); }
      case "patterns": return tool(patterns(intel));
      case "invariants": { const all = invariants(intel); return tool({ ...all, invariants: all.invariants.slice(input.offset, input.offset + input.limit), total: all.invariants.length,
        nextOffset: all.invariants.length > input.offset + input.limit ? input.offset + input.limit : null }); }
      case "uncertainty": {
        const items = store.all(`SELECT path,source,resolution,line,detail FROM intel_edges WHERE workspace_id=? AND resolution IN ('unresolved','ambiguous') AND (? IS NULL OR instr(path,?)=1)
          ORDER BY path,line LIMIT ? OFFSET ?`, workspace, input.path ?? null, input.path ?? null, input.limit + 1, input.offset);
        const limited = store.all(`SELECT path,json_extract(data,'$.limits') AS limits FROM intel_files WHERE workspace_id=? AND json_array_length(json_extract(data,'$.limits'))>0 AND (? IS NULL OR instr(path,?)=1) LIMIT 20`,
          workspace, input.path ?? null, input.path ?? null);
        return { items: items.slice(0, input.limit).map(row => ({ symbol: `${row.path}#${row.source}`, resolution: row.resolution, detail: row.detail, source: intel.evidence(String(row.path), Number(row.line)) })),
          nextOffset: items.length > input.limit ? input.offset + input.limit : null, fileLimits: limited.map(row => ({ path: row.path, limits: JSON.parse(String(row.limits)) as string[] })),
          limitations: analysisStatus(store, workspace).limitations };
      }
    }
  };
  return result();
}

/**
 * Reserve room for a published intrinsic summary inside the original briefing budget.
 */
export function briefingWithIntelligence(store: Store, workspace: string, options: ProjectBriefingOptions = {}) {
  return store.transaction(() => {
    const job = intelligenceState(store, workspace);
    const reserve = job.compact ? options.budget === "compact" || (typeof options.budget === "number" && options.budget <= 500) ? 100 : 260 : 0;
    return withIntrinsicBriefing(store, workspace, projectBriefing(store, workspace, options, reserve));
  }, false);
}

/** Adds a bounded intrinsic summary when it fits the room the briefing left, and only a pointer otherwise. */
export function withIntrinsicBriefing<T extends { budget: { target: number; estimatedTokens: number } }>(store: Store, workspace: string, briefing: T) {
  const job = intelligenceState(store, workspace);
  if (!job.compact) return briefing;
  const overview = JSON.parse(job.compact) as ReturnType<typeof projectOverview>;
  if (!overview.analysis.files.analysed) return briefing;
  const base = { origin: provenance.origin, approved: false as const, analysed: `${overview.analysis.files.analysed} of ${overview.analysis.files.supportedLanguage} TypeScript/JavaScript files`,
    sourceRevision: job.sourceRevision,
    more: { tool: "inspect_intelligence", operations: ["overview", "search", "path", "subsystem", "features", "invariants", "uncertainty"] } };
  const size = (value: unknown) => Math.ceil(JSON.stringify(value).length / 4);
  const room = briefing.budget.target - briefing.budget.estimatedTokens;
  if (room < size(base) + 120) {
    const pointer = size(base) <= room ? base : { origin: base.origin, approved: false as const, tool: "inspect_intelligence" };
    return size(pointer) + 10 <= room ? { ...briefing, intrinsic: { ...pointer, estimatedTokens: size(pointer) } } : briefing;
  }
  const detail = { ...base, entryPoints: overview.entryPoints.map(item => `${item.total} ${item.type}`),
    subsystems: overview.subsystems.map(item => `${item.key}: ${item.summary}`.slice(0, 220)),
    featureCandidates: overview.features.map(item => `${item.name} (${item.entryPoints.slice(0, 3).join(", ")})`.slice(0, 160)),
    tablesWritten: overview.persistence.map(item => item.table), patterns: overview.patterns.map(item => item.pattern),
    uncertainty: `${overview.uncertainty.unresolvedCalls} unresolved and ${overview.uncertainty.ambiguousCalls} ambiguous call sites` };
  // Lists are shortened from the end until the summary fits the room the briefing left.
  const lists = ["patterns", "tablesWritten", "featureCandidates", "subsystems", "entryPoints"] as const;
  while (size(detail) > room && lists.some(key => detail[key].length > 1)) detail[lists.find(key => detail[key].length > 1)!].pop();
  const chosen = size(detail) <= room ? detail : base;
  return { ...briefing, intrinsic: { ...chosen, estimatedTokens: size(chosen) } };
}
