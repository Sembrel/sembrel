import { createHash } from "node:crypto";
import { z } from "zod";
import { entityId } from "./analyze.ts";
import { captureProposal } from "./capture.ts";
import { curateInput, curateProposal } from "./curation.ts";
import { excludedPath } from "./git.ts";
import { assertUnprotected } from "./knowledge-protection.ts";
import { archiveEntity, mergeEntities } from "./lifecycle.ts";
import { evidenceOnly } from "./model.ts";
import type { Entity, Source } from "./model.ts";
import { assertAgentScope } from "./local-agents.ts";
import type { LocalConnection } from "./local-agents.ts";
import { assertParent, entityCreate, entityEdit, review, setLink } from "./service.ts";
import type { Store } from "./store.ts";

const id = z.string().min(1).max(100);
const version = z.number().int().positive();
const observed = z.string().trim().max(8000);
const source = z.object({ path: z.string().min(1).max(1024), line: z.number().int().positive().max(1_000_000).default(1) });
const sources = z.array(source).min(1).max(8);
const label = z.string().trim().min(1).max(60);
const change = z.discriminatedUnion("operation", [
  z.object({ operation: z.literal("create"), ref: z.string().regex(/^[a-z][a-z0-9-]{0,30}$/), fields: entityCreate, observed: observed.default(""), sources }),
  z.object({ operation: z.literal("update"), id, version, fields: entityEdit.omit({ version: true }).partial(), observed: observed.optional(), sources: sources.optional() }),
  z.object({ operation: z.literal("link"), from: id, to: id, version, label, remove: z.boolean().default(false) }),
  z.object({ operation: z.literal("archive"), id, version, restore: z.boolean().default(false) }),
  z.object({ operation: z.literal("restore-revision"), id, version, revision: version }),
  z.object({ operation: z.literal("merge"), keep: id, other: id, version, otherVersion: version }),
  z.object({ operation: z.literal("resolve-proposal"), review: curateInput.omit({ version: true }).extend({ operation: z.enum(["accept", "dismiss"]) }) }),
  z.object({ operation: z.literal("accept-evidence"), id, editVersion: z.number().int().nonnegative() }),
]);

export const knowledgeBatchInput = z.object({
  requestId: z.string().regex(/^[a-zA-Z0-9_-]{8,80}$/), reason: z.string().trim().min(8).max(500),
  session: id.optional(), run: id.optional(), changes: z.array(change).min(1).max(12),
  approval: z.string().regex(/^[a-f0-9]{64}$/).optional(),
});

type Connection = { actor: string; local: LocalConnection };
type Batch = z.output<typeof knowledgeBatchInput>;
type Change = Batch["changes"][number];
type Snapshot = Omit<Entity, "updatedAt">;
interface Delta {
  operation: Change["operation"];
  id: string | null;
  before: Snapshot | null;
  after: Snapshot | null;
  detail?: unknown;
}
const digest = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
function snapshot(entity: Entity | null): Snapshot | null {
  if (!entity) return null;
  const { updatedAt, ...result } = entity;
  void updatedAt;
  return result;
}

export function safeIndexedPath(path: string) {
  if (path.includes("\\") || /[:\x00-\x1f]/.test(path) || path.split("/").some(part => !part || part === "." || part === "..") || excludedPath(path)) {
    throw new Error("Use a published, repository-relative source path.");
  }
  return path;
}

export function pinnedSources(store: Store, workspace: string, refs: z.output<typeof sources>): Source[] {
  const { snapshot, commit } = store.workspace(workspace);
  return refs.map(({ path, line }) => {
    const row = store.get("SELECT blob FROM file_index WHERE workspace_id=? AND path=?", workspace, safeIndexedPath(path));
    if (!row) throw new Error("Source path is absent from the published index.");
    return { path, line, blob: String(row.blob), commit, ...(snapshot ? { snapshot } : {}) };
  });
}

function checkSources(store: Store, workspace: string, refs: Source[]) {
  if (!refs.length) throw new Error("Provide indexed source evidence for this change.");
  for (const { path, blob } of refs) {
    if (store.get("SELECT blob FROM file_index WHERE workspace_id=? AND path=?", workspace, safeIndexedPath(path))?.blob !== blob) {
      throw new Error("Cited source changed. Inspect the current index before updating evidence.");
    }
  }
}

// `starts` maps entities already touched in this batch to the stored revision seen at first touch, so later changes
// may cite that external starting revision (or the current one) without chasing revisions the batch itself produced.
function requireVersion(store: Store, workspace: string, id: string, expected: number, starts: Map<string, number>, archived = false) {
  const entity = store.entity(workspace, id, archived);
  const start = starts.get(id);
  if (entity.version !== expected && !(start !== undefined && expected === start)) throw new Error("Concept revision changed. Inspect it and preview again.");
  if (start === undefined) starts.set(id, entity.version);
  assertUnprotected(store, workspace, id);
  return entity;
}

function requireUniqueName(store: Store, workspace: string, entity: Pick<Entity, "id" | "kind" | "name">) {
  if (store.get("SELECT 1 FROM entities WHERE workspace_id=? AND kind=? AND name=? COLLATE NOCASE AND archived_at IS NULL AND id<>?",
    workspace, entity.kind, entity.name, entity.id)) throw new Error("A concept of this kind already has that name. Inspect or consolidate it.");
}

function update(store: Store, workspace: string, before: Entity, fields: Partial<Entity>, reason: string) {
  const entity = { ...before, ...fields, version: before.version + 1, updatedAt: new Date().toISOString() };
  // Human approval covers meaning; evidence, observation, parent and category refreshes keep it. History retains every revision.
  const meaningChanged = entity.name !== before.name || entity.description !== before.description || entity.expected !== before.expected;
  if (meaningChanged) entity.verification = "unverified";
  requireUniqueName(store, workspace, entity);
  if (before.parentId !== entity.parentId) assertUnprotected(store, workspace, before.parentId, entity.parentId);
  assertParent(store, workspace, entity.id, entity.parentId);
  store.writeEntity(workspace, entity, reason);
  return store.entity(workspace, entity.id, true);
}

function resolveReview(store: Store, workspace: string, change: Extract<Change, { operation: "resolve-proposal" }>, connection: Connection) {
  const review = change.review;
  const target = review.kind === "update" ? store.proposal(workspace, review.id).entityId : review.kind === "interpretation"
    ? store.get("SELECT entity_id FROM semantic_claims WHERE workspace_id=? AND id=?", workspace, review.id)?.entity_id
    : review.values?.associate || (() => {
      const capture = captureProposal(store, workspace, review.id);
      return "from" in capture.payload ? review.values?.from ?? capture.payload.from : undefined;
    })();
  const before = typeof target === "string" ? store.entity(workspace, target) : null;
  const result = curateProposal(store, workspace, connection.actor, { ...review, version: 0 }, connection.local.generation);
  return {
    operation: change.operation, id: result.resultId, before: snapshot(before),
    after: result.resultId ? snapshot(store.entity(workspace, result.resultId)) : null,
    detail: { proposal: review.id, kind: review.kind, decision: review.operation,
      original: result.original, reviewed: result.reviewed, sources: result.sources },
  };
}

function applyChange(store: Store, workspace: string, fields: Change, refs: Map<string, string>, starts: Map<string, number>, connection: Connection, batch: Batch): Delta {
  const ref = (value: string) => {
    if (!value.startsWith("@")) return value;
    const resolved = refs.get(value.slice(1));
    if (!resolved) throw new Error("Use a reference created earlier in this batch.");
    return resolved;
  };
  const reason = ("Delegated by " + connection.actor + " · " + batch.reason).slice(0, 600);
  const now = new Date().toISOString();
  const receipt = (before: Entity | null, after: Entity | null, detail?: unknown): Delta => ({
    operation: fields.operation, id: after?.id ?? before?.id ?? null, before: snapshot(before), after: snapshot(after), detail,
  });

  switch (fields.operation) {
    case "create": {
      if (refs.has(fields.ref)) throw new Error("Duplicate batch reference.");
      const parentId = fields.fields.parentId ? ref(fields.fields.parentId) : null;
      const id = entityId(workspace, `delegated:${connection.local.generation}:${batch.requestId}:${fields.ref}`);
      assertUnprotected(store, workspace, parentId);
      assertParent(store, workspace, id, parentId);
      const entity: Entity = { ...fields.fields, id, parentId, observed: fields.observed,
        sources: pinnedSources(store, workspace, fields.sources), verification: "unverified", version: 1, updatedAt: now };
      requireUniqueName(store, workspace, entity);
      store.writeEntity(workspace, entity, reason);
      refs.set(fields.ref, id);
      starts.set(id, 1);
      return receipt(null, store.entity(workspace, id), { ref: fields.ref });
    }
    case "update": {
      const before = requireVersion(store, workspace, ref(fields.id), fields.version, starts);
      const sources = fields.sources ? pinnedSources(store, workspace, fields.sources) : before.sources;
      checkSources(store, workspace, sources);
      const parentId = fields.fields.parentId === undefined ? before.parentId : fields.fields.parentId ? ref(fields.fields.parentId) : null;
      return receipt(before, update(store, workspace, before, { ...fields.fields, parentId, observed: fields.observed ?? before.observed, sources }, reason));
    }
    case "link": {
      const before = requireVersion(store, workspace, ref(fields.from), fields.version, starts);
      const to = store.entity(workspace, ref(fields.to));
      assertUnprotected(store, workspace, to.id);
      const existed = Boolean(store.get("SELECT 1 FROM relationships WHERE workspace_id=? AND source_id=? AND target_id=? AND label=? AND origin='manual'", workspace, before.id, to.id, fields.label));
      if (existed === !fields.remove) throw new Error("This relationship already has the requested state.");
      setLink(store, workspace, before.id, to.id, fields.label, fields.remove);
      return receipt(before, store.entity(workspace, before.id), { to: to.id, label: fields.label, removed: fields.remove, targetVersion: to.version });
    }
    case "archive": {
      const before = requireVersion(store, workspace, ref(fields.id), fields.version, starts, true);
      if (Boolean(before.archivedAt) !== fields.restore) throw new Error("This concept already has the requested archive state.");
      assertUnprotected(store, workspace, before.parentId);
      if (store.get("SELECT 1 FROM proposals WHERE workspace_id=? AND entity_id=? AND status='pending'", workspace, before.id)) {
        throw new Error("Resolve pending reviews on this concept before archiving.");
      }
      return receipt(before, archiveEntity(store, workspace, before.id, connection.actor, fields.restore));
    }
    case "restore-revision": {
      const before = requireVersion(store, workspace, ref(fields.id), fields.version, starts);
      const row = store.get("SELECT snapshot FROM revisions WHERE workspace_id=? AND entity_id=? AND version=?", workspace, before.id, fields.revision);
      if (!row) throw new Error("Revision not found.");
      const previous = JSON.parse(String(row.snapshot)) as Entity;
      const { name, description, expected, observed, sources, parentId, category } = previous;
      checkSources(store, workspace, sources);
      return receipt(before, update(store, workspace, before, { name, description, expected, observed, sources, parentId, category }, reason));
    }
    case "merge": {
      const keep = requireVersion(store, workspace, ref(fields.keep), fields.version, starts);
      const other = requireVersion(store, workspace, ref(fields.other), fields.otherVersion, starts);
      if (keep.expected && other.expected && keep.expected !== other.expected) throw new Error("The concepts state different intent. Ask a human reviewer to resolve it.");
      if (store.get("SELECT 1 FROM entities WHERE workspace_id=? AND parent_id=?", workspace, other.id)
        || store.get("SELECT 1 FROM proposals WHERE workspace_id=? AND entity_id=? AND status='pending'", workspace, other.id)
        || store.get("SELECT 1 FROM semantic_claims WHERE workspace_id=? AND entity_id=? AND state='pending'", workspace, other.id)) {
        throw new Error("Move child concepts and resolve pending reviews before merging this concept.");
      }
      const edges = store.all("SELECT source_id, target_id, label FROM relationships WHERE workspace_id=? AND origin='manual' AND (source_id=? OR target_id=?) LIMIT 101", workspace, other.id, other.id);
      if (edges.length > 100) throw new Error("This merge has too many relationships for a delegated batch.");
      assertUnprotected(store, workspace, keep.parentId, other.parentId, ...edges.flatMap(row => [String(row.source_id), String(row.target_id)]));
      const verification = store.all("SELECT id,requirement_id FROM verification_records WHERE workspace_id=? AND requirement_id=? LIMIT 101", workspace, other.id);
      const interpretations = store.all("SELECT id,entity_id FROM semantic_claims WHERE workspace_id=? AND entity_id=? LIMIT 101", workspace, other.id);
      const issues = store.all("SELECT issue_id,entity_id,actor,created_at FROM issue_links WHERE workspace_id=? AND entity_id=? LIMIT 101", workspace, other.id);
      if ([verification, interpretations, issues].some(items => items.length > 100)) throw new Error("This merge has too many linked records for delegated review.");
      return receipt(keep, mergeEntities(store, workspace, keep.id, other.id, connection.actor),
        { alias: snapshot(other), movedRelationships: edges, verification, interpretations, issues });
    }
    case "resolve-proposal": return resolveReview(store, workspace, fields, connection);
    case "accept-evidence": {
      const proposal = store.proposal(workspace, fields.id);
      const before = store.entity(workspace, proposal.entityId);
      assertUnprotected(store, workspace, before.id);
      if (proposal.status !== "pending" || !evidenceOnly(proposal, before)) throw new Error("This review changes more than source evidence.");
      checkSources(store, workspace, proposal.patch.sources!);
      review(store, workspace, fields.id, "accepted", fields.editVersion);
      return receipt(before, store.entity(workspace, before.id), { proposal: proposal.id });
    }
  }
}

function receiptSummary(changes: Delta[]) {
  return changes.map(({ operation, id, after, detail }, ordinal) => ({
    operation, id, ordinal, version: after?.version, archived: Boolean(after?.archivedAt),
    ...(operation === "create" ? detail as { ref: string } : {}),
  }));
}

export function manageKnowledge(store: Store, workspace: string, context: Connection, input: z.input<typeof knowledgeBatchInput>) {
  const batch = knowledgeBatchInput.parse(input);
  const { approval, ...request } = batch;
  if (Buffer.byteLength(JSON.stringify(request)) > 64 * 1024) throw new Error("Reduce this batch to 64 KiB or less.");
  const requestHash = digest(request);
  return store.transaction(() => {
    const { grantedBy } = assertAgentScope(store, workspace, context.local, "full");
    if (!grantedBy) throw new Error("A human grant is required.");
    const prior = store.get("SELECT id,request_hash,changes FROM knowledge_operations WHERE workspace_id=? AND grant_id=? AND request_id=?",
      workspace, context.local.generation, batch.requestId);
    if (prior) {
      if (prior.request_hash !== requestHash) throw new Error("Request ID already used for different changes.");
      return { applied: true, id: prior.id, changes: receiptSummary(JSON.parse(String(prior.changes))) };
    }
    if (batch.session && !store.get("SELECT 1 FROM agent_sessions WHERE workspace_id=? AND id=?", workspace, batch.session)) throw new Error("Session not found.");
    if (batch.run && !store.get("SELECT 1 FROM enrichment_runs WHERE workspace_id=? AND id=? AND status='open' AND created_by=?",
      workspace, batch.run, context.actor.slice(0, 160))) throw new Error("Open enrichment run not found for this agent.");
    const refs = new Map<string, string>();
    const starts = new Map<string, number>();
    const apply = () => batch.changes.map((item, index) => {
      try { return applyChange(store, workspace, item, refs, starts, context, batch); }
      catch (error) { throw new Error(`Change ${index + 1}: ${(error as Error).message}`); }
    });
    const changes = approval ? apply() : store.preview(apply);
    if (Buffer.byteLength(JSON.stringify(changes)) > 512 * 1024) throw new Error("Audit history would exceed the batch limit. Split this request.");
    // Archive timestamps vary between runs. Revisions, source blobs and field values remain pinned by the preview.
    const stable = changes.map(item => ({ ...item, before: item.before && { ...item.before, archivedAt: Boolean(item.before.archivedAt) },
      after: item.after && { ...item.after, archivedAt: Boolean(item.after.archivedAt) } }));
    // Capture approval uses a fresh ID on application. Bind the submitted proposal and reviewed payload.
    for (const item of stable) if (item.operation === "resolve-proposal" && !item.before && item.after) {
      item.id = null; item.after.id = "";
    }
    const fingerprint = digest([workspace, context.local.generation, requestHash, stable]);
    if (!approval) {
      return { applied: false, approval: fingerprint, changes: receiptSummary(changes), effects: changes.map(change => ({
        previousName: change.before?.name, proposedName: change.after?.name,
        fields: change.after ? Object.keys(change.after).filter(key =>
          key !== "version" && JSON.stringify(change.before?.[key as keyof Snapshot]) !== JSON.stringify(change.after?.[key as keyof Snapshot])) : [],
        citations: change.after?.sources.slice(0,8).map(({path,line,blob}) => ({path,line,blob})),
        alias: change.operation === "merge" ? (change.detail as { alias: Snapshot }).alias.id : undefined,
      })) };
    }
    if (approval !== fingerprint) throw new Error("The preview changed. Preview the batch against current revisions and cited blobs.");
    assertAgentScope(store, workspace, context.local, "full");
    const id = fingerprint.slice(0, 32);
    store.run(`INSERT INTO knowledge_operations
      (workspace_id,id,grant_id,client,actor,granted_by,request_id,request_hash,session_id,run_id,reason,created_at,changes)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`, workspace, id, context.local.generation, context.local.client, context.actor, grantedBy,
    batch.requestId, requestHash, batch.session ?? null, batch.run ?? null, batch.reason, Date.now(), JSON.stringify(changes));
    return { applied: true, id, changes: receiptSummary(changes) };
  });
}

export function delegatedRevision(store: Store, workspace: string, entity: string, version: number) {
  const row = store.get(`SELECT k.id,k.actor,k.created_at AS createdAt FROM knowledge_operations k,json_each(k.changes) c
    WHERE k.workspace_id=? AND json_extract(c.value,'$.id')=? AND json_extract(c.value,'$.after.version')=?
    AND coalesce(json_extract(c.value,'$.before.version'),0)<>? ORDER BY k.created_at DESC LIMIT 1`, workspace, entity, version, version);
  return row ? { id: String(row.id), actor: String(row.actor), createdAt: Number(row.createdAt) } : null;
}

export function knowledgeHistory(store: Store, workspace: string, filter: { limit?: number; offset?: number; id?: string; session?: string; run?: string; client?: string; operation?: string; since?: number } = {}) {
  return store.all(`SELECT id,client,actor,granted_by AS grantedBy,session_id AS session,run_id AS run,reason,created_at AS createdAt,changes
    FROM knowledge_operations WHERE workspace_id=? AND (? IS NULL OR id=?) AND (? IS NULL OR session_id=?) AND (? IS NULL OR run_id=?)
    AND (? IS NULL OR client=?) AND (? IS NULL OR EXISTS (SELECT 1 FROM json_each(changes) WHERE json_extract(value,'$.operation')=?)) AND created_at>=? ORDER BY created_at DESC,id LIMIT ? OFFSET ?`, workspace, filter.id ?? null, filter.id ?? null,
  filter.session ?? null, filter.session ?? null, filter.run ?? null, filter.run ?? null, filter.client ?? null, filter.client ?? null,
  filter.operation ?? null, filter.operation ?? null, filter.since ?? 0, filter.limit ?? 12, filter.offset ?? 0).map(row => {
    const parsed = JSON.parse(String(row.changes)) as Delta[];
    const undone = filter.id ? store.all("SELECT ordinal,actor,reason,created_at AS createdAt,resulting_revision AS revision FROM knowledge_undos WHERE workspace_id=? AND operation_id=?",
      workspace, filter.id) : [];
    return { id: String(row.id), client: String(row.client), actor: String(row.actor), grantedBy: String(row.grantedBy),
      reason: String(row.reason), session: row.session == null ? null : String(row.session), run: row.run == null ? null : String(row.run),
      createdAt: Number(row.createdAt), changes: receiptSummary(parsed), detail: filter.id ? parsed : undefined, undone };
  });
}

export function undoKnowledge(store: Store, workspace: string, id: string, ordinal: number, actor: string, reason: string) {
  return store.transaction(() => {
    const row = store.get("SELECT changes FROM knowledge_operations WHERE workspace_id=? AND id=?", workspace, id);
    const delta = row && (JSON.parse(String(row.changes)) as Delta[])[ordinal];
    if (!delta?.after || !delta.id || !["create", "update", "restore-revision", "link", "archive"].includes(delta.operation)) {
      throw new Error("This change requires a compensating human edit.");
    }
    if (store.get("SELECT 1 FROM knowledge_undos WHERE workspace_id=? AND operation_id=? AND ordinal=?", workspace, id, ordinal)) throw new Error("This change has already been undone.");
    const current = store.entity(workspace, delta.id, true);
    if (current.version !== delta.after.version || Boolean(current.archivedAt) !== Boolean(delta.after.archivedAt)) {
      throw new Error("Later edits exist. Compare revisions before making a compensating edit.");
    }
    if (delta.operation === "create") {
      if (store.get("SELECT 1 FROM relationships WHERE workspace_id=? AND (source_id=? OR target_id=?)", workspace, current.id, current.id)
        || store.get("SELECT 1 FROM proposals WHERE workspace_id=? AND entity_id=?", workspace, current.id)
        || store.get("SELECT 1 FROM semantic_claims WHERE workspace_id=? AND entity_id=?", workspace, current.id)
        || store.get("SELECT 1 FROM verification_records WHERE workspace_id=? AND requirement_id=?", workspace, current.id)) {
        throw new Error("This concept has dependent work. Resolve it before archiving.");
      }
      archiveEntity(store, workspace, current.id, actor);
    } else if (delta.operation === "archive") {
      if (!current.archivedAt && store.get("SELECT 1 FROM proposals WHERE workspace_id=? AND entity_id=? AND status='pending'", workspace, current.id)) {
        throw new Error("A pending proposal depends on this concept.");
      }
      archiveEntity(store, workspace, current.id, actor, !delta.before?.archivedAt);
    } else if (delta.operation === "link") {
      const { to, label, removed, targetVersion } = delta.detail as { to: string; label: string; removed: boolean; targetVersion: number };
      if (store.entity(workspace, to).version !== targetVersion) throw new Error("The relationship target has changed.");
      setLink(store, workspace, current.id, to, label, !removed);
    } else if (delta.before) {
      const { name, description, expected, observed, sources, parentId, category } = delta.before;
      assertParent(store, workspace, current.id, parentId);
      requireUniqueName(store, workspace, { ...current, name });
      store.writeEntity(workspace, { ...current, name, description, expected, observed, sources, parentId, category,
        verification: "unverified", version: current.version + 1, updatedAt: new Date().toISOString() }, `Reversed delegated change by ${actor}: ${reason}`.slice(0, 600));
    }
    const version = store.entity(workspace, current.id, true).version;
    store.run("INSERT INTO knowledge_undos VALUES (?,?,?,?,?,?,?)", workspace, id, ordinal, actor, reason, Date.now(), version);
    return { id: current.id, version };
  });
}
