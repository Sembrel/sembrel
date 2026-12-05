import { assertUnprotected } from "./knowledge-protection.ts";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import { captureProposal, entityProposalInput, likelyDuplicate, linkProposalInput, reviewCapture } from "./capture.ts";
import type { CaptureProposal, EntityPayload } from "./capture.ts";
import { claimInput, reviewInterpretation, semanticClaims } from "./semantic.ts";
import type { SemanticClaim } from "./semantic.ts";
import { assertParent, entityCreate, entityEdit, locate, readIndexedEvidence, review, setLink } from "./service.ts";
import { reviewKinds, reviewRecord } from "./review-records.ts";
import type { ReviewKind, ReviewRecord, ReviewValues } from "./review-records.ts";
import { evidenceOnly } from "./model.ts";
import type { Entity, Proposal, Source } from "./model.ts";
import type { Store } from "./store.ts";

export const curateInput = z.object({
  kind: z.enum(reviewKinds), id: z.string().min(1).max(100), version: z.number().int().nonnegative(),
  operation: z.enum(["save", "accept", "dismiss"]), values: z.record(z.string().max(40), z.string().max(36_000)).optional(),
  refreshEvidence: z.boolean().optional(), resetSources: z.boolean().optional(), editVersion: z.number().int().nonnegative().optional(),
});

export interface CurationItem {
  kind: ReviewKind;
  id: string;
  type: "entity" | "link" | "update" | "interpretation";
  values: ReviewValues;
  initialValues?: ReviewValues;
  sources: Source[];
  staleEvidence: boolean;
  record: ReviewRecord | null;
  actor: string | null;
  runId: string | null;
  duplicate: CaptureProposal["duplicateOf"];
}

const sourceText = (sources: Source[]) => sources.map(source => `${source.path}:${source.line}`).join("\n");
const linkText = (links: EntityPayload["links"]) => links.map(link => `${link.label} | ${link.target}`).join("\n");

function entityValues(entity: Pick<Entity, "name" | "kind" | "description" | "expected" | "observed" | "category" | "parentId" | "sources">) {
  return { name: entity.name, kind: entity.kind, description: entity.description, expected: entity.expected, observed: entity.observed,
    category: entity.category ?? "", parentId: entity.parentId ?? "", sources: sourceText(entity.sources), links: "" };
}

export function sourceIndex(store: Store, workspace: string) {
  return new Map(store.all("SELECT path,blob FROM file_index WHERE workspace_id=?", workspace).map(row => [String(row.path), String(row.blob)]));
}

function item(
  store: Store, workspace: string, entry: CaptureProposal | Proposal | SemanticClaim, entities: Map<string, Entity>,
  indexed: Map<string, string>, suggestions: boolean,
): CurationItem | null {
  let kind: ReviewKind, type: CurationItem["type"], values: ReviewValues, sources: Source[] = [], actor: string | null, runId: string | null;
  let duplicate: CurationItem["duplicate"] = null;
  let initialValues: ReviewValues | undefined;
  if ("payload" in entry) {
    kind = "capture"; type = entry.type; actor = entry.actor; runId = entry.runId;
    if ("kind" in entry.payload) {
      const payload = entry.payload;
      sources = payload.sources;
      values = { ...entityValues({ ...payload, observed: payload.observed ?? "" }), rationale: payload.rationale, links: linkText(payload.links), associate: "" };
      if (suggestions && entry.status === "pending") {
        duplicate = entry.duplicateOf ?? likelyDuplicate(store, workspace, payload.kind, payload.name, payload.expected, entry.id, entities.values());
      }
    } else values = { ...entry.payload };
  } else if ("claim" in entry) {
    kind = type = "interpretation";
    actor = entry.actor ?? entry.model;
    runId = store.get("SELECT run_id FROM semantic_claims WHERE workspace_id=? AND id=?", workspace, entry.id)?.run_id as string | null;
    sources = [entry.source];
    values = { claim: entry.claim, category: entry.category, confidence: entry.confidence, sources: sourceText(sources), excerpt: entry.evidence ?? "" };
  } else {
    if (entry.origin !== "agent") return null;
    const entity = entities.get(entry.entityId);
    if (!entity) return null;
    kind = type = "update";
    const row = store.get("SELECT original_patch,agent_actor,agent_run_id FROM proposals WHERE workspace_id=? AND id=?", workspace, entry.id)!;
    const original = row.original_patch ? JSON.parse(String(row.original_patch)) as Proposal["patch"] : entry.patch;
    actor = typeof row.agent_actor === "string" ? row.agent_actor : null;
    runId = typeof row.agent_run_id === "string" ? row.agent_run_id : null;
    const revision = entity.version !== entry.baseVersion ? store.get("SELECT snapshot FROM revisions WHERE workspace_id=? AND entity_id=? AND version=?",
      workspace, entity.id, entry.baseVersion) : null;
    const base = revision ? JSON.parse(String(revision.snapshot)) as Entity : entity;
    sources = base.sources;
    values = { ...entityValues({ ...base, ...original }), rationale: "" };
    if (row.original_patch) initialValues = { ...entityValues({ ...entity, ...entry.patch }), rationale: "" };
  }
  const record = reviewRecord(store, workspace, kind, entry.id);
  const effective = record?.sources ?? sources;
  const mode = effective.length && !indexed.size ? store.workspace(workspace).sourceMode : null;
  const indexedRepository = indexed.size > 0 || mode === "live" || mode === "committed" || mode === "remote";
  return { id: entry.id, kind, type, values: record?.original ?? values, initialValues, sources: record?.originalSources ?? sources,
    record, actor, runId, duplicate,
    staleEvidence: (indexedRepository && effective.some(ref => indexed.get(ref.path) !== ref.blob)) ||
      (!record && "claim" in entry && entry.stale) };
}

export function curationItems(store: Store, workspace: string, captures: CaptureProposal[], proposals: Proposal[], interpretations: SemanticClaim[], entities: Entity[]) {
  const byId = new Map(entities.map(entity => [entity.id, entity]));
  const indexed = sourceIndex(store, workspace);
  return [...captures, ...proposals, ...interpretations].flatMap(entry => {
    const result = item(store, workspace, entry, byId, indexed, true);
    return result ? [result] : [];
  });
}

function reviewSources(store: Store, workspace: string, text: string, pins: Source[], indexed: Map<string, string>, refresh = false) {
  const lines = text.split("\n").map(line => line.trim()).filter(Boolean);
  if (lines.length > 40) throw new Error("Cite at most 40 source references.");
  const { commit, snapshot } = store.workspace(workspace);
  return [...new Set(lines)].map(line => {
    const match = /^(.+):(\d+)$/.exec(line);
    const path = (match?.[1] ?? line).replaceAll("\\", "/");
    const number = z.number().int().min(1).max(1_000_000).parse(Number(match?.[2] ?? 1));
    const prior = pins.find(source => source.path === path && source.line === number);
    if (prior && !refresh) return prior;
    const blob = indexed.get(path);
    if (!blob) throw new Error(`“${path}” is not in the current repository index.`);
    return { path, line: number, blob, commit, ...(snapshot ? { snapshot } : {}) };
  });
}

function active(store: Store, workspace: string, reference: string) {
  const entity = locate(store, workspace, reference);
  if (entity.archivedAt) throw new Error("Choose an active concept.");
  return entity;
}

function reviewLinks(store: Store, workspace: string, text: string) {
  const lines = text.split("\n").map(line => line.trim()).filter(Boolean);
  if (lines.length > 8) throw new Error("Add up to eight relationships.");
  return lines.map(line => {
    const split = line.indexOf("|");
    if (split < 0) throw new Error("Use a relationship label followed by | and the target concept.");
    return { label: z.string().trim().min(1).max(60).parse(line.slice(0, split)),
      target: active(store, workspace, line.slice(split + 1).trim()).id };
  });
}

function reviewEntry(store: Store, workspace: string, kind: ReviewKind, id: string) {
  if (kind === "capture") return captureProposal(store, workspace, id);
  if (kind === "update") return store.proposal(workspace, id);
  const row = store.get("SELECT entity_id FROM semantic_claims WHERE workspace_id=? AND id=?", workspace, id);
  return row ? semanticClaims(store, workspace, String(row.entity_id)).find(claim => claim.id === id) : null;
}

export function leaseProposalEdit(store: Store, workspace: string, owner: string, kind: ReviewKind, id: string, lease?: string, release = false) {
  return store.transaction(() => {
    const now = Date.now();
    store.run("DELETE FROM proposal_edit_leases WHERE workspace_id=? AND expires_at<=?", workspace, now);
    if (lease && release) {
      store.run("DELETE FROM proposal_edit_leases WHERE workspace_id=? AND kind=? AND proposal_id=? AND id=? AND owner=?", workspace, kind, id, lease, owner);
      return lease;
    }
    const entry = reviewEntry(store, workspace, kind, id);
    if (!entry || ("state" in entry ? entry.state : entry.status) !== "pending") throw new Error("This proposal is no longer pending.");
    const expires = now + 10 * 60_000;
    if (lease) {
      const result = store.run("UPDATE proposal_edit_leases SET expires_at=? WHERE workspace_id=? AND kind=? AND proposal_id=? AND id=? AND owner=?",
        expires, workspace, kind, id, lease, owner);
      if (!result.changes) throw new Error("The editing reservation expired. Reopen the proposal.");
      return lease;
    }
    const next = randomUUID();
    store.run("INSERT INTO proposal_edit_leases VALUES (?,?,?,?,?,?)", workspace, kind, id, next, owner, expires);
    return next;
  });
}

export function readProposalEvidence(store: Store, workspace: string, kind: ReviewKind, id: string, index: number, reviewed: boolean) {
  const entry = reviewEntry(store, workspace, kind, id);
  if (!entry) throw new Error("Proposal not found.");
  const entity = "entityId" in entry ? store.entity(workspace, entry.entityId) : null;
  const current = item(store, workspace, entry, new Map(entity ? [[entity.id, entity]] : []), new Map(), false);
  const source = (reviewed ? current?.record?.sources : current?.sources)?.[index];
  if (!source) throw new Error("Evidence not found.");
  return readIndexedEvidence(store, store.workspace(workspace), source);
}

export function curateProposal(store: Store, workspace: string, reviewer: string, input: z.input<typeof curateInput>, delegatedGrant?: string) {
  const fields = curateInput.parse(input);
  return store.transaction(() => {
    const entry = reviewEntry(store, workspace, fields.kind, fields.id);
    if (!entry || ("state" in entry ? entry.state : entry.status) !== "pending") throw new Error("This proposal is no longer pending.");
    if ("editVersion" in entry && entry.editVersion !== fields.editVersion) throw new Error("This proposal changed. Reload it before reviewing.");
    const entity = "entityId" in entry ? store.entity(workspace, entry.entityId) : null;
    const indexed = sourceIndex(store, workspace);
    const current = item(store, workspace, entry, new Map(entity ? [[entity.id, entity]] : []), indexed, false);
    if (!current) throw new Error("Only pending agent updates are editable.");
    const prior = current.record;
    if (delegatedGrant && prior && !prior.outcome) throw new Error("A human review draft exists. Leave this proposal for its reviewer.");
    if (delegatedGrant && store.get("SELECT 1 FROM proposal_edit_leases WHERE workspace_id=? AND kind=? AND proposal_id=? AND expires_at>?",
      workspace, fields.kind, fields.id, Date.now())) throw new Error("A human is editing this proposal. Leave it for its reviewer.");
    if (delegatedGrant) assertUnprotected(store, workspace, entity?.id);
    if ((prior?.version ?? 0) !== fields.version) throw new Error("Another reviewer changed this draft. Reload it before continuing.");
    const original = current.values;
    const baseline = prior?.reviewed ?? current.initialValues ?? original;
    const values = { ...baseline };
    if (fields.operation !== "dismiss") {
      for (const key of Object.keys(original)) {
        if (key !== "excerpt" && !(current.type === "update" && key === "kind") && fields.values?.[key] !== undefined) values[key] = fields.values[key];
      }
    }
    const pins = fields.resetSources ? current.sources : prior?.sources ?? current.sources;
    const sources = fields.operation === "dismiss" || !("sources" in values) ? pins
      : reviewSources(store, workspace, values.sources, pins, indexed, fields.refreshEvidence);
    let resultId: string | null = null;
    const accept = fields.operation === "accept";
    if (accept && (indexed.size ? sources.some(ref => indexed.get(ref.path) !== ref.blob)
      : current.staleEvidence && sources.length > 0)) {
      throw new Error("Cited evidence changed. Inspect the current source and refresh or replace the citations before accepting.");
    }
    if (fields.operation !== "dismiss") {
      if (current.type === "entity" && "payload" in entry) {
        const parsed = entityProposalInput.omit({ sources: true, links: true, parent: true, category: true })
          .extend({ category: entityCreate.shape.category, observed: z.string().trim().max(8_000) }).parse({
            ...values, category: values.category || null,
          });
        if (entry.runId && !sources.length) throw new Error("Enrichment proposals require indexed evidence.");
        const payload = { ...parsed, parentId: values.parentId ? active(store, workspace, values.parentId).id : null,
          sources, links: reviewLinks(store, workspace, values.links) };
        const associate = values.associate ? active(store, workspace, values.associate).id : undefined;
        if (delegatedGrant) assertUnprotected(store, workspace, associate, payload.parentId, ...payload.links.map(link => link.target));
        if (accept) resultId = reviewCapture(store, workspace, reviewer, fields.id, true, { payload, associate }).resultId;
      } else if (current.type === "link") {
        const parsed = linkProposalInput.parse(values);
        const payload = { ...parsed, from: active(store, workspace, parsed.from).id, to: active(store, workspace, parsed.to).id };
        if (delegatedGrant) assertUnprotected(store, workspace, payload.from, payload.to);
        if (payload.from === payload.to) throw new Error("Link two different concepts.");
        if (accept) resultId = reviewCapture(store, workspace, reviewer, fields.id, true, { payload }).resultId;
      } else if ("claim" in entry) {
        const claim = claimInput.parse(values);
        if (sources.length !== 1) throw new Error("An interpretation needs one source reference.");
        if (entity?.archivedAt) throw new Error("The concept is archived.");
        const source = sources[0];
        const evidence = source.blob === current.sources[0]?.blob && source.path === current.sources[0]?.path ? original.excerpt : null;
        values.excerpt = evidence ?? "";
        if (accept) {
          reviewInterpretation(store, workspace, entry.entityId, entry.id, "accepted", { ...claim, source, evidence: evidence || null });
          resultId = entry.entityId;
        }
      } else if ("patch" in entry && entity) {
        const edited = entityEdit.parse({ ...values, parentId: values.parentId ? active(store, workspace, values.parentId).id : null,
          category: values.category || null, version: entity.version });
        const observed = z.string().trim().max(8_000).parse(values.observed);
        const links = reviewLinks(store, workspace, values.links);
        assertParent(store, workspace, entity.id, edited.parentId);
        if (delegatedGrant) {
          if (edited.parentId !== entity.parentId) assertUnprotected(store, workspace, edited.parentId, entity.parentId);
          assertUnprotected(store, workspace, ...links.map(link => link.target));
        }
        if (entity.archivedAt || links.some(link => link.target === entity.id)) throw new Error("Choose an active, different concept.");
        if (accept) {
          if (entity.version !== entry.baseVersion) throw new Error("The concept changed since submission. Compare it with the latest revision before accepting a replacement proposal.");
          const { version, ...patch } = edited;
          // Evidence-only acceptance keeps established human approval; a change of meaning needs it again.
          const semantic = patch.name !== entity.name || patch.description !== entity.description || patch.expected !== entity.expected;
          store.writeEntity(workspace, { ...entity, ...patch, observed, sources, version: version + 1, verification: semantic ? "unverified" : entity.verification, updatedAt: new Date().toISOString() },
            `Accepted proposal (reviewed by ${reviewer}): ${values.rationale || entry.summary}`.slice(0, 600));
          for (const link of links) setLink(store, workspace, entity.id, link.target, link.label, false);
          store.run("UPDATE proposals SET status='accepted', deferred_until=NULL WHERE workspace_id=? AND id=?", workspace, entry.id);
          resultId = entity.id;
        }
      }
    } else if ("payload" in entry) {
      reviewCapture(store, workspace, reviewer, fields.id, false, { payload: entry.payload });
    } else if ("claim" in entry) {
      reviewInterpretation(store, workspace, entry.entityId, entry.id, "dismissed", { ...entry });
    } else review(store, workspace, fields.id, "dismissed", entry.editVersion, true);
    const outcome = fields.operation === "save" ? null : accept ? "accepted" : "dismissed";
    store.run(`INSERT INTO proposal_reviews (workspace_id,kind,proposal_id,version,original,reviewed,original_sources,sources,reviewer,updated_at,outcome,result_id,delegated_grant)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(workspace_id,kind,proposal_id) DO UPDATE SET
      version=excluded.version,reviewed=excluded.reviewed,sources=excluded.sources,reviewer=excluded.reviewer,updated_at=excluded.updated_at,
      outcome=excluded.outcome,result_id=excluded.result_id,delegated_grant=excluded.delegated_grant`, workspace, fields.kind, fields.id, fields.version + 1, JSON.stringify(original),
      JSON.stringify(values), JSON.stringify(current.sources), JSON.stringify(sources), reviewer, Date.now(), outcome, resultId, delegatedGrant ?? null);
    return reviewRecord(store, workspace, fields.kind, fields.id)!;
  });
}

export function acceptEvidenceUpdates(store: Store, workspace: string, ids: { id: string; editVersion: number }[]) {
  const failed: { id: string; error: string }[] = [];
  let applied = 0;
  for (const { id, editVersion } of ids) {
    try {
      store.transaction(() => {
        const proposal = store.proposal(workspace, id);
        const entity = store.entity(workspace, proposal.entityId);
        if (proposal.status !== "pending" || !evidenceOnly(proposal, entity)) throw new Error("This update needs individual review.");
        if (proposal.patch.sources?.some(ref =>
          store.get("SELECT blob FROM file_index WHERE workspace_id=? AND path=?", workspace, ref.path)?.blob !== ref.blob)) throw new Error("This update cites older evidence.");
        review(store, workspace, id, "accepted", editVersion);
      });
      applied++;
    } catch (error) {
      failed.push({ id, error: error instanceof Error ? error.message : "Review failed." });
    }
  }
  return { applied, failed };
}
