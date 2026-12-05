import { z } from "zod";
import { reviewCapture } from "./capture.ts";
import { isTestEntity } from "./coverage.ts";
import type { RequirementCoverage } from "./coverage.ts";
import { similarity, tokenSimilarity, tokens } from "./model.ts";
import type { Entity, Relationship } from "./model.ts";
import { review } from "./service.ts";
import type { Store } from "./store.ts";

const time = () => new Date().toISOString();
const authored = (entity: Entity) => !entity.extracted;

export interface DuplicatePair { keep: { id: string; name: string; kind: string }; other: { id: string; name: string; kind: string }; reason: string; score: number }

/**
 * Pairs of active entities that probably describe the same thing. Extracted entities are only compared with authored
 * ones: two files with similar names are not duplicates, but a person's "Session handling" and the extracted
 * "sessions" module may be.
 */
export function duplicates(entities: Entity[], limit = 30): DuplicatePair[] {
  const pairs: DuplicatePair[] = [];
  const candidates = entities.filter(entity => !isTestEntity(entity));
  const namesByIndex = candidates.map(entity => tokens(entity.name));
  const intentByIndex = candidates.map(entity => tokens(entity.expected));
  const authoredIndices = candidates.flatMap((entity, index) => authored(entity) ? [index] : []);
  for (let i = 0; i < candidates.length; i++) {
    const all = authored(candidates[i]);
    for (let k = all ? i + 1 : 0; k < (all ? candidates.length : authoredIndices.length); k++) {
      const j = all ? k : authoredIndices[k];
      if (j <= i) continue;
      const [a, b] = [candidates[i], candidates[j]];
      if (a.kind !== b.kind) continue;
      const names = tokenSimilarity(namesByIndex[i], namesByIndex[j]);
      const intent = tokenSimilarity(intentByIndex[i], intentByIndex[j]);
      const sameSources = a.sources.length > 0 && a.sources.every(source => b.sources.some(other => other.path === source.path));
      const score = Math.max(names, intent * 0.95, sameSources && names > 0.3 ? 0.7 : 0);
      if (score < 0.6) continue;
      // Keep the entity with more standing: approved, then extracted (its ID survives sync), then older revisions.
      const weight = (entity: Entity) => (entity.verification === "verified" ? 4 : 0) + (entity.extracted ? 2 : 0) + Math.min(entity.version, 9) / 10;
      const [keep, other] = weight(a) >= weight(b) ? [a, b] : [b, a];
      pairs.push({ keep: { id: keep.id, name: keep.name, kind: keep.kind }, other: { id: other.id, name: other.name, kind: other.kind }, score,
        reason: names >= 0.6 ? "Similar names" : intent >= 0.6 ? "Similar intended behavior" : "Same sources and similar names" });
    }
  }
  return pairs.sort((a, b) => b.score - a.score).slice(0, limit);
}

const negation = /\b(?:not|never|no|cannot|can't|must not|mustn't|without|disallow(?:ed)?|forbid(?:den)?|reject(?:s|ed)?)\b/i;
const statusOf = (text: string) => /\bHTTP\s+([1-5]\d\d)\b/i.exec(text)?.[1];
const quantities = (text: string) => new Map([...text.matchAll(/\b(\d+(?:\.\d+)?)\s*(seconds?|minutes?|hours?|days?|weeks?|attempts?|times|requests?|characters?|items?|mb|kb|gb|%)/gi)]
  .map(match => [match[2].toLowerCase().replace(/s$/, ""), match[1]]));

/** Explains why two intent statements may contradict each other, or returns null. Heuristic; people decide. */
export function contradiction(a: string, b: string) {
  if (!a.trim() || !b.trim()) return null;
  const overlap = similarity(a.replace(negation, " "), b.replace(negation, " "));
  if (overlap >= 0.45 && negation.test(a) !== negation.test(b)) return "One statement negates the other.";
  const [left, right] = [statusOf(a), statusOf(b)];
  if (left && right && left !== right && overlap >= 0.3) return `Different HTTP statuses: ${left} and ${right}.`;
  const [first, second] = [quantities(a), quantities(b)];
  for (const [unit, value] of first) {
    if (second.has(unit) && second.get(unit) !== value && overlap >= 0.3) return `Different limits: ${value} vs ${second.get(unit)} ${unit}s.`;
  }
  return null;
}

export interface Conflict { a: { id: string; name: string }; b: { id: string; name: string }; reason: string }

/** Possible contradictions among requirements and decisions that share implementation or a feature. */
export function conflicts(entities: Entity[], coverage: RequirementCoverage[], limit = 20): Conflict[] {
  const intent = entities.filter(entity => (entity.kind === "requirement" || entity.kind === "decision") && entity.expected.trim());
  const scope = new Map(coverage.map(item => [item.id, new Set([...item.implementation.map(impl => impl.id), item.feature?.id ?? ""].filter(Boolean))]));
  const found: Conflict[] = [];
  for (let i = 0; i < intent.length; i++) {
    for (let j = i + 1; j < intent.length && found.length < limit; j++) {
      const [a, b] = [intent[i], intent[j]];
      const shared = [...(scope.get(a.id) ?? [])].some(id => scope.get(b.id)?.has(id)) || a.parentId === b.parentId && a.parentId !== null;
      const reason = contradiction(a.expected, b.expected);
      if (reason && (shared || similarity(a.expected, b.expected) >= 0.5)) found.push({ a: { id: a.id, name: a.name }, b: { id: b.id, name: b.name }, reason });
    }
  }
  return found;
}

export interface Completeness { checks: { label: string; done: boolean; detail?: string }[]; done: number; total: number }

/** What is known about a feature or requirement, as concrete checks rather than a score. */
export function completeness(entity: Entity, entities: Entity[], relationships: Relationship[], coverage: RequirementCoverage[]): Completeness | null {
  const checks: Completeness["checks"] = [];
  if (entity.kind === "feature") {
    const requirements = coverage.filter(item => item.feature?.id === entity.id);
    checks.push({ label: "Describes what users can do", done: Boolean(entity.description.trim() || entity.expected.trim()) });
    checks.push({ label: "Has requirements", done: requirements.length > 0, detail: requirements.length ? `${requirements.length}` : undefined });
    checks.push({ label: "Requirements approved", done: requirements.length > 0 && requirements.every(item => item.approved),
      detail: requirements.length ? `${requirements.filter(item => item.approved).length}/${requirements.length}` : undefined });
    checks.push({ label: "Requirements have passing tests", done: requirements.length > 0 && requirements.every(item => ["passing", "verified"].includes(item.verification.state)),
      detail: requirements.length ? `${requirements.filter(item => ["passing", "verified"].includes(item.verification.state)).length}/${requirements.length}` : undefined });
    checks.push({ label: "Linked to implementation", done: entity.sources.length > 0 || relationships.some(edge => edge.from === entity.id || edge.to === entity.id) ||
      entities.some(item => item.parentId === entity.id) });
  } else if (entity.kind === "requirement") {
    const item = coverage.find(entry => entry.id === entity.id);
    checks.push({ label: "States expected behavior", done: Boolean(entity.expected.trim()) });
    checks.push({ label: "Belongs to a feature", done: Boolean(item?.feature) });
    checks.push({ label: "Linked to implementation", done: Boolean(item?.implementation.length) });
    checks.push({ label: "Has associated tests", done: Boolean(item?.tests.length) });
    checks.push({ label: "Fresh passing results", done: ["passing", "verified"].includes(item?.verification.state ?? "") });
    checks.push({ label: "Approved by a person", done: entity.verification === "verified" });
  } else if (entity.kind === "decision") {
    checks.push({ label: "States the decision", done: Boolean(entity.expected.trim()) });
    checks.push({ label: "Explains context", done: Boolean(entity.description.trim()) });
    checks.push({ label: "Connected to what it affects", done: relationships.some(edge => edge.from === entity.id || edge.to === entity.id) || Boolean(entity.parentId) });
    checks.push({ label: "Approved by a person", done: entity.verification === "verified" });
  } else {
    return null;
  }
  return { checks, done: checks.filter(check => check.done).length, total: checks.length };
}

function rewriteReferences(store: Store, workspace: string, from: string, to: string) {
  for (const edge of store.all("SELECT source_id, target_id, label FROM relationships WHERE workspace_id=? AND origin='manual' AND (source_id=? OR target_id=?)", workspace, from, from)) {
    const source = edge.source_id === from ? to : String(edge.source_id);
    const target = edge.target_id === from ? to : String(edge.target_id);
    store.run("DELETE FROM relationships WHERE workspace_id=? AND source_id=? AND target_id=? AND label=? AND origin='manual'", workspace, edge.source_id, edge.target_id, edge.label);
    if (source !== target) store.run("INSERT OR IGNORE INTO relationships VALUES (?,?,?,?, 'manual')", workspace, source, target, edge.label);
  }
  store.run("UPDATE entities SET parent_id=? WHERE workspace_id=? AND parent_id=? AND id<>?", to, workspace, from, to);
  store.run("UPDATE semantic_claims SET entity_id=? WHERE workspace_id=? AND entity_id=?", to, workspace, from);
  store.run("UPDATE verification_records SET requirement_id=? WHERE workspace_id=? AND requirement_id=?", to, workspace, from);
  store.run("UPDATE OR IGNORE issue_links SET entity_id=? WHERE workspace_id=? AND entity_id=?", to, workspace, from);
  store.run("DELETE FROM issue_links WHERE workspace_id=? AND entity_id=?", workspace, from);
  store.run(`UPDATE work_records SET entities=(SELECT json_group_array(DISTINCT CASE WHEN value=? THEN ? ELSE value END) FROM json_each(entities))
    WHERE workspace_id=? AND EXISTS (SELECT 1 FROM json_each(entities) WHERE value=?)`, from, to, workspace, from);
  store.run("UPDATE proposals SET status='superseded' WHERE workspace_id=? AND entity_id=? AND status='pending'", workspace, from);
}

/**
 * Merges one entity into another. Relationships, children, interpretations, verification results, issue links and work
 * history move to the kept entity; empty fields are filled from the merged one. The merged entity is archived with a
 * pointer, never deleted, so its revisions remain readable. Extracted entities can be kept but not merged away,
 * because the next sync would recreate them.
 */
export function mergeEntities(store: Store, workspace: string, keepId: string, otherId: string, actor: string) {
  if (keepId === otherId) throw new Error("Choose two different entities.");
  return store.transaction(() => {
    const keep = store.entity(workspace, keepId);
    const other = store.entity(workspace, otherId);
    if (keep.kind !== other.kind) throw new Error("Only entities of the same kind can be merged.");
    if (other.extracted) throw new Error(`“${other.name}” is maintained by repository analysis. Merge it the other way, or archive it.`);
    const seen = new Set([keep.id, other.id]);
    for (let parent = keep.parentId; parent; ) {
      if (seen.has(parent)) throw new Error("Move the kept entity outside the other entity’s hierarchy before merging.");
      seen.add(parent);
      parent = store.entity(workspace, parent, true).parentId;
    }
    rewriteReferences(store, workspace, other.id, keep.id);
    const filled = {
      description: keep.description || other.description, expected: keep.expected || other.expected,
      sources: [...new Map([...keep.sources, ...other.sources].map(source =>
        [JSON.stringify([source.path, source.line, source.blob, source.commit, source.snapshot]), source])).values()], category: keep.category ?? other.category ?? null,
    };
    const changedMeaning = filled.description !== keep.description || filled.expected !== keep.expected;
    store.writeEntity(workspace, { ...keep, ...filled, verification: changedMeaning ? "unverified" : keep.verification,
      version: keep.version + 1, updatedAt: time() }, `Merged “${other.name}” into this entity (${actor})`.slice(0, 600));
    store.writeEntity(workspace, { ...other, version: other.version + 1, updatedAt: time() }, `Merged into “${keep.name}” by ${actor}`.slice(0, 600));
    store.run("UPDATE entities SET archived_at=?, merged_into=? WHERE workspace_id=? AND id=?", time(), keep.id, workspace, other.id);
    return store.entity(workspace, keep.id);
  });
}

export function archiveEntity(store: Store, workspace: string, id: string, actor: string, restore = false) {
  return store.transaction(() => {
    const entity = store.entity(workspace, id, true);
    if (restore) {
      if (!entity.archivedAt) return entity;
      if (entity.mergedInto) throw new Error("Merged entities stay merged. Recreate the knowledge if it is distinct.");
      if (entity.parentId && store.entity(workspace, entity.parentId, true).archivedAt) {
        throw new Error("Restore the parent entity first.");
      }
      store.run("UPDATE entities SET archived_at=NULL WHERE workspace_id=? AND id=?", workspace, id);
      store.writeEntity(workspace, { ...entity, version: entity.version + 1, updatedAt: time() }, `Restored from archive by ${actor}`);
      return store.entity(workspace, id);
    }
    if (entity.archivedAt) return entity;
    const children = store.all("SELECT name FROM entities WHERE workspace_id=? AND parent_id=? AND archived_at IS NULL", workspace, id);
    if (children.length) throw new Error(`Move or archive its ${children.length} child ${children.length === 1 ? "entity" : "entities"} first (e.g. “${children[0].name}”).`);
    store.writeEntity(workspace, { ...entity, version: entity.version + 1, updatedAt: time() }, `Archived by ${actor}`);
    store.run("UPDATE entities SET archived_at=? WHERE workspace_id=? AND id=?", time(), workspace, id);
    store.run("UPDATE proposals SET status='superseded' WHERE workspace_id=? AND entity_id=? AND status='pending'", workspace, id);
    return { ...entity, archivedAt: time() };
  });
}

export function archived(store: Store, workspace: string) {
  return store.entities(workspace, true).filter(entity => entity.archivedAt).slice(0, 200);
}

export const bulkInput = z.object({
  proposals: z.array(z.object({ id: z.string().min(1).max(100), editVersion: z.number().int().nonnegative() })).max(200).default([]),
  captures: z.array(z.string().min(1).max(100)).max(200).default([]),
  accept: z.boolean(),
});

/** Applies one decision to many proposals. Each item succeeds or fails on its own; failures are reported, not hidden. */
export function bulkReview(store: Store, workspace: string, reviewer: string, input: z.input<typeof bulkInput>) {
  const fields = bulkInput.parse(input);
  const failed: { id: string; error: string }[] = [];
  let applied = 0;
  for (const item of fields.proposals) {
    try { store.transaction(() => review(store, workspace, item.id, fields.accept ? "accepted" : "dismissed", item.editVersion)); applied++; }
    catch (error) { failed.push({ id: item.id, error: error instanceof Error ? error.message : "Failed." }); }
  }
  for (const id of fields.captures) {
    try { reviewCapture(store, workspace, reviewer, id, fields.accept); applied++; }
    catch (error) { failed.push({ id, error: error instanceof Error ? error.message : "Failed." }); }
  }
  return { applied, failed };
}

/** Word-level difference between two texts, for revision comparison. */
export function wordDiff(before: string, after: string) {
  const a = before.split(/(\s+)/);
  const b = after.split(/(\s+)/);
  if (a.length * b.length > 400_000) return [{ type: "removed" as const, text: before }, { type: "added" as const, text: after }];
  const table = Array.from({ length: a.length + 1 }, () => new Uint32Array(b.length + 1));
  for (let i = a.length - 1; i >= 0; i--) for (let j = b.length - 1; j >= 0; j--) {
    table[i][j] = a[i] === b[j] ? table[i + 1][j + 1] + 1 : Math.max(table[i + 1][j], table[i][j + 1]);
  }
  const parts: { type: "same" | "added" | "removed"; text: string }[] = [];
  const push = (type: "same" | "added" | "removed", text: string) => {
    const last = parts.at(-1);
    if (last?.type === type) last.text += text; else parts.push({ type, text });
  };
  let i = 0, j = 0;
  while (i < a.length && j < b.length) {
    if (a[i] === b[j]) { push("same", a[i]); i++; j++; }
    else if (table[i + 1][j] >= table[i][j + 1]) push("removed", a[i++]);
    else push("added", b[j++]);
  }
  while (i < a.length) push("removed", a[i++]);
  while (j < b.length) push("added", b[j++]);
  return parts;
}

export { tokens };
