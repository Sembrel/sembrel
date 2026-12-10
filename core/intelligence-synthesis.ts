import { createHash } from "node:crypto";
import { posix } from "node:path";
import { z } from "zod";
import { architectureAnswer, architectureQuestion, architectureRevision } from "./architecture-investigation.ts";
import { declaredBoundaries } from "./declared-boundaries.ts";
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
import type { Evidence, MiddlewareRegistration, SymbolRef, Trace } from "./intelligence.ts";
import { words } from "./task-context.ts";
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

const cached = <T>(intel: Intelligence, kind: string, key: string, basis: string, build: () => T): T & { computedAtGeneration: number; knowledgeStatus: "reused" | "computed" } => {
  const row = intel.store.get("SELECT basis,generation,data FROM intel_synthesis WHERE workspace_id=? AND kind=? AND key=?", intel.workspace, kind, key);
  if (row && row.basis === basis) return { ...(JSON.parse(String(row.data)) as T), computedAtGeneration: Number(row.generation), knowledgeStatus: "reused" };
  const data = build(), generation = intel.generation();
  intel.cacheSynthesis?.(() => {
    const payload = JSON.stringify(discloseDerived(data));
    if (kind === "architecture" && Buffer.byteLength(payload) > 96_000) return;
    intel.store.run(`INSERT INTO intel_synthesis VALUES (?,?,?,?,?,?) ON CONFLICT(workspace_id,kind,key) DO UPDATE SET basis=excluded.basis,
      generation=excluded.generation,data=excluded.data`, intel.workspace, kind, key, basis, generation, payload);
    if (kind === "architecture") intel.store.run(`DELETE FROM intel_synthesis WHERE workspace_id=? AND kind=? AND key IN
      (SELECT key FROM intel_synthesis WHERE workspace_id=? AND kind=? ORDER BY generation DESC,key LIMIT -1 OFFSET 32)`,
    intel.workspace, kind, intel.workspace, kind);
  });
  return { ...data, computedAtGeneration: generation, knowledgeStatus: "computed" };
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
  const analysed = members.slice(0, 80);
  if (!analysed.length) throw new Error("No analysed files in this subsystem.");
  const marks = placeholders(analysed);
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
    AND resolution IN ('resolved','inferred') GROUP BY path,source ORDER BY links DESC LIMIT 13`, intel.workspace, ...analysed)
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
  if (read.length) claims.push({ claim: `Reads ${read.map(([name]) => name).slice(0, 8).join(", ")} in the sampled source.`, inference: weakest(read.flatMap(([, value]) => value.inference)), evidence: read.flatMap(([, value]) => value.reads.slice(0, 1)).slice(0, 6) });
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
    tests.length ? `${Math.min(tests.length, 12)} test associations shown.` : ""].filter(Boolean).join(" ");
  return { key, files: members.slice(0, 40), fileCount: members.length, filesConsidered: analysed.length, symbols, summary, claims, entryPoints, dependsOn, dependents,
    persistence: [...tables].slice(0, 20).map(([table, value]) => ({ table, reads: value.reads, writes: value.writes, inference: weakest(value.inference) })),
    tests: tests.slice(0, 12), testsLimited: tests.length > 12,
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
  if (!members?.length) throw new Error("No analysed subsystem has that key. List subsystems first.");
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

interface EntryRow { name: string; type: string; path: string; line: number; targetPath: string; target: string; basis: Basis; evidence: string; middleware: string[]; middlewareRegistrations: MiddlewareRegistration[] }
const entryColumns = "name,type,path,line,target_path AS targetPath,target,basis,evidence,data";
function parseEntry(row: Record<string, unknown>): EntryRow {
  const data = JSON.parse(String(row.data)) as Partial<Pick<EntryRow, "middleware" | "middlewareRegistrations">>;
  return { name: String(row.name), type: String(row.type), path: String(row.path), line: Number(row.line),
    targetPath: String(row.targetPath), target: String(row.target), basis: row.basis as Basis, evidence: String(row.evidence),
    middleware: data.middleware ?? [], middlewareRegistrations: data.middlewareRegistrations ?? [] };
}

function entryRows(intel: Intelligence, limit = 400): EntryRow[] {
  return intel.store.all(`SELECT ${entryColumns} FROM intel_entries WHERE workspace_id=? ORDER BY path,line LIMIT ?`, intel.workspace, limit)
    .map(parseEntry).filter(row => !testPath(row.path));
}

function entriesOfType(intel: Intelligence, type: string, limit: number) {
  return intel.store.all(`SELECT ${entryColumns} FROM intel_entries WHERE workspace_id=? AND type=? ORDER BY path,line,name LIMIT ?`,
    intel.workspace, type, limit).map(parseEntry);
}

function middlewareFor(entry: EntryRow) {
  return [...entry.middlewareRegistrations.flatMap(item => item.status === "applicable" && item.handler ? [item.handler] : []), ...entry.middleware];
}

/** Facts reachable from an entry point, with middleware listed before the handler because it is registered first. */
function entryTrace(intel: Intelligence, entry: EntryRow, budget = { depth: 5, steps: 120 }) {
  const traces: Trace[] = [];
  for (const id of middlewareFor(entry)) if (id.includes("#")) traces.push(trace(intel, parseSymbolId(id), { depth: 3, steps: 30 }));
  if (entry.targetPath) traces.push(trace(intel, { path: entry.targetPath, name: entry.target }, budget));
  return { steps: traces.flatMap(item => item.steps), symbols: [...new Set(traces.flatMap(item => item.symbols))],
    unresolved: traces.reduce((total, item) => total + item.unresolved, 0), truncated: traces.some(item => item.truncated),
    incomplete: traces.some(item => item.truncated || item.unresolved || item.external) ||
      entry.middleware.some(id => !id.includes("#")) || entry.middlewareRegistrations.some(item => item.status === "potential"),
    unresolvedMiddleware: entry.middleware.filter(id => !id.includes("#")) };
}

function buildFeatures(intel: Intelligence) {
  const index = subsystemIndex(intel);
  const types = intel.store.all("SELECT DISTINCT type FROM intel_entries WHERE workspace_id=? AND type<>'middleware' ORDER BY type",
    intel.workspace).map(item => String(item.type));
  const entries = types.flatMap(type => entriesOfType(intel, type, 40).filter(row => !testPath(row.path)));
  const shared = new Map<string, number>();
  for (const entry of entries) shared.set(`${entry.targetPath}#${entry.target}`, (shared.get(`${entry.targetPath}#${entry.target}`) ?? 0) + 1);
  type Member = { entry: EntryRow; traced?: ReturnType<typeof entryTrace> };
  const clusters = new Map<string, Member[]>(), eventClusters = new Map<string, { members: Member[]; topics: Set<string | undefined> }>();
  let ungrouped = 0;
  let traces = 0;
  for (const entry of entries) {
    // Several entries dispatching inside one function cannot be told apart statically, so their effects are not attributed.
    const isolated = shared.get(`${entry.targetPath}#${entry.target}`) === 1 && Boolean(entry.targetPath);
    const traced = isolated && traces < 96 ? entryTrace(intel, entry, { depth: 4, steps: 60 }) : undefined;
    if (traced) traces++;
    const noun = topic(entry.type, entry.name, entry.target) ?? traced?.steps.find(step => step.kind === "db-write")?.target;
    const member = { entry, traced };
    for (const event of new Set(traced?.steps.filter(step => step.kind === "event-emit" && step.target).map(step => step.target!))) {
      const cluster = eventClusters.get(event) ?? { members: [], topics: new Set() };
      cluster.members.push(member);
      cluster.topics.add(noun);
      eventClusters.set(event, cluster);
    }
    if (!noun) { ungrouped++; continue; }
    clusters.set(noun, [...(clusters.get(noun) ?? []), member]);
  }
  // Names propose clusters. Common implementation scope or a shared,
  // source-cited persistence observation keeps the entries in the same group.
  const connected = (a: Member, b: Member) => {
    const left = a.entry.targetPath, right = b.entry.targetPath;
    if (left && right && index.keys.get(left) && index.keys.get(left) === index.keys.get(right)) return true;
    return a.traced?.steps.some(step => /^db-/.test(step.kind) && step.target &&
      b.traced?.steps.some(other => other.target === step.target && /^db-/.test(other.kind) && other.source.path === step.source.path));
  };
  const scoped = [...clusters].flatMap(([name, members]) => {
    const groups: Member[][] = [];
    for (const member of members) {
      const matching = groups.filter(group => group.some(item => connected(member, item)));
      const combined = [member, ...matching.flat()];
      for (const group of matching) groups.splice(groups.indexOf(group), 1);
      groups.push(combined);
    }
    return groups.map((group, index) => ({ name, members: group, event: false, suffix: index ? `:${index + 1}` : "" }));
  });
  const features = [
    ...scoped,
    ...[...eventClusters].filter(([, { members, topics }]) => members.length >= 2 && (topics.size >= 2 || topics.has(undefined)))
      .map(([name, { members }]) => ({ name, members, event: true, suffix: "" })),
  ].map(({ name: noun, members, event, suffix }) => {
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
    const scopeUnknown = members.filter(member => !guarded.includes(member) && (!member.traced || member.traced.incomplete)).length;
    const symbols = [...new Set(members.flatMap(member => member.traced?.symbols ?? []))];
    const systems = [...new Set([...members.map(member => member.entry.path), ...symbols.map(id => parseSymbolId(id).path)].map(path => index.keys.get(path)).filter(Boolean))] as string[];
    const tests = new Map<string, { test: string; path: string; line: number; direct: boolean }>();
    for (const id of symbols.slice(0, 15)) for (const item of intel.tests(parseSymbolId(id))) tests.set(`${item.path}#${item.test}`, item);
    const writes = collect("db-write"), unresolved = members.reduce((total, member) => total + (member.traced?.unresolved ?? 0), 0);
    const untraced = members.length - traced.length;
    const role = members.every(({ entry }) => entry.type === "extension-lifecycle" || entry.type === "scheduled-job") ? "lifecycle" :
      event || members.every(({ entry }) => entry.type === "event-listener") ? "event mechanism" :
      members.every(({ entry }) => entry.type === "service-registration") ? "service" :
      members.every(({ entry }) => /^(?:mcp-|ipc-handler|message-handler)/.test(entry.type)) ? "integration boundary" :
      writes.length || members.length > 1 && tests.size ? "capability candidate" : "implementation lead";
    return { id: event ? `feature:event:${noun}` : `feature:${noun}${suffix}`, name: event ? `Event: ${noun}` : noun, classification: "implementation-discovered" as const, role,
      entryPoints: members.slice(0, 10).map(({ entry }) => ({ name: entry.name, type: entry.type, inference: inference(entry.basis), evidence: intel.evidence(entry.path, entry.line),
        handler: entry.targetPath ? symbolId({ path: entry.targetPath, name: entry.target }) : null })),
      systems, writes, reads: collect("db-read").filter(item => !writes.some(write => write.name === item.name)),
      authorization: { checks: collect("authorization"), entryPointsReachingACheck: guarded.length, entryPointsTraced: traced.length,
        scopeUnknown, notObserved: members.length - guarded.length - scopeUnknown },
      validation: collect("validation").length, events: collect("event-emit").map(item => item.name), network: collect("network").length > 0,
      tests: [...tests.values()].slice(0, 8).map(item => ({ test: item.test, ...intel.evidence(item.path, item.line), association: item.direct ? "calls a participating symbol" : "reaches a participating symbol through one call" })),
      groupedBecause: event ? `${members.length} distinct entry-point traces contain calls that appear to emit the literal event “${noun}”. Shared emitter identity and delivery are unverified.`
        : `${members.length} entry point${members.length > 1 ? "s share implementation scope or a cited data observation around" : " was sampled for"} “${noun}”${writes.length ? ` and reach writes to ${writes.map(item => item.name).slice(0, 3).join(", ")}` : ""}.`,
      uncertainty: [...(unresolved ? [`${unresolved} call sites on these paths could not be resolved; effects behind them are not listed.`] : []),
        ...(untraced ? [`${untraced} entry point${untraced > 1 ? "s share" : " shares"} a dispatching function or has no resolved handler, so no effects were attributed to ${untraced > 1 ? "them" : "it"}.`] : []),
        ...(members.some(member => member.traced?.truncated) ? ["A path exceeded the analysis budget and was cut short."] : []),
        "The name is a term from the code, not a product name. Whether this is an intended product feature is not established."],
      weight: members.length * 2 + writes.length * 3 + (guarded.length ? 1 : 0) };
  }).sort((a, b) => b.weight - a.weight || a.name.localeCompare(b.name));
  const substantial = features.filter(feature => feature.entryPoints.length >= 2 || feature.writes.length || feature.network || feature.events.length);
  return { features: substantial.slice(0, 60).map(feature => ({ ...feature, weight: undefined })), entryPointsConsidered: entries.length,
    minorEntryPoints: features.filter(feature => !feature.id.startsWith("feature:event:")).length - substantial.filter(feature => !feature.id.startsWith("feature:event:")).length + ungrouped,
    note: entries.length ? "Capability and implementation leads use up to 40 registrations per kind and up to 96 traces. A shared name proposes a group. Implementation scope or cited data effects support keeping it together."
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
    observation: `Sampled database facts cite ${dataFiles.size.toLocaleString()} files. This investigation excludes test files and samples up to 2,000 read and 2,000 write facts; the analysis index contains ${sourceFiles.length.toLocaleString()} non-test source files.`, inference: "derived",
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
    exceptions: [...new Set(emits.map(row => row.target))].filter(name => name && !paired.includes(name)).slice(0, 5).map(name => `No listener for ${name} was found in the sample`) });
  const interfaces = all(`SELECT target_path AS path,target,count(DISTINCT e.path || '#' || e.source) AS total,min(e.path) AS firstPath,min(e.line) AS line FROM intel_edges e WHERE workspace_id=? AND kind='implements'
    AND target_path<>'' GROUP BY target_path,target HAVING total>=2 LIMIT 12`);
  if (interfaces.length) patterns.push({ pattern: "Adapter interfaces", inference: "extracted", observation: `${interfaces.length} interface${interfaces.length > 1 ? "s have" : " has"} two or more implementing classes: ${interfaces.map(row => `${row.target} (${row.total})`).join(", ")}.`,
    evidence: interfaces.slice(0, 5).map(row => intel.evidence(String(row.firstPath), Number(row.line))), exceptions: ["An interface may have multiple possible implementations. The applicable implementation depends on the receiver."] });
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
    statement: `Entry points that write persistent state: an apparent authorization check was observed before a write in ${guarded.length} of ${mutating.length} sampled traces.`,
    level: "detected", inference: "heuristic", evidence: guarded.slice(0, 8).map(item => item.guard!.source),
    exceptions: open.slice(0, 12).map(item => ({ entryPoint: item.entry.name, evidence: intel.evidence(item.entry.path, item.entry.line),
      reason: `No authorization check was observed before the write to ${item.write.target}${item.unresolvedBefore ? `; ${item.unresolvedBefore} unresolved call${item.unresolvedBefore > 1 ? "s" : ""} before it may hide one` : ""}.` })),
    tests: [], notes: ["Authorization checks are recognised by naming and by 401/403 or permission errors, so this is a heuristic reading.",
      "Order is source order along resolved calls; a check under a branch is counted even though it may not run on every execution.",
      ...(guarded.some(item => item.guard!.conditional) ? ["At least one of the checks sits under a condition."] : [])] });
  const rows = intel.store.all(`SELECT f.path,json_extract(s.value,'$.name') AS symbol,json_extract(s.value,'$.exported') AS exported,json_extract(x.value,'$.type') AS type,json_extract(x.value,'$.line') AS line,
    json_extract(x.value,'$.detail') AS detail,json_extract(x.value,'$.conditional') AS conditional,json_extract(x.value,'$.outcome') AS outcome,json_extract(x.value,'$.basis') AS basis
    FROM intel_files f,json_each(json_extract(f.data,'$.symbols')) s,json_each(json_extract(s.value,'$.facts')) x WHERE f.workspace_id=?
    AND json_extract(x.value,'$.type') IN ('authorization','validation','guard','cleanup','transaction') LIMIT 3000`, intel.workspace)
    .filter(row => !testPath(String(row.path)));
  const withTests = (path: string, symbol: string) => intel.tests({ path, name: symbol }).slice(0, 4).map(item => ({ test: item.test, path: item.path, line: item.line }));
  const candidates = new Map<string, typeof rows>();
  for (const row of rows) {
    const group = posix.dirname(String(row.path));
    const bucket = candidates.get(group);
    if (bucket) bucket.push(row); else candidates.set(group, [row]);
  }
  const ranked = [...candidates.values()].flatMap(bucket => bucket.map((row, index) => ({ row, index })))
    .sort((a, b) => a.index - b.index);
  let listed = 0;
  for (const { row } of ranked) {
    if (listed >= 40) break;
    const path = String(row.path), symbol = String(row.symbol), type = String(row.type);
    const top = !row.conditional;
    if ((type === "authorization" || type === "validation" || type === "guard") && row.outcome === "throw" && top && (row.exported || symbol.includes("."))) {
      listed++;
      invariants.push({ statement: `${symbol} has a rejection guard: ${String(row.detail)}.`, level: "detected", inference: type === "guard" ? "extracted" : "heuristic",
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
    note: "Up to 40 local candidates selected across directories from a sample of 3,000 facts, plus any shared entry-point observation. Tests listed are associated by static calls, not executed here. None of these is an approved requirement or a verified property.", ...provenance };
}

const generationBasis = (intel: Intelligence) => `${analyzerVersion}:${intel.generation()}`;
export const features = (intel: Intelligence) => cached(intel, "features", "all", `2:${generationBasis(intel)}`, () => buildFeatures(intel));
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
  const edgeCounts = ready ? store.all(`SELECT resolution AS name,count(*) AS total,
    sum(kind IN ('calls','instantiates')) AS calls FROM intel_edges WHERE workspace_id=? GROUP BY resolution`, workspace) : null;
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
    relationships: edgeCounts && Object.fromEntries(edgeCounts.map(item => [String(item.name), Number(item.total)])),
    callRelationships: edgeCounts && Object.fromEntries(edgeCounts.map(item => [String(item.name), Number(item.calls)])),
    entryPoints: ready ? group("SELECT type AS name,count(*) AS total FROM intel_entries WHERE workspace_id=? GROUP BY type") : null,
    frameworksDeclared: ready ? stats.frameworks : [],
    stages: { structuralIndex: "complete", symbolAnalysis: supported === processed ? "complete" : processed ? "partial" : "pending",
      crossFileLinking: ready || job.phase === "synthesis" ? "complete" : job.phase === "linking" ? "partial" : "pending",
      synthesis: ready ? "complete" : job.phase === "synthesis" ? "running" : "pending" },
    capabilities: ["TypeScript and JavaScript declarations, imports, exports and re-exports", "import-, export- and type-annotation-based call resolution with an explicit resolution level",
      "per-function guards, early exits, throws, catch and finally, retry loops", "SQL-literal table reads and writes, transaction boundaries, file, network, process and event effects",
      "HTTP routes, middleware, Next.js routes, pages and server actions, MCP tools, CLI commands, Electron IPC registrations, tests", "source-ordered cross-file behavioural paths", "subsystem, feature, pattern and candidate-invariant synthesis"],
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
  z.object({ operation: z.literal("investigate"), query: text, offset: page.offset, limit: z.number().int().min(1).max(30).default(12) }),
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

const filler = new Set("how what where who which does did doing work list show read all find describe tell about explain go use please happen when get overview architecture".split(" "));
const normalize = (value: string) => value.normalize("NFKC")
  .replace(/\bmodel context protocol\b/gi, "mcp")
  .replace(/\b([A-Z]{2,})s\b/g, "$1")
  .replace(/([A-Z]+)([A-Z][a-z])/g, "$1 $2")
  .replace(/([a-z\d])([A-Z])/g, "$1 $2")
  .replace(/\bauthenticat\w*\b/gi, "authn")
  .replace(/\bauthori[sz]\w*\b/gi, "authz")
  .replace(/\b(?:stored|storage|persistence|persisted|persisting)\b/gi, "store")
  .replace(/\b(?:fail(?:s|ed|ing|ures?)?|errors?|exceptions?)\b/gi, "fail")
  .replace(/\b(?:creates?|created|creating|initiali[sz](?:e[sd]?|ing|ation))\b/gi, "create")
  .replace(/\b(?:dependencies|dependency|depends?)\b/gi, "dependency");
const queryWords = (value: string) => new Set([...words(normalize(value))].map(term =>
  term.length > 5 && /(?:ed|ing)$/.test(term)
    ? term.replace(/(?:ed|ing)$/, "").replace(/([b-df-hj-np-tv-z])\1$/, "$1").replace(/^stor$/, "store")
    : term));
const catalog: { terms: RegExp; type: string; domain?: string }[] = [
  { terms: /\bentry points?\b/i, type: "entry-points" },
  { terms: /\btools?\b/i, type: "mcp-tool", domain: "mcp" }, { terms: /\bservers?\b/i, type: "mcp-server", domain: "mcp" },
  { terms: /\b(?:routes?|endpoints?)\b/i, type: "http-route" }, { terms: /\bcommands?\b/i, type: "command" },
  { terms: /\bmiddleware\b/i, type: "middleware" }, { terms: /\b(?:channels?|ipc)\b/i, type: "ipc-handler" },
  { terms: /\b(?:listeners?|events?|subscriptions?)\b/i, type: "event-listener" }, { terms: /\b(?:jobs?|schedules?|timers?)\b/i, type: "scheduled-job" },
  { terms: /\b(?:services?|providers?)\b/i, type: "service-registration" }, { terms: /\bextensions?\b/i, type: "extension-lifecycle" },
  { terms: /\b(?:ui components?|interactive components?)\b/i, type: "ui-component" },
  { terms: /\b(?:messages?|websockets?)\b/i, type: "message-handler" },
  { terms: /\b(?:external integrations?|third.party integrations?)\b/i, type: "external-integration" },
  { terms: /\b(?:background operations?|scheduled operations?)\b/i, type: "scheduled-job" },
];
const scanForms: Record<string, string[]> = { auth: ["auth", "permission", "forbidden"],
  authn: ["authenticat", "sign in", "signin", "login", "credential"],
  authz: ["authoriz", "authoris", "permission", "forbidden"],
  store: ["store", "persist", "db-read", "db-write"], fail: ["fail", "throw", "catch", "retry"],
  dependency: ["dependency", "depend"], create: ["creat", "initializ", "initialis"] };
const roleTerms = new Set(["create", "store", "fail", "auth", "authn", "authz", "dependency", "test"]);
function interpretQuestion(question: string) {
  const normalized = normalize(question);
  const content = normalized.replace(/\b[a-z]+\b/gi, term => filler.has(term.toLowerCase()) ? " " : term);
  const terms = [...queryWords(content)].slice(0, 7);
  const inventory = /\b(?:list|enumerate|show(?: me)? all|show configured|inventory|identify|discover)\b/i.test(question) ||
    /^what are (?:the )?(?:available|configured|registered)\b/i.test(question) ||
    /^which (?:available |configured |registered )?(?:routes?|endpoints?|commands?|servers?|tools?|listeners?|subscriptions?|jobs?|extensions?)\b/i.test(question);
  const type = inventory ? catalog.find(item => item.terms.test(normalized) && (!item.domain || terms.includes(item.domain)))?.type : undefined;
  const architecture = /\b(?:overview|architecture|components?)\b/i.test(question) || /\bhow\b.*\bwork(?:s)?\b/i.test(question);
  const intent = inventory ? "inventory" : terms.includes("dependency") || /\b(?:calls?|depends on|uses|used by)\b/i.test(question) ? "dependencies" :
    architecture ? "architecture" : /\b(?:how|what|where|when|why|trace)\b/i.test(question) ? "behavior" : "find-implementation";
  return { terms, intent, type, anchors: terms.filter(term => !roleTerms.has(term)) };
}

function search(intel: Intelligence, query: string, limit: number) {
  const question = interpretQuestion(query), { terms, anchors } = question;
  // Select by topic before scoring role words. One bounded SQL shortlist avoids
  // returning the first arbitrary paths that happen to contain a question verb.
  const filterTerms = (anchors.length ? anchors : terms).slice(0, 4);
  const form = (term: string) => scanForms[term] ?? [term];
  const field = (columns: string[]) => columns.map(column => `instr(lower(${column}),?)>0`).join(" OR ");
  const preselect = filterTerms.map(term => `(${form(term).map(() => field(["name", "path", "summary"])).join(" OR ")})`);
  const matchScore = filterTerms.map(term => `(${form(term).map(() => field(["name"])).join(" OR ")})`);
  const bothNames = matchScore.join("+"), anyField = preselect.join("+");
  const rows = filterTerms.length ? intel.store.all(`SELECT path,name,kind,line,summary,(${bothNames}) AS nameHits,(${anyField}) AS hits
    FROM intel_symbols WHERE workspace_id=? AND kind<>'module' AND hits>0
    ORDER BY hits DESC,nameHits DESC,exported DESC,path,line,name LIMIT 450`,
    ...filterTerms.flatMap(form), ...filterTerms.flatMap(term => form(term).flatMap(word => [word,word,word])),
    intel.workspace) : [];
  // Filter out telemetry/smoke/test symbols from generic `search()` unless the question explicitly asks about them
  const wantTelemetry = /telemetry|otel|logging|metric|survey/i.test(query);
  const wantTests = /\b(?:test|tests|spec|smoke|mock|bench)\b/i.test(query);
  const nonProd = /(?:^|\/)(?:test|tests|__tests__|spec|mock|mocks|stub|fake|fixtures?|smoke|bench|scripts?|\.github)(?:\/|$)|\.(?:test|spec|smoke|bench)\./i;
  const telem = /(?:^|\/)(?:telemetry|otel|analytics|metrics|feedbackSurvey)(?:\/|$)|telemetry|otel/i;
  const ranked = rows.flatMap(row => {
    const path = String(row.path), name = String(row.name), summary = String(row.summary), kind = String(row.kind);
    if ((testPath(path) || kind === "test" || nonProd.test(path)) && !wantTests) return [];
    const fullName = queryWords(name), callableName = queryWords(name.split(".").at(-1) ?? name), sourcePath = queryWords(path), facts = queryWords(summary);
    const matches = (term: string, set: Set<string>) => set.has(term) ||
      term === "auth" && ["authn", "authz", "permission", "credential", "forbidden"].some(word => set.has(word)) ||
      term === "authn" && ["login", "signin", "credential"].some(word => set.has(word)) ||
      term === "authz" && ["permission", "forbidden"].some(word => set.has(word)) ||
      term === "fail" && ["throw","catch","retry"].some(word => set.has(word));
    const matched = terms.filter(term => matches(term, fullName) || matches(term, sourcePath) || matches(term, facts));
    if (!matched.length || anchors.length && !anchors.some(term => matched.includes(term))) return [];
    const supported = matched.filter(term => matches(term, fullName) || matches(term, sourcePath));
    const telemetryPenalty = !wantTelemetry && (telem.test(path) || /telemetry|otel|survey/i.test(name)) ? 10 : 0;
    const score = matched.reduce((total, term) => total + (matches(term, callableName) ? 6 : matches(term, fullName) ? 4 : 0) +
      (matches(term, sourcePath) ? 2 : 0) + (matches(term, facts) ? 2 : 0), 0) - (path.startsWith(".") ? 3 : 0) - telemetryPenalty;
    return [{ id: `${path}#${name}`, kind, summary, path, name, line: Number(row.line), matched, supported, score }];
  }).sort((a, b) => b.score - a.score || b.matched.length - a.matched.length || a.id.localeCompare(b.id)).slice(0, limit);
  const entryTerms = (anchors.length ? anchors : terms).slice(0, 4);
  const entryFilters = entryTerms.map(() => "(instr(lower(name),?)>0 OR instr(lower(target),?)>0 OR instr(lower(path),?)>0 OR instr(lower(type),?)>0)");
  const entries = entryTerms.length ? intel.store.all(`SELECT ${entryColumns} FROM intel_entries WHERE workspace_id=? AND (${entryFilters.join(" OR ")})
    ORDER BY path,line LIMIT 160`, intel.workspace, ...entryTerms.flatMap(term => [term,term,term,term])).map(parseEntry)
    .filter(entry => !testPath(entry.path)).map(entry => {
      const field = queryWords(`${entry.name} ${entry.target} ${entry.path} ${entry.type}`);
      const score = terms.filter(term => field.has(term)).length;
      return { entry, score };
    }).filter(item => item.score > 0).sort((a, b) => b.score - a.score || a.entry.name.localeCompare(b.entry.name)).slice(0, 6) : [];
  return { ...question, strategy: "Ranks lexical topic matches with structural source and behavior signals. Search results are investigation leads.",
    entryPoints: entries.map(({ entry, score }) => ({ score, ...entryCard(intel, entry) })),
    symbols: ranked.map(({ path, line, name, ...item }) => ({ ...item, name, evidence: intel.evidence(path, line) })),
    basis: "Lexical and structural ranking over the published source index.",
    ...(ranked.length || entries.length ? {} : { noEvidence: "Nothing in the analyzed scope matches these terms. That is not proof the behaviour is absent. Try a component, operation, or exact identifier." }) };
}

function entryCard(intel: Intelligence, entry: EntryRow) {
  return { name: entry.name, type: entry.type, handler: entry.targetPath ? symbolId({ path: entry.targetPath, name: entry.target }) : null,
    inference: inference(entry.basis), basis: entry.evidence, evidence: intel.evidence(entry.path, entry.line) };
}

type Start = { ref: SymbolRef; entry?: EntryRow; alternatives: string[]; selection?: string };
function exactStarts(intel: Intelligence, from: string): Start[] {
  if (from.includes("#")) {
    const ref = parseSymbolId(from);
    return intel.symbol(ref) ? [{ ref, alternatives: [] }] : [];
  }
  const entries = intel.store.all(`SELECT ${entryColumns} FROM intel_entries WHERE workspace_id=? AND name=? COLLATE NOCASE
    AND target_path<>'' ORDER BY path,line LIMIT 12`, intel.workspace, from).map(parseEntry).filter(item => !testPath(item.path));
  if (entries.length) return entries.map(entry => ({ ref: { path: entry.targetPath, name: entry.target }, entry, alternatives: [] }));
  return intel.store.all(`SELECT path,name FROM intel_symbols WHERE workspace_id=? AND name=? COLLATE NOCASE
    AND kind IN ('function','method','handler','constructor') ORDER BY path LIMIT 12`, intel.workspace, from)
    .map(row => ({ ref: { path: String(row.path), name: String(row.name) }, alternatives: [] }));
}

function resolveStart(intel: Intelligence, from: string): Start {
  const exact = exactStarts(intel, from);
  if (exact.length === 1) return exact[0];
  if (exact.length > 1) throw new Error("Several declarations or registrations match. Use investigate or pass an exact path#symbol.");
  if (from.includes("#")) throw new Error("No analyzed symbol has that id.");
  const found = search(intel, from, 8);
  if (found.intent === "behavior" && found.terms.length >= 2) {
    const matches = found.entryPoints.filter(item => {
      const registered = queryWords(item.name);
      return item.handler && found.terms.every(term => registered.has(term));
    });
    if (matches.length === 1) {
      const candidates = exactStarts(intel, matches[0].name);
      if (candidates.length === 1 && candidates[0].entry) return { ...candidates[0],
        selection: `Registration name matches ${found.terms.join(", ")}.`, alternatives: found.symbols.slice(0, 4).map(item => item.id) };
    }
  }
  const ranked = found.symbols.filter(item => ["function", "method", "handler"].includes(item.kind));
  const [first, second] = ranked;
  // Natural language is not an execution target without strong independent support.
  if (found.intent === "behavior" && first && found.anchors.length > 0 && first.matched.length >= 2 &&
    first.matched.length === found.terms.length && found.anchors.every(term => first.supported.includes(term)) &&
    first.score >= 11 && first.score >= (second?.score ?? 0) + 4) {
    return { ref: parseSymbolId(first.id), selection: `Strong lexical match on ${first.matched.join(", ")}. Verify this starting point.`,
      alternatives: ranked.slice(1, 5).map(item => item.id) };
  }
  throw new Error("An exact starting point could not be established. Use investigate to review ranked evidence, or enter a route or path#symbol.");
}

function bodyOutcomes(intel: Intelligence, ref: SymbolRef) {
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

export function functionOutcomes(intel: Intelligence, ref: SymbolRef): ReturnType<typeof bodyOutcomes> & { delegatedFrom?: Evidence } {
  const own = bodyOutcomes(intel, ref);
  const forwarding = intel.symbol(ref)?.forwarding;
  if (!forwarding || own.outcomes.length) return own;
  const targets = intel.outgoing(ref).filter(edge => edge.kind === "calls" && edge.line === forwarding.line &&
    (edge.resolution === "resolved" || edge.resolution === "inferred") && edge.targetPath);
  if (targets.length !== 1) return own;
  const target = { path: targets[0].targetPath, name: targets[0].target };
  return intel.symbol(target) ? { ...bodyOutcomes(intel, target), delegatedFrom: intel.evidence(ref.path, forwarding.line) } : own;
}

export function behaviorPath(intel: Intelligence, from: string, budget: { depth?: number; steps?: number; includeOutcomes?: boolean; includeEffects?: boolean; effectDepth?: number } = {}, startAt?: Start) {
  const start = startAt ?? resolveStart(intel, from), keys = subsystemIndex(intel).keys;
  const middleware = (start.entry ? middlewareFor(start.entry) : []).map(id => ({
    id, trace: id.includes("#") ? trace(intel, parseSymbolId(id), { depth: 3, steps: 20 }) : undefined,
  }));
  const main = trace(intel, start.ref, budget);
  const steps = [...middleware.flatMap(item => item.trace?.steps ?? []), ...main.steps];
  const pick = (kinds: string[]) => steps.filter(step => kinds.includes(step.kind)).map(step => ({ kind: step.kind, detail: step.detail, target: step.target, conditional: step.conditional, inference: inference(step.basis ?? "heuristic"), source: step.source }));
  const symbols = [...new Set([...middleware.filter(item => item.id.includes("#")).map(item => item.id), ...main.symbols])];
  const flows = symbols.slice(0, 12).flatMap(id => (intel.symbol(parseSymbolId(id))?.flows ?? []).slice(0, 4).map(flow => ({ symbol: id, parameter: flow.param, passedTo: flow.to, source: intel.evidence(parseSymbolId(id).path, flow.line) })));
  const middlewareEvidence = (start.entry?.middlewareRegistrations ?? []).map(item => ({
    ...item, source: intel.evidence(start.entry!.path, item.line),
    authorizationObserved: Boolean(item.handler && item.status === "applicable" && middleware.find(trace => trace.id === item.handler)?.trace?.steps.some(step => step.kind === "authorization")),
  }));
  const boundedTraces = [main, ...middleware.flatMap(item => item.trace ? [item.trace] : [])];
  const outcomes = budget.includeOutcomes ? functionOutcomes(intel, start.ref) : undefined;
  const overview = [
    ...middlewareEvidence.filter(item => item.status === "applicable" && item.authorizationObserved).slice(0, 1).map(item => ({
      heading: "Request boundary", statement: "The earlier applicable middleware contains an apparent authorization check. Coverage remains open.",
      evidence: [item.source, ...steps.filter(step => step.kind === "authorization").slice(0, 1).map(step => step.source)],
    })),
    ...main.steps.filter(step => (step.kind === "validation" || step.kind === "guard") && /returns|throws/.test(step.detail)).slice(0, 2).map(step => ({
      heading: "Early exit", statement: step.detail, evidence: [step.source],
    })),
    ...main.steps.filter(step => step.kind === "fs-write" || step.kind === "db-write" || step.kind === "state").slice(0, 1).map(step => ({
      heading: "Possible state effect", statement: step.detail, evidence: [step.source],
    })),
    ...main.steps.filter(step => step.kind === "catch" || step.kind === "retry" || step.kind === "cleanup").slice(0, 1).map(step => ({
      heading: "Failure handling", statement: step.detail, evidence: [step.source],
    })),
    ...(outcomes?.outcomes.length ? [{ heading: "Modeled outcomes",
      statement: `${outcomes.outcomes.length} conditional outcomes are modeled in ${outcomes.symbol.split("#").at(-1)}. The scenarios assume normal evaluation of expressions.`,
      evidence: [outcomes.source] }] : []),
  ];
  return tool({
    overview,
    coverage: {
      authorizationObserved: steps.some(step => step.kind === "authorization"),
      handlerAuthorizationObserved: main.steps.some(step => step.kind === "authorization"),
      middlewareAuthorizationObserved: middleware.some(item => item.trace?.steps.some(step => step.kind === "authorization")),
      incomplete: boundedTraces.some(item => item.truncated || item.unresolved || item.external) || middleware.some(item => !item.trace) || middlewareEvidence.some(item => item.status === "potential"),
      httpMiddlewareScope: start.entry?.type === "http-route" || start.entry?.type === "next-route",
    },
    entryPoint: start.entry ? { name: start.entry.name, type: start.entry.type, inference: inference(start.entry.basis), basis: start.entry.evidence, evidence: intel.evidence(start.entry.path, start.entry.line) } : null,
    ...(outcomes ? { conditionalOutcomes: outcomes } : {}),
    ...(budget.includeEffects ? { composedEffects: composeEffects(intel, start.ref, budget.effectDepth) } : {}),
    middlewareEvidence,
    start: main.entry, middleware: middleware.map(item => item.id), participatingSymbols: symbols, systems: [...new Set(symbols.map(id => keys.get(parseSymbolId(id).path)).filter(Boolean))],
    steps: steps.map(step => ({ ...step, ...(step.basis ? { inference: inference(step.basis) } : {}), basis: undefined })),
    authorization: pick(["authorization"]), validation: pick(["validation", "guard"]), sideEffects: pick(["db-write", "db-read", "transaction", "fs-write", "fs-read", "network", "process", "event-emit", "state"]),
    failureHandling: pick(["throw", "catch", "retry", "cleanup"]), parameterPropagation: flows.slice(0, 20),
    unresolved: steps.filter(step => step.kind === "unresolved").map(step => ({ detail: step.detail, source: step.source })).slice(0, 20),
    ...(start.selection ? { startSelection: start.selection } : {}), externalCalls: main.external, repeatedExpansionsOmitted: main.repeated, repeatedCallsOmitted: main.repeated, truncated: boundedTraces.some(item => item.truncated), alternatives: start.alternatives,
    ordering: "Steps follow source order inside each function and expand resolved callees in place. This shows what the code can do, not what ran.", ...provenance });
}

export function investigate(intel: Intelligence, query: string, offset: number, limit: number) {
  const exact = exactStarts(intel, query);
  if (exact.length === 1) return tool({ kind: "trace" as const,
    trace: behaviorPath(intel, query, { includeOutcomes: true, includeEffects: true, effectDepth: 3 }, exact[0]) });
  if (exact.length > 1) return tool({ kind: "choices" as const,
    message: "Several starting points have this name. Choose a declaration to trace.",
    choices: exact.map(item => ({ id: symbolId(item.ref), title: item.entry?.name ?? item.ref.name,
      source: intel.evidence(item.entry?.path ?? item.ref.path, item.entry?.line ?? intel.symbol(item.ref)?.line ?? 1) })) });
  const statementOnly = /^[\s'"`()]*?(?:;\s*)?(?:drop|alter|insert|update|delete|select|pragma|attach|detach)\b[\s\S]*(?:;|--)[\s]*$/i.test(query) &&
    !/\b(?:what|how|why|where|when|explain|describe)\b/i.test(query);
  if (statementOnly) return tool({ kind: "research" as const, terms: [], intent: "find-implementation", anchors: [],
    strategy: "No source search was run for a statement-shaped input.", entryPoints: [], symbols: [], groups: [], links: [], facts: [], tests: [], reviewed: [],
    noEvidence: "This input is a database statement, not a repository question. No source evidence was selected.",
    message: "Ask a question about the code to investigate repository behavior.",
    scope: "No declarations, entries or source relationships were inspected for this input." });
  const architecture = architectureQuestion(query);
  if (architecture) {
    const key = createHash("sha256").update(JSON.stringify([intel.workspace, architecture])).digest("hex");
    const answer = cached(intel, "architecture", key, `${architectureRevision}:${generationBasis(intel)}`,
      () => architectureAnswer(intel, architecture));
    return tool({ kind: "architecture" as const, id: key, answer });
  }
  const question = interpretQuestion(query);
  if (question.type) {
    const categoryWords = ["available", "registered", "configured", "register", "configur", "application", "app", "repository", "entry", "point", "points", "cli", "http", "next", "js",
      "identify", "discover", "external", "integration", "integrations", "third", "party", "background", "operation", "operations", "scheduled", "all", "route", "routes", "endpoint", "endpoints",
      ...(question.type === "ui-component" ? ["ui", "component", "interactive"] : [])];
    const otherTerms = question.terms.filter(term => term !== "mcp" && !categoryWords.includes(term) && !catalog.some(item => item.terms.test(term)));
    if (question.type === "external-integration") {
      const imports = intel.store.all(`SELECT f.path,f.blob,json_extract(j.value,'$.specifier') AS specifier
        FROM intel_files f,json_each(f.data,'$.imports') j WHERE f.workspace_id=? ORDER BY f.path LIMIT 20_001`, intel.workspace);
      const packages = new Map<string, { path: string; blob: string; specifier: string }>();
      const runtimeBuiltins = new Set(["assert", "buffer", "child_process", "crypto", "dns", "events", "fs", "http", "https", "module", "net", "os", "path", "process", "stream", "timers", "tls", "url", "util", "worker_threads", "zlib"]);
      for (const row of imports.slice(0, 20_000)) {
        const path = String(row.path), specifier = String(row.specifier ?? "");
        if (!specifier || /^[./]/.test(specifier) || specifier.startsWith("node:") || testPath(path)) continue;
        const packageName = specifier.startsWith("@") ? specifier.split("/").slice(0, 2).join("/") : specifier.split("/")[0];
        if (runtimeBuiltins.has(packageName)) continue;
        if (packageName && otherTerms.every(term => `${packageName} ${specifier}`.toLowerCase().includes(term)))
          packages.set(packageName, { path, blob: String(row.blob), specifier });
      }
      const items = [...packages.entries()].sort(([a], [b]) => a.localeCompare(b)).slice(offset, offset + limit + 1).map(([name, item]) => {
        const text = intel.store.get("SELECT content FROM source_blobs WHERE workspace_id=? AND blob=?", intel.workspace, item.blob)?.content;
        const lines = typeof text === "string" ? text.split(/\r?\n/) : [];
        const line = Math.max(1, lines.findIndex(source => source.includes(item.specifier)) + 1);
        return { name, type: "external-integration", handler: null, inference: "extracted", basis: "direct",
          specifier: item.specifier, evidence: intel.evidence(item.path, line) };
      });
      return tool({ kind: "inventory" as const, category: question.type, items: items.slice(0, limit),
        nextOffset: items.length > limit ? offset + limit : null, configured: [],
        message: `Declared external package imports in the published revision. These imports identify possible integrations; they do not prove runtime use.${imports.length > 20_000 ? " The 20,000-import scan limit was reached." : ""}` });
    }
    const types = question.type === "entry-points" ? intel.store.all("SELECT DISTINCT type FROM intel_entries WHERE workspace_id=? ORDER BY type", intel.workspace).map(row => String(row.type)) :
      question.type === "http-route" ? ["http-route", "next-route"] :
      question.type === "command" ? ["command", "cli-command"] : [question.type];
    const filter = otherTerms.map(() => "AND instr(lower(name || ' ' || path || ' ' || target),?)>0").join(" ");
    const rows = types.length ? intel.store.all(`SELECT ${entryColumns} FROM intel_entries WHERE workspace_id=? AND type IN (${placeholders(types)}) ${filter}
      ORDER BY path,line,name LIMIT ? OFFSET ?`, intel.workspace, ...types, ...otherTerms, limit + 1, offset).map(parseEntry) : [];
    return tool({ kind: "inventory" as const, category: question.type, items: rows.slice(0, limit).map(entry => ({
      ...entryCard(intel, entry), testFile: testPath(entry.path),
    })), nextOffset: rows.length > limit ? offset + limit : null,
      configured: question.type === "mcp-server" && offset === 0 ? declaredBoundaries(intel, "mcp", [], new Set()).boundaries
        .filter(item => otherTerms.every(term => item.label.toLowerCase().includes(term))).slice(0, 16) : [],
      leads: !rows.length && offset === 0 && question.terms.length > 1 ? search(intel, query, 5).symbols : [],
      message: "Recorded registrations in the published index. Runtime discovery and registrations outside the supported conventions are open." });
  }

  const found = search(intel, query, limit);
  // Search provides seeds only. Trace direct links and cite the declarations that
  // connect the seeds to implementation. A term shared by paths is never an edge.
  const index = question.intent === "inventory" || !found.symbols.length ? undefined : subsystemIndex(intel);
  type Observation = { detail: string; inference: Inference; source: Evidence };
  const groups = new Map<string, { key: string; anchors: Set<string>; related: Set<string>; evidence: Evidence;
    responsibilities: Map<string, Observation> }>();
  const links: { from: string; to: string; resolution: string; source: Evidence }[] = [];
  const facts: { detail: string; kind: string; inference: Inference; symbol: string; source: Evidence; conditional: boolean }[] = [];
  const tests = new Map<string, { name: string; source: Evidence }>();
  const include = (key: string | undefined, id: string, evidence: Evidence, seed: boolean) => {
    if (!key) return;
    const group = groups.get(key) ?? { key, anchors: new Set(), related: new Set(), evidence, responsibilities: new Map() };
    (seed ? group.anchors : group.related).add(id);
    groups.set(key, group);
    return group;
  };
  const seeds = new Map(found.symbols.slice(0, 10).map(item => [item.id, { id: item.id, evidence: item.evidence }]));
  let entrySeeds = 0;
  for (const entry of found.entryPoints) if (entry.handler) {
    const path = parseSymbolId(entry.handler).path;
    const group = include(index?.keys.get(path), entry.handler, entry.evidence, true);
    group?.responsibilities.set("registration", { detail: `Implements a recorded ${entry.type.replaceAll("-", " ")} boundary, ${entry.name}.`,
      inference: entry.inference, source: entry.evidence });
    if (question.intent === "architecture" && !seeds.has(entry.handler) && entrySeeds++ < 4)
      seeds.set(entry.handler, { id: entry.handler, evidence: entry.evidence });
  }
  const roles: Partial<Record<Fact["type"], string>> = {
    "db-read": "Reads persisted data", "db-write": "Writes persisted data", "fs-read": "Reads files", "fs-write": "Writes files",
    state: "Changes state", "event-emit": "Publishes events", "event-listen": "Registers listeners",
    network: "Calls a network API", authorization: "Contains apparent authorization checks", validation: "Contains apparent validation",
    catch: "Handles exceptions", retry: "Contains apparent retry behavior",
  };
  if (question.terms.includes("store")) {
    // Some roles are named at the class declaration, with evidence carried by
    // its member bodies. Follow those owned declarations before inferring a gap.
    let expanded = 0;
    for (const candidate of [...seeds.values()].slice(0, 5)) {
      const ref = parseSymbolId(candidate.id);
      if (intel.symbol(ref)?.kind !== "class") continue;
      for (const member of intel.linker.file(ref.path)?.symbols ?? []) {
        if (expanded >= 4) break;
        if (member.container !== ref.name || !member.facts.some(fact => /^db-|^fs-/.test(fact.type))) continue;
        const id = symbolId({ path: ref.path, name: member.name });
        if (!seeds.has(id)) expanded++;
        seeds.set(id, { id, evidence: intel.evidence(ref.path, member.line) });
      }
    }
  }
  for (const candidate of seeds.values()) {
    const ref = parseSymbolId(candidate.id);
    const group = include(index?.keys.get(ref.path), candidate.id, candidate.evidence, true);
    const info = intel.symbol(ref);
    const local = info?.facts.filter(item => question.terms.includes("store") ? /^db-|^fs-/.test(item.type) :
      question.terms.includes("fail") ? ["throw", "catch", "retry", "cleanup"].includes(item.type) :
      question.terms.some(term => term === "auth" || term === "authn" || term === "authz") ? item.type === "authorization" : item.type !== "guard") ?? [];
    for (const fact of local.slice(0, 3)) {
      const source = intel.evidence(ref.path, fact.line), basis = inference(fact.basis), role = roles[fact.type];
      facts.push({ detail: fact.detail, kind: fact.type, inference: basis, symbol: candidate.id, source, conditional: fact.conditional });
      if (role && group && !group.responsibilities.has(role))
        group.responsibilities.set(role, { detail: `${role} around ${ref.name}.`, inference: basis, source });
    }
    const edges = [...intel.outgoing(ref), ...(question.intent === "dependencies" ? intel.incoming(ref, 12) : [])]
      .filter(edge => edge.targetPath && (edge.resolution === "resolved" || edge.resolution === "inferred"))
      .slice(0, 6);
    for (const edge of edges) {
      const to = symbolId({ path: edge.targetPath, name: edge.target }), source = intel.evidence(edge.path, edge.line);
      if (links.length < 14 && (question.intent === "dependencies" || index?.keys.get(edge.targetPath) !== index?.keys.get(edge.path)))
        links.push({ from: symbolId({ path: edge.path, name: edge.source }), to, resolution: edge.resolution, source });
      include(index?.keys.get(edge.targetPath), to, source, false);
    }
    if (tests.size < 5 && info && ["function", "method", "handler"].includes(info.kind)) for (const test of intel.tests(ref).slice(0, 2))
      tests.set(`${test.path}:${test.line}:${test.test}`, { name: test.test, source: intel.evidence(test.path, test.line) });
  }
  const selectedGroups = [...groups.values()].sort((a, b) => b.anchors.size - a.anchors.size || b.related.size - a.related.size || a.key.localeCompare(b.key))
    .slice(0, 6).map(group => ({ key: group.key, matchingDeclarations: group.anchors.size, linkedTargets: group.related.size,
      source: group.evidence, responsibilities: [...group.responsibilities.values()].slice(0, 3) }));
  const reviewed = question.terms.length ? intel.store.all(`SELECT id,kind,name FROM entities
    WHERE workspace_id=? AND archived_at IS NULL AND verification='verified' AND instr(lower(name),?)>0 ORDER BY name,id LIMIT 5`,
    intel.workspace, question.anchors[0] ?? question.terms[0]).map(row => ({ id: String(row.id), kind: String(row.kind), name: String(row.name) })) : [];
  return tool({ kind: "research" as const, ...found, groups: selectedGroups, links, facts: facts.slice(0, 12), tests: [...tests.values()].slice(0, 5), reviewed,
    message: found.noEvidence ?? (question.intent === "inventory" ? "No inventory category was identified. Try naming a kind of registration." :
      "These source groups and relationships were found around ranked matches. Choose a route or declaration for a behavioral trace."),
    scope: "One published revision. Up to ten ranked declarations and four registered handlers or storage members, six links each, and direct source facts. Dynamic registrations and effects behind unresolved calls may be missing." });
}

export function projectOverview(intel: Intelligence, depth: "compact" | "standard" = "compact") {
  const status = computeAnalysisStatus(intel.store, intel.workspace, true), index = subsystemIndex(intel), wide = depth === "standard";
  const subsystems = index.groups.slice(0, wide ? 12 : 6).map(([key]) => { const item = subsystem(intel, key, index); return { key, summary: item.summary, fileCount: item.fileCount, filesConsidered: item.filesConsidered, symbols: item.symbols, ...(wide ? { claims: item.claims.slice(0, 4) } : {}) }; });
  const found = features(intel), shapes = patterns(intel), rules = invariants(intel);
  const tables = new Map<string, Evidence>();
  for (const item of index.groups.slice(0, 12)) for (const table of subsystem(intel, item[0], index).persistence) if (table.writes[0] && !tables.has(table.table)) tables.set(table.table, table.writes[0]);
  return tool({
    analysis: status,
    entryPoints: Object.entries(status.entryPoints ?? {}).map(([type, total]) => {
      const candidates = entriesOfType(intel, type, 160), visible = candidates.filter(entry => !testPath(entry.path));
      return { type, total, examples: visible.slice(0, wide ? 6 : 3).map(entry => entry.name),
        ...(candidates.length === total ? { testEntries: total - visible.length } : {}) };
    }),
    subsystems, subsystemsTotal: index.groups.length,
    ...(wide ? { featureScope: found.note, featureEntriesConsidered: found.entryPointsConsidered } : {}),
    features: found.features.slice(0, wide ? 12 : 6).map(feature => ({ id: feature.id, name: feature.name, role: feature.role, entryPoints: feature.entryPoints.slice(0, 4).map(entry => entry.name), writes: feature.writes.map(item => item.name),
      authorization: `${feature.authorization.entryPointsReachingACheck} with a check observed. ${feature.authorization.notObserved} with no check observed in the trace. ${feature.authorization.scopeUnknown} unresolved or untraced. Authorization coverage is unknown.`,
      authorizationCoverage: feature.authorization, validation: feature.validation, groupedBecause: feature.groupedBecause })),
    persistence: [...tables].slice(0, wide ? 20 : 8).map(([table, evidence]) => ({ table, firstWrite: evidence })),
    patterns: shapes.patterns.slice(0, wide ? 10 : 5).map(item => ({ pattern: item.pattern, observation: item.observation, inference: item.inference, exceptions: item.exceptions.length,
      ...(wide ? { notes: item.exceptions, source: item.evidence[0] } : {}) })),
    ...(wide ? { patternScope: shapes.note, invariantScope: rules.note } : {}),
    candidateInvariants: rules.invariants.slice(0, wide ? 41 : 3).map(item => ({ statement: item.statement, level: item.level, exceptions: item.exceptions.length, ...(wide ? { source: item.evidence[0] } : {}) })),
    uncertainty: { unresolvedCalls: status.callRelationships?.unresolved ?? 0, ambiguousCalls: status.callRelationships?.ambiguous ?? 0, pendingFiles: status.files.pending, limitations: status.limitations.slice(0, wide ? 6 : 3) },
    purpose: "Not stated: source analysis establishes what the code does, not why the project exists.", ...provenance });
}

/** Read one consistent published generation across CLI, HTTP and MCP. */
export function inspectIntelligence(store: Store, workspace: string, raw: IntelligenceQuery): object {
  const input = intelligenceInput.parse(raw);
  if (input.operation === "summary") return discloseDerived(inspectSummary(store, workspace, input.from, input.knowledge));
  const writes: (() => void)[] = [];
  let observedGeneration: number | undefined;
  const result = store.transaction(() => {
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
    const intel = new Intelligence(store, workspace, input.operation === "subsystem" || input.operation === "investigate" ?
      save => { writes.push(save); } : undefined);
    observedGeneration = intel.generation();
    return { ...readIntelligence(intel, input), sourceRevision: job.sourceRevision, freshness: job.freshness, generation: observedGeneration,
      ...(input.operation === "investigate" ? { investigation: { workspace, query: input.query, sourceRevision: job.sourceRevision, generation: observedGeneration } } : {}) };
  }, false);
  if (writes.length) {
    try {
      store.transaction(() => {
        const job = intelligenceState(store, workspace, false);
        const generation = store.get("SELECT generation FROM intel_state WHERE workspace_id=?", workspace)?.generation;
        if (job.status === "ready" && observedGeneration === generation) for (const write of writes) write();
      });
    } catch (error) {
      if (!(error instanceof Error) || !/database is (?:locked|busy)/i.test(error.message)) throw error;
    }
  }
  return discloseDerived(result);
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
      case "investigate": return investigate(intel, input.query, input.offset, input.limit);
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
        const rows = store.prepare(`SELECT ${entryColumns} FROM intel_entries WHERE workspace_id=?
          AND (? IS NULL OR type=?) AND (? IS NULL OR instr(lower(name || ' ' || target),lower(?))>0)
          ORDER BY path,line,name`).iterate(workspace, input.type ?? null, input.type ?? null, input.query ?? null, input.query ?? null);
        const items: EntryRow[] = [];
        let total = 0;
        for (const row of rows) {
          if (testPath(String(row.path))) continue;
          if (total >= input.offset && items.length < input.limit) items.push(parseEntry(row));
          total++;
        }
        return { items: items.map(entry => ({ ...entryCard(intel, entry), middleware: middlewareFor(entry) })),
          total, nextOffset: total > input.offset + input.limit ? input.offset + input.limit : null };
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
