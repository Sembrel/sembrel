import ts from "typescript";
import { z } from "zod";
import { captureProposal } from "./capture.ts";
import { changeImpact } from "./change-impact.ts";
import { requirementCoverage } from "./coverage.ts";
import { blobSize, maxSourceBytes, oid, readBlobs } from "./git.ts";
import { delegatedRevision, knowledgeHistory, safeIndexedPath } from "./knowledge-operations.ts";
import { conflicts, duplicates } from "./lifecycle.ts";
import { evidenceOnly, kinds } from "./model.ts";
import type { Entity, Source } from "./model.ts";
import { reviewKinds, reviewRecord } from "./review-records.ts";
import { evidenceSource, retainedEvidence } from "./service.ts";
import type { Store } from "./store.ts";

const id = z.string().min(1).max(100);
const query = z.string().trim().max(200);
const version = z.number().int().positive();
const page = { limit: z.number().int().min(1).max(30).default(12), offset: z.number().int().min(0).max(100_000).default(0) };
const sourcePath = z.string().min(1).max(1024);

export const inspectKnowledgeInput = z.discriminatedUnion("operation", [
  z.object({ operation: z.literal("list"), ...page, query: query.optional(), kind: z.enum(kinds).optional(),
    parent: id.optional(), pathPrefix: sourcePath.optional(), status: z.enum(["active","archived","all"]).default("active"),
    verification: z.enum(["inferred","unverified","verified"]).optional(), provenance: z.enum(["extracted","authored","delegated"]).optional(),
    freshness: z.enum(["current","stale","missing"]).optional() }),
  z.object({ operation: z.literal("get"), id }),
  z.object({ operation: z.literal("revisions"), id, ...page }),
  z.object({ operation: z.literal("compare"), id, before: version, after: version }),
  z.object({ operation: z.literal("history"), id: id.optional(), client: id.optional(), session: id.optional(), run: id.optional(),
    changeOperation: id.optional(), since: z.number().int().nonnegative().optional(), ...page }),
]);

function parseRevision(store: Store, workspace: string, id: string, version: number) {
  const row = store.get("SELECT snapshot FROM revisions WHERE workspace_id=? AND entity_id=? AND version=?", workspace, id, version);
  if (!row) throw new Error("Concept revision not found.");
  return JSON.parse(String(row.snapshot)) as Entity;
}

export function inspectKnowledge(store: Store, workspace: string, input: z.output<typeof inspectKnowledgeInput>) {
  if (input.operation === "history") return knowledgeHistory(store, workspace, { ...input, operation: input.changeOperation });
  if (input.operation === "get") {
    const entity = store.entity(workspace, input.id, true);
    return { entity, delegated: delegatedRevision(store, workspace, entity.id, entity.version),
    protected: Boolean(store.get("SELECT 1 FROM knowledge_protection WHERE workspace_id=? AND entity_id=?", workspace, input.id)),
    relationships: store.all("SELECT source_id AS 'from',target_id AS 'to',label,origin FROM relationships WHERE workspace_id=? AND (source_id=? OR target_id=?) LIMIT 51", workspace, input.id, input.id)
      .slice(0, 50) };
  }
  if (input.operation === "revisions") {
    store.entity(workspace, input.id, true);
    return store.all("SELECT version,reason,created_at AS createdAt FROM revisions WHERE workspace_id=? AND entity_id=? ORDER BY version DESC LIMIT ? OFFSET ?",
      workspace, input.id, input.limit, input.offset);
  }
  if (input.operation === "compare") {
    const before = parseRevision(store, workspace, input.id, input.before), after = parseRevision(store, workspace, input.id, input.after);
    return { before, after, changed: Object.keys(after).filter(key => JSON.stringify(before[key as keyof Entity]) !== JSON.stringify(after[key as keyof Entity])) };
  }
  if (input.pathPrefix) safeIndexedPath(input.pathPrefix.replace(/\/$/, ""));
  const hasStale = `EXISTS (SELECT 1 FROM json_each(e.sources) s LEFT JOIN file_index f ON f.workspace_id=e.workspace_id
    AND f.path=json_extract(s.value,'$.path') WHERE f.blob IS NOT json_extract(s.value,'$.blob'))`;
  const conditions = [input.status === "all" ? "" : input.status === "active" ? "e.archived_at IS NULL" : "e.archived_at IS NOT NULL",
    input.provenance === "extracted" ? "e.extractor_key IS NOT NULL" : input.provenance === "authored" ? "e.extractor_key IS NULL"
      : input.provenance === "delegated" ? `EXISTS (SELECT 1 FROM knowledge_operations k,json_each(k.changes) c
        WHERE k.workspace_id=e.workspace_id AND json_extract(c.value,'$.id')=e.id
        AND coalesce(json_extract(c.value,'$.before.version'),0)<>coalesce(json_extract(c.value,'$.after.version'),0))` : "",
    input.freshness === "missing" ? "json_array_length(e.sources)=0" : input.freshness === "stale" ? hasStale :
      input.freshness === "current" ? "json_array_length(e.sources)>0 AND NOT " + hasStale : ""].filter(Boolean);
  const results = store.all(`SELECT e.id,e.kind,e.name,e.parent_id AS parentId,e.version,e.verification,
    e.archived_at AS archivedAt,e.merged_into AS mergedInto,e.category,json_extract(e.sources,'$[0].path') AS path,
    e.extractor_key IS NOT NULL AS extracted, p.entity_id IS NOT NULL AS protected
    FROM entities e LEFT JOIN knowledge_protection p ON p.workspace_id=e.workspace_id AND p.entity_id=e.id
    WHERE e.workspace_id=? AND (? IS NULL OR e.kind=?) AND (? IS NULL OR e.parent_id=?) AND (? IS NULL OR e.verification=?)
    AND (? IS NULL OR instr(lower(e.name || ' ' || substr(e.description,1,500)),lower(?))>0)
    AND (? IS NULL OR EXISTS(SELECT 1 FROM json_each(e.sources) s WHERE instr(json_extract(s.value,'$.path'),?)=1))
    ${conditions.map(condition => `AND (${condition})`).join(" ")} ORDER BY e.name COLLATE NOCASE,e.id LIMIT ? OFFSET ?`,
  workspace, input.kind ?? null, input.kind ?? null, input.parent ?? null, input.parent ?? null, input.verification ?? null,
  input.verification ?? null, input.query ?? null, input.query ?? null, input.pathPrefix ?? null, input.pathPrefix ?? null, input.limit + 1, input.offset);
  return { items: results.slice(0,input.limit), nextOffset: results.length > input.limit ? input.offset + input.limit : null };
}

const sourceRange = z.object({ path: sourcePath, start: z.number().int().min(1).max(1_000_000),
  lines: z.number().int().min(1).max(80).default(30), blob: z.string().regex(/^[a-f0-9]{40,64}$/).optional() });
export const inspectSourceInput = z.discriminatedUnion("operation", [
  z.object({ operation: z.literal("paths"), query: query.default(""), tests: z.boolean().default(false), ...page }),
  z.object({ operation: z.literal("symbols"), query: query.min(1), path: sourcePath.optional(), ...page }),
  z.object({ operation: z.literal("ranges"), ranges: z.array(sourceRange).min(1).max(8) }),
  z.object({ operation: z.literal("file-structure"), path: sourcePath, symbol: query.optional() }),
  z.object({ operation: z.literal("compare-evidence"), entity: id, before: version, after: version,
    index: z.number().int().min(0).max(40).default(0), lines: z.number().int().min(1).max(50).default(20) }),
]);

function sourceText(store: Store, workspace: string, source: Source) {
  const path = safeIndexedPath(source.path);
  if (!oid.test(source.blob)) throw new Error("Invalid indexed blob.");
  const project = store.workspace(workspace);
  const retained = retainedEvidence(store, workspace, source.blob);
  let text = retained;
  if (text === undefined && !source.snapshot && project.repo) {
    const size = blobSize(project.repo, source.blob);
    if (size > maxSourceBytes) throw new Error("Source exceeds the analysis limit.");
    text = readBlobs(project.repo, [{ path, blob: source.blob, size }]).get(source.blob);
  }
  if (text == null || Buffer.byteLength(text) > maxSourceBytes) throw new Error("Published content is unavailable or exceeds the analysis limit.");
  return text
    .replace(/-----BEGIN [^-\r\n]*PRIVATE KEY-----[\s\S]*?-----END [^-\r\n]*PRIVATE KEY-----/g, match => match.split("\n").map(() => "[redacted private key]").join("\n"))
    .replace(/\b(?:gh[pousr]_[A-Za-z0-9_]{24,}|github_pat_[A-Za-z0-9_]{24,}|AKIA[A-Z0-9]{16}|sembrel_[A-Za-z0-9_-]{36,})\b/g, "[redacted credential]")
    .replace(/((?:api[_-]?key|client[_-]?secret|password|access[_-]?token)\s*[:=]\s*)(["'`])[^"'\r\n`]+\2/gi, "$1[redacted credential]");
}

function currentSource(store: Store, workspace: string, path: string, line = 1) {
  const row = store.get("SELECT blob,data FROM file_index WHERE workspace_id=? AND path=?", workspace, safeIndexedPath(path));
  if (!row) throw new Error("File is absent from the published index.");
  const { commit, snapshot } = store.workspace(workspace);
  const source = { path, line, blob: String(row.blob), commit, ...(snapshot ? { snapshot } : {}) };
  return { source, indexed: JSON.parse(String(row.data)) as { imports: string[]; extractor?: number } };
}

function excerpt(store: Store, workspace: string, source: Source, count: number) {
  const lines = sourceText(store, workspace, source).split(/\r?\n/);
  const end = Math.min(lines.length, source.line + count - 1);
  return { source, start: source.line, lines: lines.slice(source.line - 1, end).map(line => line.slice(0, 400)),
    nextLine: end >= source.line && end < lines.length ? end + 1 : null };
}

export function inspectSource(store: Store, workspace: string, input: z.output<typeof inspectSourceInput>) {
  if (input.operation === "paths") {
    const items = store.all(`SELECT path,blob,json_extract(data,'$.size') AS size FROM file_index WHERE workspace_id=?
      AND instr(lower(path),lower(?))>0 AND (?=0 OR path LIKE '%test%' OR path LIKE '%spec%')
      ORDER BY path LIMIT ? OFFSET ?`, workspace, input.query, Number(input.tests), input.limit + 1, input.offset)
      .filter(row => { try { safeIndexedPath(String(row.path)); return true; } catch { return false; } });
    return { items: items.slice(0,input.limit), nextOffset: items.length > input.limit ? input.offset + input.limit : null,
      basis: input.tests ? "Test-path naming heuristic" : "Published file index" };
  }
  if (input.operation === "symbols") {
    if (input.path) safeIndexedPath(input.path);
    const items = store.all(`SELECT f.path,f.blob,json_extract(j.value,'$.name') AS name,
      json_extract(j.value,'$.kind') AS kind,json_extract(j.value,'$.sources[0].line') AS line
      FROM file_index f,json_each(json_extract(f.data,'$.findings')) j WHERE workspace_id=?
      AND (? IS NULL OR f.path=?) AND instr(lower(json_extract(j.value,'$.name')),lower(?))>0 ORDER BY f.path
      LIMIT ? OFFSET ?`, workspace, input.path ?? null, input.path ?? null, input.query, input.limit + 1, input.offset)
      .filter(row => { try { safeIndexedPath(String(row.path)); return true; } catch { return false; } });
    return { basis: "Extractor findings, including recognized declarations and routes", items: items.slice(0,input.limit),
      nextOffset: items.length > input.limit ? input.offset + input.limit : null };
  }
  if (input.operation === "ranges") {
    if (input.ranges.reduce((count, item) => count + item.lines, 0) > 160) throw new Error("Request at most 160 lines across all ranges.");
    return input.ranges.map(item => {
      const { source } = currentSource(store, workspace, item.path, item.start);
      if (item.blob && item.blob !== source.blob) throw new Error("The published blob changed. Re-query the path.");
      return excerpt(store, workspace, source, item.lines);
    });
  }
  if (input.operation === "compare-evidence") {
    const before = evidenceSource(store, workspace, input.entity, input.index, undefined, input.before).source;
    const after = evidenceSource(store, workspace, input.entity, input.index, undefined, input.after).source;
    return { before: excerpt(store, workspace, before, input.lines), after: excerpt(store, workspace, after, input.lines), changed: before.blob !== after.blob };
  }
  const { source, indexed } = currentSource(store, workspace, input.path);
  if (!/\.[cm]?[jt]sx?$/i.test(input.path)) return { source, imports: indexed.imports.slice(0,40), languageAnalysis: "No declaration or reference analysis for this file type." };
  const file = ts.createSourceFile(input.path, sourceText(store, workspace, source), ts.ScriptTarget.Latest, true);
  const nodes: ts.Node[] = [file];
  const definitions: { name: string; kind: string; line: number; exported: boolean }[] = [];
  const references: { line: number; call: boolean }[] = [];
  let visited = 0;
  while (nodes.length && visited++ < 20_000) {
    const node = nodes.pop()!;
    if (ts.isFunctionDeclaration(node) || ts.isClassDeclaration(node) || ts.isVariableDeclaration(node) ||
        ts.isInterfaceDeclaration(node) || ts.isTypeAliasDeclaration(node) || ts.isMethodDeclaration(node) || ts.isExportSpecifier(node)) {
      if (node.name && ts.isIdentifier(node.name) && definitions.length < 60) {
        const declaration = ts.isVariableDeclaration(node) ? node.parent.parent : node;
        definitions.push({ name: node.name.text.slice(0,120), kind: ts.SyntaxKind[node.kind], line: file.getLineAndCharacterOfPosition(node.getStart(file)).line + 1,
          exported: ts.isExportSpecifier(node) || Boolean(ts.canHaveModifiers(declaration) && ts.getModifiers(declaration)?.some(mod => mod.kind === ts.SyntaxKind.ExportKeyword)) });
      }
    }
    if (input.symbol && ts.isIdentifier(node) && node.text === input.symbol && references.length < 60) {
      references.push({ line: file.getLineAndCharacterOfPosition(node.getStart(file)).line + 1,
        call: ts.isCallExpression(node.parent) && node.parent.expression === node ||
          ts.isPropertyAccessExpression(node.parent) && node.parent.name === node && ts.isCallExpression(node.parent.parent) && node.parent.parent.expression === node.parent });
    }
    ts.forEachChild(node, child => { nodes.push(child); });
  }
  return { source, imports: indexed.imports.slice(0,40), definitions, references, possiblyTruncated: Boolean(nodes.length || definitions.length === 60 || references.length === 60 || indexed.imports.length > 40),
    languageAnalysis: "TypeScript/JavaScript syntax only. Identifier spellings and call sites are not resolved callers, callees, or runtime behavior." };
}

export const inspectReviewInput = z.discriminatedUnion("operation", [
  z.object({ operation: z.literal("list"), status: z.enum(["pending","deferred","history"]).default("pending"), ...page }),
  z.object({ operation: z.literal("get"), kind: z.enum(reviewKinds), id }),
]);

export function inspectReview(store: Store, workspace: string, input: z.output<typeof inspectReviewInput>, drafts: boolean) {
  if (input.operation === "list") {
    const now = Date.now();
    const rows = store.all(`SELECT * FROM (
      SELECT 'update' AS kind,id,origin,status,summary,created_at AS createdAt,deferred_until AS deferred,
        edit_version AS editVersion FROM proposals WHERE workspace_id=?
      UNION ALL SELECT 'capture',id,'agent',status,summary,datetime(created_at/1000,'unixepoch'),NULL,0 FROM capture_proposals WHERE workspace_id=?
      UNION ALL SELECT 'interpretation',id,origin,state,claim,created_at,NULL,0 FROM semantic_claims WHERE workspace_id=?
    ) WHERE ${input.status === "history" ? "status<>'pending' AND ? IS NOT NULL" : "status='pending' AND " + (input.status === "deferred" ? "deferred>?" : "coalesce(deferred,0)<=?")}
    ORDER BY createdAt DESC,id LIMIT ? OFFSET ?`, workspace, workspace, workspace, now, input.limit + 1, input.offset);
    return { items: rows.slice(0,input.limit), nextOffset: rows.length > input.limit ? input.offset + input.limit : null };
  }
  const review = reviewRecord(store, workspace, input.kind, input.id);
  const proposal = input.kind === "capture" ? captureProposal(store, workspace, input.id)
    : input.kind === "update" ? store.proposal(workspace, input.id) :
      store.get("SELECT id,entity_id,origin,category,claim,confidence,source,state,actor,run_id FROM semantic_claims WHERE workspace_id=? AND id=?", workspace, input.id);
  if (!proposal) throw new Error("Proposal not found.");
  const entityId = "entityId" in proposal ? String(proposal.entityId) : null;
  const evidenceChangeOnly = input.kind === "update" && "patch" in proposal && entityId
    ? evidenceOnly(store.proposal(workspace, input.id), store.entity(workspace, entityId, true)) : false;
  const refs: Source[] = review?.sources ?? ("payload" in proposal && proposal.payload && typeof proposal.payload === "object" && "sources" in proposal.payload
    ? proposal.payload.sources as Source[] : "patch" in proposal && entityId ? store.proposal(workspace, input.id).patch.sources ?? store.entity(workspace, entityId, true).sources
      : "source" in proposal && typeof proposal.source === "string" ? [JSON.parse(proposal.source)] : []);
  return { proposal, evidenceChangeOnly, hasHumanDraft: Boolean(review && !review.outcome), review: review?.outcome || drafts ? review : undefined,
    staleSources: refs.filter(ref => store.get("SELECT blob FROM file_index WHERE workspace_id=? AND path=?", workspace, ref.path)?.blob !== ref.blob).slice(0,20) };
}

export const investigateInput = z.discriminatedUnion("operation", [
  z.object({ operation: z.literal("impact"), type: z.enum(["path","entity"]), value: z.string().trim().min(1).max(1024) }),
  z.object({ operation: z.literal("path"), from: id, to: id }),
  z.object({ operation: z.literal("maintenance"), query: query.optional() }),
  z.object({ operation: z.literal("snapshots"), ...page }),
  z.object({ operation: z.literal("review-changes"), since: z.string().min(1).max(100), ...page }),
  z.object({ operation: z.literal("verification"), requirement: id }),
]);

export function investigateArchitecture(store: Store, workspace: string, input: z.output<typeof investigateInput>) {
  if (input.operation === "impact") return changeImpact(store, workspace, input.value, input.type);
  if (input.operation === "verification") {
    const item = requirementCoverage(store, workspace).requirements.find(item => item.id === input.requirement);
    if (!item) throw new Error("Requirement not found.");
    return { ...item, basis: "Approved intent and reported checks remain separate. Matching agent results are attributed reports." };
  }
  if (input.operation === "snapshots") return { current: { commit: store.workspace(workspace).commit, snapshot: store.workspace(workspace).snapshot },
    runs: store.all("SELECT revision_id AS revision,content_snapshot AS contentSnapshot,changed,indexed,created_at AS createdAt FROM sync_runs WHERE workspace_id=? ORDER BY id DESC LIMIT ? OFFSET ?",
      workspace, input.limit, input.offset) };
  if (input.operation === "review-changes") {
    const from = store.get("SELECT created_at FROM sync_runs WHERE workspace_id=? AND revision_id=? ORDER BY id DESC LIMIT 1", workspace, input.since);
    if (!from) throw new Error("Indexed snapshot not found.");
    const items = store.all("SELECT id,entity_id AS entity,summary,status,created_at AS createdAt,json_extract(patch,'$.revision') AS revision FROM proposals WHERE workspace_id=? AND origin='repository' AND created_at>? ORDER BY created_at DESC,id LIMIT ? OFFSET ?",
      workspace, from.created_at, input.limit + 1, input.offset);
    return { items: items.slice(0,input.limit), nextOffset: items.length > input.limit ? input.offset + input.limit : null,
      basis: "Recorded repository review changes since the indexed snapshot. Cosmetic and unchanged observations may have no proposal." };
  }
  if (input.operation === "maintenance") {
    const available = store.all(`SELECT id FROM entities WHERE workspace_id=? AND archived_at IS NULL
      AND (? IS NULL OR instr(lower(name),lower(?))>0) ORDER BY extractor_key IS NOT NULL,name COLLATE NOCASE LIMIT 301`,
    workspace, input.query ?? null, input.query ?? null);
    const entities = available.slice(0,300).map(row => store.entity(workspace, String(row.id)));
    const ids = new Set(entities.map(entity => entity.id));
    const requirements = entities.some(entity => entity.kind === "requirement")
      ? requirementCoverage(store, workspace).requirements.filter(item => ids.has(item.id)) : [];
    return { duplicates: duplicates(entities, 12), conflicts: conflicts(entities, requirements, 12),
      missingTests: requirements.filter(item => !item.tests.length).slice(0,12).map(({id,name}) => ({id,name})),
      missingImplementation: requirements.filter(item => !item.implementation.length).slice(0,12).map(({id,name}) => ({id,name})),
      unverified: entities.filter(entity => entity.verification === "unverified").slice(0,12).map(({id,name}) => ({id,name})),
      missingSources: entities.filter(entity => !entity.sources.length).slice(0,12).map(({id,name}) => ({id,name})),
      staleSources: entities.filter(entity => entity.sources.some(source => store.get("SELECT blob FROM file_index WHERE workspace_id=? AND path=?", workspace, source.path)?.blob !== source.blob)).slice(0,12).map(({id,name}) => ({id,name})),
      examined: entities.length, partial: available.length > 300, basis: "Deterministic review candidates. Similarity does not establish a duplicate or a contradiction." };
  }
  store.entity(workspace, input.from);
  store.entity(workspace, input.to);
  const queue = [{ id: input.from, path: [] as { from: string; to: string; label: string; origin: string }[] }];
  const seen = new Set([input.from]);
  let truncated = false;
  for (let cursor = 0; cursor < queue.length && cursor < 120; cursor++) {
    const item = queue[cursor];
    if (item.id === input.to) return { path: item.path.map(edge => ({ ...edge, evidence: store.entity(workspace, edge.from).sources.slice(0,2) })), truncated };
    if (item.path.length >= 8) { truncated = true; continue; }
    const edges = store.all(`SELECT source_id AS 'from',target_id AS 'to',label,origin FROM relationships
      JOIN entities e ON e.workspace_id=relationships.workspace_id AND e.id=target_id
      WHERE relationships.workspace_id=? AND source_id=? AND e.archived_at IS NULL ORDER BY target_id,label LIMIT 51`, workspace, item.id);
    if (edges.length === 51) truncated = true;
    for (const edge of edges.slice(0,50)) if (!seen.has(String(edge.to))) {
      seen.add(String(edge.to)); queue.push({ id: String(edge.to), path: [...item.path, edge as typeof item.path[number]] });
    }
  }
  return { path: null, truncated: truncated || queue.length > 120, basis: "Outgoing indexed and authored relationships, up to eight hops." };
}
