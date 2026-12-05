import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { DatabaseSync } from "node:sqlite";
import { migrations } from "../core/migrations.ts";
import { captureProposal, proposeEntity, proposeLink, reviewCapture } from "../core/capture.ts";
import { acceptEvidenceUpdates, curateProposal, curationItems, readProposalEvidence } from "../core/curation.ts";
import { pendingReviewCounts, reviewRecord } from "../core/review-records.ts";
import { proposeInterpretation, semanticClaims } from "../core/semantic.ts";
import { addEntity, openLiveProject, overview, propose, syncRepo } from "../core/service.ts";
import { Store } from "../core/store.ts";

test("review drafts preserve provenance and apply human values across capture, update and interpretation", t => {
  const root = mkdtempSync(join(tmpdir(), "sembrel-review-"));
  const project = join(root, "project");
  mkdirSync(project);
  const path = join(project, "entry.ts");
  writeFileSync(path, "export const entry = true;\n");
  const database = join(root, "review.sqlite");
  let store = new Store(database);
  t.after(() => { store.close(); rmSync(root, { recursive: true, force: true }); });
  const workspace = openLiveProject(store, { paths: [project] }).id;
  const agent = "Agent via test";
  const entity = (name: string) => addEntity(store, workspace, { kind: "system", name, expected: "", description: "", parentId: null });
  const existing = entity("POST /api/workspace");
  const other = entity("Other system");
  const original = proposeEntity(store, workspace, agent, { kind: "feature", name: "Review capture", description: "Submitted description",
    expected: "Submitted behavior", rationale: "This is a source-backed discovery.", sources: [{ path: "entry.ts" }] });
  const values = { kind: "decision", name: "Reviewed architectural decision", description: "Edited description",
    expected: "Reviewed decision", rationale: "Preserve the source-backed rationale.", category: "boundary", parentId: existing.id,
    links: "depends on | " + other.id, observed: "The module exports an entry flag." };
  const input = { kind: "capture" as const, id: original.id, version: 0 };
  assert.throws(() => curateProposal(store, workspace, "Reviewer A", { ...input, operation: "save", values: { name: "" } }));
  assert.equal(readProposalEvidence(store, workspace, "capture", original.id, 0, false).lines[0], "export const entry = true;");
  const draft = curateProposal(store, workspace, "Reviewer A", { ...input, operation: "save", values });
  store.close();
  store = new Store(database);
  assert.equal(reviewRecord(store, workspace, "capture", original.id)?.reviewed.name, values.name);
  assert.throws(() => curateProposal(store, workspace, "Reviewer B", { ...input, operation: "save", values }), /Another reviewer/);
  assert.throws(() => reviewCapture(store, workspace, "Reviewer B", original.id, true), /saved draft/);
  const result = curateProposal(store, workspace, "Reviewer B", { ...input, version: draft.version, operation: "accept" });
  const edited = store.entity(workspace, result.resultId!);
  assert.equal(edited.name, values.name);
  assert.equal(edited.kind, "decision");
  assert.equal(edited.description, values.description);
  assert.equal(edited.expected, values.expected);
  assert.equal(edited.category, "boundary");
  assert.equal(edited.verification, "unverified");
  assert.equal(result.reviewer, "Reviewer B");
  assert.equal(result.original.description, "Submitted description");
  assert.deepEqual(captureProposal(store, workspace, original.id).payload, original.payload);
  for (const kind of ["feature", "system"] as const) {
    const submitted = proposeEntity(store, workspace, agent, { kind, name: `Original ${kind}`, rationale: "Cited implementation behavior.",
      sources: [{ path: "entry.ts" }] });
    const fields = { kind: "capture" as const, id: submitted.id };
    const draft = curateProposal(store, workspace, "Reviewer A", { ...fields, version: 0, operation: "save", values: { name: `Draft ${kind}` } });
    const reset = curateProposal(store, workspace, "Reviewer A", { ...fields, version: draft.version, operation: "save",
      values: draft.original, resetSources: true });
    const accepted = curateProposal(store, workspace, "Reviewer A", { ...fields, version: reset.version, operation: "accept" });
    assert.equal(store.entity(workspace, accepted.resultId!).name, `Original ${kind}`);
    assert.equal(store.entity(workspace, accepted.resultId!).kind, kind);
  }

  const link = proposeLink(store, workspace, agent, { from: existing.id, to: other.id, label: "depends on", rationale: "The two systems interact." });
  curateProposal(store, workspace, "Reviewer A", { kind: "capture", id: link.id, version: 0, operation: "accept",
    values: { label: "calls", rationale: "The source calls the target." } });
  assert.ok(store.relationships(workspace).some(edge => edge.from === existing.id && edge.to === other.id && edge.label === "calls"));

  const update = propose(store, workspace, existing.id, "Source-backed update", { description: "Agent description" }, agent);
  curateProposal(store, workspace, "Reviewer A", { kind: "update", id: update.id, version: 0, editVersion: 0, operation: "accept",
    values: { name: "POST /api/workspace", description: "Human description", expected: "Reviewed rule", sources: "entry.ts:1" } });
  assert.equal(store.entity(workspace, existing.id).description, "Human description");
  assert.equal(store.proposal(workspace, update.id).patch.description, "Agent description");

  const claim = proposeInterpretation(store, workspace, existing.id, { category: "boundary", claim: "Agent interpretation of the entry flag.",
    confidence: "medium", path: "entry.ts" }, agent);
  const claimInput = { kind: "interpretation" as const, id: claim.id, version: 0 };
  const claimDraft = curateProposal(store, workspace, "Reviewer A", { ...claimInput, operation: "save",
    values: { claim: "Reviewed interpretation of the entry flag.", confidence: "low", category: "dependency" } });
  assert.equal(semanticClaims(store, workspace, existing.id)[0].claim, claim.claim);
  const claimReview = curateProposal(store, workspace, "Reviewer A", { ...claimInput, version: claimDraft.version, operation: "accept" });
  assert.equal(semanticClaims(store, workspace, existing.id)[0].claim, claimDraft.reviewed.claim);
  assert.equal(claimReview.original.claim, claim.claim);

  const duplicate = proposeEntity(store, workspace, agent, { kind: "requirement", name: "Permission checks in POST /api/workspace",
    expected: "An agent proposed a new rule.", rationale: "The route exposes this operation.", sources: [{ path: "entry.ts" }] });
  assert.equal(duplicate.duplicateOf?.id, existing.id);
  const beforeCount = store.entities(workspace).length;
  const associated = curateProposal(store, workspace, "Reviewer A", { kind: "capture", id: duplicate.id, version: 0, operation: "accept",
    values: { associate: existing.id, links: "related to | " + other.id } });
  assert.equal(associated.resultId, existing.id);
  assert.equal(store.entities(workspace).length, beforeCount);
  assert.equal(store.entity(workspace, existing.id).expected, "Reviewed rule");

  const stale = proposeEntity(store, workspace, agent, { kind: "requirement", name: "Stale citation",
    rationale: "The entry module supports this claim.", sources: [{ path: "entry.ts" }] });
  const editable = curationItems(store, workspace, [stale], [], [], store.entities(workspace))[0];
  writeFileSync(path, "export const entry = false;\n");
  syncRepo(store, workspace);
  const review = { kind: "capture" as const, id: stale.id, version: 0, operation: "accept" as const };
  assert.throws(() => curateProposal(store, workspace, "Reviewer A", review), /Cited evidence changed/);
  const refreshed = curateProposal(store, workspace, "Reviewer A", { ...review, refreshEvidence: true });
  assert.equal(refreshed.originalSources[0].blob, editable.sources[0].blob);
  assert.notEqual(refreshed.sources[0].blob, editable.sources[0].blob);
});

test("counts include every pending source and bulk acceptance rejects observation changes", t => {
  const root = mkdtempSync(join(tmpdir(), "sembrel-evidence-review-"));
  writeFileSync(join(root, "entry.ts"), "export const entry = true;\n");
  const scratch = mkdtempSync(join(tmpdir(), "sembrel-evidence-db-"));
  const store = new Store(join(scratch, "test.sqlite"));
  t.after(() => { store.close(); rmSync(root, { recursive: true, force: true }); rmSync(scratch, { recursive: true, force: true }); });
  const ws = openLiveProject(store, { paths: [root] }).id;
  const entity = store.entities(ws).find(item => item.sources.some(ref => ref.path === "entry.ts"))!;
  const evidence = store.queue(ws, entity, "repository", "Reference refresh", { observed: entity.observed, sources: entity.sources });
  const behavior = store.queue(ws, entity, "repository", "Changed behavior", { observed: "Changed implementation", sources: entity.sources });
  proposeEntity(store, ws, "Agent", { kind: "requirement", name: "Agent proposal", rationale: "Check the source file." });
  proposeInterpretation(store, ws, entity.id, { category: "capability", claim: "A pending agent interpretation.", confidence: "medium", path: "entry.ts" });
  const counts = pendingReviewCounts(store, ws);
  assert.equal(counts.repository, 2);
  assert.equal(counts.agent, 2);
  assert.equal(overview(store, ws).pending, counts.total);
  const result = acceptEvidenceUpdates(store, ws, [evidence, behavior]);
  assert.equal(result.applied, 1);
  assert.equal(result.failed[0].id, behavior.id);
  assert.equal(store.proposal(ws, behavior.id).status, "pending");
  assert.equal(store.entity(ws, entity.id).observed, entity.observed);
});

test("curation migration preserves pre-existing proposals and sessions", t => {
  const root = mkdtempSync(join(tmpdir(), "sembrel-review-migration-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const path = join(root, "previous.sqlite");
  const legacy = new DatabaseSync(path);
  for (const migration of migrations.slice(0, -1)) legacy.exec(migration);
  legacy.exec(`PRAGMA user_version=${migrations.length - 1};
    INSERT INTO workspaces (id,name,demo,team_id) VALUES ('ws','Existing repository',0,'local');
    INSERT INTO capture_proposals (workspace_id,id,type,payload,summary,actor,status,created_at)
      VALUES ('ws','c1','entity','{"kind":"feature","name":"Existing capture","description":"","expected":"","rationale":"An original proposal","sources":[],"parentId":null,"links":[]}',
      'Original capture','Agent via previous connection','pending',1);
    INSERT INTO agent_sessions (workspace_id,id,actor_id,updated_by,title,objective,status,created_at,updated_at)
      VALUES ('ws','s1','agent','agent','Existing session','Keep context','active','2026-12-04','2026-12-04');`);
  legacy.close();
  const store = new Store(path);
  try {
    assert.equal(captureProposal(store, "ws", "c1").status, "pending");
    assert.equal(store.get("SELECT title FROM agent_sessions WHERE workspace_id='ws' AND id='s1'")?.title, "Existing session");
    const saved = curateProposal(store, "ws", "Human reviewer", { kind: "capture", id: "c1", version: 0, operation: "save", values: { name: "Edited title" } });
    assert.equal(saved.original.name, "Existing capture");
    assert.equal(captureProposal(store, "ws", "c1").actor, "Agent via previous connection");
    assert.deepEqual(store.all("PRAGMA foreign_key_check"), []);
  } finally { store.close(); }
});
