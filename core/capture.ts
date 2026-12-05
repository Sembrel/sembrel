import { createHash, randomUUID } from "node:crypto";
import { z } from "zod";
import { entityCreate, locate, setLink } from "./service.ts";
import { concerns, kinds, similarity, tokens } from "./model.ts";
import type { Entity, Source } from "./model.ts";
import { citedSource, recordClaim } from "./semantic.ts";
import type { Store } from "./store.ts";
import { activeEnrichmentRun, requireDraftReview } from "./review-records.ts";

const text = (max: number) => z.string().trim().max(max);
const citation = z.object({ path: z.string().min(1).max(4_096), line: z.number().int().min(1).max(1_000_000).optional() });
export const entityProposalInput = z.object({
  kind: z.enum(kinds), name: text(120).min(1), description: text(2_000).default(""), expected: text(4_000).default(""),
  rationale: text(1_000).min(8), sources: z.array(citation).max(8).default([]), parent: text(300).optional(),
  links: z.array(z.object({ target: text(300).min(1), label: text(60).min(1) })).max(8).default([]),
  category: z.enum(concerns).optional().describe("What the knowledge is about: journey, business-rule, invariant, authorization, api-contract, data-ownership, error-handling, boundary, dependency, limit."),
});
export const linkProposalInput = z.object({ from: text(300).min(1), to: text(300).min(1), label: text(60).min(1), rationale: text(1_000).min(8) });
export const workInput = z.object({
  summary: text(500).min(8), reason: text(1_500).min(8), entities: z.array(text(300).min(1)).max(20).default([]),
  paths: z.array(z.string().min(1).max(4_096)).max(40).default([]),
  revision: z.string().regex(/^(?:[a-f0-9]{7,64}|sha256:[a-f0-9]{64})$/).optional(),
});
export const discrepancyInput = z.object({
  entity: text(300).min(1), observation: text(450).min(8), path: z.string().min(1).max(4_096), line: z.number().int().min(1).optional(),
  confidence: z.enum(["low", "medium", "high"]).default("medium"),
});

export type EntityPayload = Omit<z.output<typeof entityProposalInput>, "sources" | "parent" | "links" | "category"> & {
  sources: Source[]; parentId: string | null; links: { target: string; label: string }[];
  observed?: string; category?: Entity["category"];
};
export type LinkPayload = z.output<typeof linkProposalInput>;

export interface CaptureProposal {
  id: string; type: "entity" | "link"; summary: string; actor: string; status: "pending" | "accepted" | "dismissed";
  resultId: string | null; createdAt: number; payload: EntityPayload | LinkPayload;
  /** Enrichment run the proposal was submitted under, if any. */
  runId: string | null;
  /** An existing entity or pending proposal this probably repeats. */
  duplicateOf: { id: string; name: string; type: "entity" | "proposal" } | null;
}

const fingerprint = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex").slice(0, 32);

function resolveSources(store: Store, workspace: string, sources: z.output<typeof citation>[]) {
  if (!sources.length) return [];
  const { commit, snapshot } = store.workspace(workspace);
  return sources.map(item => {
    const indexed = store.get("SELECT blob FROM file_index WHERE workspace_id=? AND path=?", workspace, item.path.replaceAll("\\", "/"));
    if (!indexed) throw new Error(`${item.path} is not in this repository's current index. Cite indexed source paths only.`);
    return { path: item.path.replaceAll("\\", "/"), line: item.line ?? 1, blob: String(indexed.blob), commit, ...(snapshot ? { snapshot } : {}) };
  });
}

function insert(store: Store, workspace: string, type: CaptureProposal["type"], summary: string, actor: string, payload: object,
  duplicateOf: CaptureProposal["duplicateOf"] = null) {
  const id = fingerprint([type, payload]);
  const existing = store.get("SELECT status FROM capture_proposals WHERE workspace_id=? AND id=?", workspace, id);
  if (!existing) {
    const run = activeEnrichmentRun(store, workspace, actor);
    store.run(`INSERT INTO capture_proposals (workspace_id, id, type, payload, summary, actor, status, result_id, created_at, reviewed_by,
      reviewed_at, run_id, duplicate_of) VALUES (?,?,?,?,?,?, 'pending', NULL, ?, NULL, NULL, ?, ?)`,
    workspace, id, type, JSON.stringify(payload), summary.slice(0, 500), actor.slice(0, 160), Date.now(), run,
    duplicateOf ? JSON.stringify(duplicateOf) : null);
  }
  return captureProposal(store, workspace, id);
}

const captureColumns = `id, type, summary, actor, status, result_id AS resultId, created_at AS createdAt, payload, run_id AS runId,
  duplicate_of AS duplicateOf`;
const toCapture = (row: Record<string, unknown>) => ({ ...row, payload: JSON.parse(String(row.payload)),
  duplicateOf: row.duplicateOf ? JSON.parse(String(row.duplicateOf)) : null }) as CaptureProposal;

export function captureProposal(store: Store, workspace: string, id: string) {
  const row = store.get(`SELECT ${captureColumns} FROM capture_proposals WHERE workspace_id=? AND id=?`, workspace, id);
  if (!row) throw new Error("Proposal not found.");
  return toCapture(row);
}

export function captureProposals(store: Store, workspace: string, limit = 100) {
  return store.all(`SELECT ${captureColumns} FROM capture_proposals WHERE workspace_id=?
    ORDER BY status='pending' DESC, created_at DESC LIMIT ?`, workspace, limit).map(toCapture);
}

/** Suggests a candidate based on exact route, contained name or same-kind wording. */
export function likelyDuplicate(store: Store, workspace: string, kind: string, name: string, expected: string, exclude?: string,
  entities: Iterable<Entity> = store.entities(workspace)): CaptureProposal["duplicateOf"] {
  let best: { score: number; value: NonNullable<CaptureProposal["duplicateOf"]> } | null = null;
  const consider = (score: number, value: NonNullable<CaptureProposal["duplicateOf"]>) => {
    if (score >= 0.6 && (!best || score > best.score)) best = { score, value };
  };
  const routePattern = /\b(?:GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS)\s+\/[\w./{}\[\]-]+/gi;
  const routes = new Set((name.match(routePattern) ?? []).map(value => value.toLowerCase()));
  const query = new Set(tokens(name));
  for (const entity of entities) {
    if (entity.archivedAt) continue;
    const sameRoute = (entity.name.match(routePattern) ?? []).some(value => routes.has(value.toLowerCase()));
    const candidate = new Set(tokens(entity.name));
    const containsName = candidate.size >= 3 && [...candidate].every(token => query.has(token));
    if (entity.kind !== kind && !sameRoute && !containsName) continue;
    consider(Math.max(sameRoute ? 1 : containsName ? 0.72 : 0, similarity(entity.name, name),
      expected && entity.expected ? similarity(entity.expected, expected) * 0.95 : 0),
      { id: entity.id, name: entity.name, type: "entity" });
  }
  for (const row of store.all("SELECT id, payload FROM capture_proposals WHERE workspace_id=? AND status='pending' AND type='entity'", workspace)) {
    if (row.id === exclude) continue;
    const payload = JSON.parse(String(row.payload)) as EntityPayload;
    if (payload.kind !== kind) continue;
    consider(Math.max(similarity(payload.name, name), expected && payload.expected ? similarity(payload.expected, expected) * 0.95 : 0),
      { id: String(row.id), name: payload.name, type: "proposal" });
  }
  return (best as { value: NonNullable<CaptureProposal["duplicateOf"]> } | null)?.value ?? null;
}

/** Queues new product knowledge suggested by an agent. Nothing becomes part of the model until a person accepts it. */
export function proposeEntity(store: Store, workspace: string, actor: string, input: z.input<typeof entityProposalInput>, origin?: { linearIssue: string }) {
  const fields = entityProposalInput.parse(input);
  return store.transaction(() => {
    if (!origin && !fields.sources.length && store.get("SELECT 1 FROM file_index WHERE workspace_id=? LIMIT 1", workspace) &&
      store.get("SELECT 1 FROM enrichment_runs WHERE workspace_id=? AND created_by=? AND status='open'", workspace, actor.slice(0, 160))) {
      throw new Error("Enrichment proposals need at least one indexed source path.");
    }
    if (store.entities(workspace).some(item => item.kind === fields.kind && item.name.toLowerCase() === fields.name.toLowerCase())) {
      throw new Error(`A ${fields.kind} named “${fields.name}” already exists. Propose an update to it instead.`);
    }
    const payload: EntityPayload = {
      kind: fields.kind, name: fields.name, description: fields.description, expected: fields.expected, rationale: fields.rationale,
      category: fields.category, sources: resolveSources(store, workspace, fields.sources),
      parentId: fields.parent ? locate(store, workspace, fields.parent).id : null,
      links: fields.links.map(link => ({ target: locate(store, workspace, link.target).id, label: link.label })),
    };
    return insert(store, workspace, "entity", `New ${fields.kind}: ${fields.name}`, actor, { ...payload, ...origin },
      likelyDuplicate(store, workspace, fields.kind, fields.name, fields.expected));
  });
}

export function proposeLink(store: Store, workspace: string, actor: string, input: z.input<typeof linkProposalInput>) {
  const fields = linkProposalInput.parse(input);
  return store.transaction(() => {
    const from = locate(store, workspace, fields.from);
    const to = locate(store, workspace, fields.to);
    if (from.id === to.id) throw new Error("Link two different entities.");
    if (store.relationships(workspace).some(edge => edge.from === from.id && edge.to === to.id && edge.label === fields.label)) {
      throw new Error("That relationship already exists.");
    }
    return insert(store, workspace, "link", `${from.name} ${fields.label} ${to.name}`, actor,
      { from: from.id, to: to.id, label: fields.label, rationale: fields.rationale } satisfies LinkPayload);
  });
}

export function reportDiscrepancy(store: Store, workspace: string, actor: string, input: z.input<typeof discrepancyInput>) {
  const fields = discrepancyInput.parse(input);
  return store.transaction(() => {
    const entity = locate(store, workspace, fields.entity);
    const source = citedSource(store, workspace, entity.id, fields.path.replaceAll("\\", "/"), undefined, fields.line);
    const id = recordClaim(store, workspace, entity.id, source, { category: "discrepancy", claim: fields.observation, confidence: fields.confidence },
      "agent", null, null, null, actor);
    return { id, entity: { id: entity.id, name: entity.name }, source, state: "pending" };
  });
}

export function recordWork(store: Store, workspace: string, actor: string, input: z.input<typeof workInput>) {
  const fields = workInput.parse(input);
  return store.transaction(() => {
    const ids = fields.entities.map(reference => locate(store, workspace, reference).id);
    const id = randomUUID();
    store.run("INSERT INTO work_records VALUES (?,?,?,?,?,?,?,?,?)", workspace, id, actor.slice(0, 160), fields.summary, fields.reason,
      JSON.stringify([...new Set(ids)]), JSON.stringify([...new Set(fields.paths.map(path => path.replaceAll("\\", "/")))]),
      fields.revision ?? store.workspace(workspace).snapshot ?? store.workspace(workspace).commit, Date.now());
    return { id, recorded: true, entities: ids.length };
  });
}

export interface WorkRecord { id: string; actor: string; summary: string; reason: string; entities: string[]; paths: string[]; revision: string | null; createdAt: number }

export function workRecords(store: Store, workspace: string, entity?: string, limit = 20) {
  return store.all(`SELECT id, actor, summary, reason, entities, paths, revision, created_at AS createdAt FROM work_records
    WHERE workspace_id=? ${entity ? "AND EXISTS (SELECT 1 FROM json_each(entities) WHERE value=?)" : ""} ORDER BY created_at DESC LIMIT ?`,
  ...(entity ? [workspace, entity, limit] : [workspace, limit]))
    .map(row => ({ ...row, entities: JSON.parse(String(row.entities)), paths: JSON.parse(String(row.paths)) }) as WorkRecord);
}

export function reviewCapture(store: Store, workspace: string, reviewer: string, id: string, accept: boolean,
  curated?: { payload: EntityPayload | LinkPayload; associate?: string }) {
  return store.transaction(() => {
    const proposal = captureProposal(store, workspace, id);
    if (proposal.status !== "pending") throw new Error("This proposal is no longer pending.");
    if (!curated) requireDraftReview(store, workspace, "capture", id);
    let result: string | null = null;
    if (accept && proposal.type === "entity") {
      const payload = (curated?.payload ?? proposal.payload) as EntityPayload;
      entityCreate.parse({ ...payload, parentId: payload.parentId });
      if (payload.parentId) store.entity(workspace, payload.parentId);
      for (const link of payload.links) store.entity(workspace, link.target);
      if (!curated?.associate && store.entities(workspace).some(entity => entity.kind === payload.kind && entity.name.toLowerCase() === payload.name.toLowerCase())) {
        throw new Error("An entity with this name already exists. Review the existing knowledge before accepting another proposal.");
      }
      const entity: Entity = { id: randomUUID(), kind: payload.kind, name: payload.name, description: payload.description,
        expected: payload.expected, observed: payload.observed ?? "", sources: payload.sources, parentId: payload.parentId, verification: "unverified",
        version: 1, updatedAt: new Date().toISOString(), category: payload.category ?? null };
      const existing = curated?.associate ? store.entity(workspace, curated.associate) : null;
      if (existing?.archivedAt) throw new Error("Choose an active concept.");
      const reason = `Accepted proposal from ${proposal.actor} (reviewed by ${reviewer}): ${payload.rationale}`.slice(0, 600);
      if (existing) {
        const sources = [...existing.sources];
        for (const source of entity.sources) if (!sources.some(item => item.path === source.path && item.blob === source.blob && item.line === source.line)) sources.push(source);
        store.writeEntity(workspace, { ...existing, sources, updatedAt: entity.updatedAt, version: existing.version + 1 }, reason);
      } else store.writeEntity(workspace, entity, reason);
      const target = existing?.id ?? entity.id;
      for (const link of payload.links) if (target !== link.target) store.run("INSERT OR IGNORE INTO relationships VALUES (?,?,?,?, 'manual')", workspace, target, link.target, link.label);
      if ("linearIssue" in proposal.payload && typeof proposal.payload.linearIssue === "string" &&
        store.get("SELECT 1 FROM linear_issues WHERE team_id=? AND id=? AND removed=0", store.workspace(workspace).team, proposal.payload.linearIssue)) {
        store.run("INSERT OR IGNORE INTO issue_links VALUES (?,?,?,?,?)", workspace, proposal.payload.linearIssue, target, reviewer, Date.now());
      }
      result = target;
    } else if (accept) {
      const payload = (curated?.payload ?? proposal.payload) as LinkPayload;
      setLink(store, workspace, payload.from, payload.to, payload.label, false);
      result = payload.from;
    }
    store.run("UPDATE capture_proposals SET status=?, result_id=?, reviewed_by=?, reviewed_at=? WHERE workspace_id=? AND id=?",
      accept ? "accepted" : "dismissed", result, reviewer, Date.now(), workspace, id);
    return captureProposal(store, workspace, id);
  });
}
