import assert from "node:assert/strict";
import test from "node:test";
import { investigationRequest, knowledgeCoverage } from "../core/coverage.ts";
import { workspaceInvestigationRequest, workspaceKnowledgeCoverage } from "../core/coverage.ts";
import type { Entity } from "../core/model.ts";
import type { KnowledgeCoverageInput } from "../core/coverage.ts";
import { Store } from "../core/store.ts";

const entity = (id: string, kind: Entity["kind"], fields: Partial<Entity> = {}): Entity => ({
  id, kind, name: id, observed: "", description: "", expected: "", sources: [], verification: "unverified",
  parentId: null, updatedAt: "2026-01-01T00:00:00.000Z", version: 1, ...fields,
});

const source = (path: string, blob: string) => ({ path, line: 1, blob, commit: null });

test("knowledge coverage reports independent dimensions without an aggregate intelligence score", () => {
  const feature = entity("feature", "feature");
  const requirement = entity("requirement", "requirement", { parentId: feature.id, expected: "It works", verification: "verified" });
  const system = entity("system", "system", { description: "Owns the API", sources: [source("src/api.ts", "a")] });
  const decision = entity("decision", "decision");
  const input: KnowledgeCoverageInput = {
    entities: [feature, requirement, system, decision], relationships: [],
    indexed: new Map([["src/api.ts", "a"], ["src/unexplained.ts", "b"]]),
  };

  const result = knowledgeCoverage(input);
  assert.deepEqual(result.dimensions.structural, {
    indexedFiles: 2, filesWithEntityEvidence: 1, filesWithoutEntityEvidence: 1, evidenceRate: 50,
    note: "This measures indexed files referenced by knowledge entities, not filesystem indexing completeness.",
  });
  assert.deepEqual(result.dimensions.semantic.systems, { described: 1, total: 1 });
  assert.deepEqual(result.dimensions.semantic.requirements, { withImplementation: 0, withTests: 0, total: 1 });
  assert.equal(result.dimensions.review.approvedRequirements, 1);
  assert.equal(result.dimensions.review.proposalsRequireHumanReview, true);
  assert.equal("overallScore" in result, false);
  assert.equal(result.gaps.some(gap => gap.dimension === "structural" && gap.targets[0]?.path === "src/unexplained.ts"), true);
  assert.equal(result.gaps.some(gap => gap.dimension === "semantic" && gap.issue === "Decisions lack context."), true);
});

test("source freshness and pending proposals remain distinct from approval and verification", () => {
  const requirement = entity("req", "requirement", { expected: "Must work", sources: [source("src/old.ts", "old")] });
  const proposal = {
    id: "proposal", entityId: requirement.id, origin: "agent" as const, status: "pending" as const, summary: "Update evidence",
    patch: {}, baseVersion: requirement.version, createdAt: "2026-01-01T00:00:00.000Z", deferredUntil: null, editVersion: 1,
  };
  const accepted = { ...proposal, id: "accepted", status: "accepted" as const };
  const result = knowledgeCoverage({ entities: [requirement], relationships: [], indexed: new Map([["src/old.ts", "new"]]), proposals: [proposal, accepted] });

  assert.deepEqual(result.dimensions.freshness, { current: 0, stale: 1, unknown: 0, totalWithSources: 1 });
  assert.equal(result.dimensions.review.pendingProposals, 1);
  assert.equal(result.dimensions.review.approvedRequirements, 0);
  assert.equal(result.dimensions.verification.unexecuted, 1);
  assert.equal(result.gaps.some(gap => gap.dimension === "freshness"), true);
  assert.equal(result.gaps.some(gap => gap.dimension === "review" && gap.issue.includes("awaiting human review")), true);
});

test("investigation requests are focused, bounded, source-backed, and non-promoting", () => {
  const feature = entity("feature", "feature", { sources: [source("src/feature.ts", "feature-blob")] });
  const requirement = entity("req", "requirement", { parentId: feature.id, expected: "Exports the feature" });
  const implementation = entity("impl", "system", { sources: [source("src/impl.ts", "impl-blob")] });
  const testEntity = entity("test", "system", { sources: [source("tests/feature.test.ts", "test-blob")] });
  const unrelated = entity("other", "system", { sources: [source("src/other.ts", "other-blob")] });
  const input: KnowledgeCoverageInput = {
    entities: [feature, requirement, implementation, testEntity, unrelated],
    relationships: [
      { from: requirement.id, to: implementation.id, label: "implements", origin: "manual" },
      { from: testEntity.id, to: implementation.id, label: "imports", origin: "observed" },
    ],
    indexed: new Map([["src/feature.ts", "feature-blob"], ["src/impl.ts", "impl-blob"],
      ["tests/feature.test.ts", "test-blob"], ["src/other.ts", "other-blob"]]),
  };

  const request = investigationRequest(input, feature.id, { maxEntities: 4, maxSources: 2 });
  assert.ok(request);
  assert.equal(request.focus.id, feature.id);
  assert.equal(request.scope.entities.some(item => item.id === unrelated.id), false);
  assert.equal(request.sources.length, 2);
  assert.equal(request.sources.every(item => item.freshness === "current"), true);
  assert.equal(request.scope.truncated, false);
  assert.equal(request.sourcesTruncated, true);
  assert.equal(investigationRequest(input, feature.id, { maxEntities: 3 })?.scope.truncated, true);
  assert.match(request.submission, /proposals for human review/);
  assert.match(request.submission, /do not approve proposals/);
  assert.equal(investigationRequest(input, "missing"), null);
});

test("workspace coverage uses exact SQL aggregates and bounded detail without loading workspace data", () => {
  const store = new Store(":memory:");
  try {
    store.run("INSERT INTO workspaces(id,name,team_id) VALUES ('w','Example','local')");
    store.run(`INSERT INTO entities(workspace_id,id,kind,name,description,expected,observed,sources,verification,parent_id,
      version,updated_at) VALUES ('w','feature','feature','Feature','','','','[]','unverified',NULL,1,'now')`);
    store.run(`INSERT INTO entities(workspace_id,id,kind,name,description,expected,observed,sources,verification,parent_id,
      version,updated_at) VALUES ('w','requirement','requirement','Requirement','','Expected','','[]','verified','feature',1,'now')`);
    store.run("INSERT INTO file_index VALUES ('w','src/index.ts','blob','{}')");
    store.run(`WITH RECURSIVE seq(n) AS (SELECT 1 UNION ALL SELECT n+1 FROM seq WHERE n<1001)
      INSERT INTO semantic_claims(workspace_id,id,entity_id,origin,category,claim,confidence,source,state,created_at)
      SELECT 'w','claim-'||n,'requirement','agent','discrepancy','claim','low','agent','pending','now' FROM seq`);
    store.run(`WITH RECURSIVE seq(n) AS (SELECT 1 UNION ALL SELECT n+1 FROM seq WHERE n<5001)
      INSERT INTO verification_records(workspace_id,id,requirement_id,level,outcome,source,actor,fingerprint,recorded_at)
      SELECT 'w','record-'||n,'requirement','unit','passed','agent','agent','{}',n FROM seq`);
    for (let i = 0; i < 3_001; i++) {
      store.run(`INSERT INTO entities(workspace_id,id,kind,name,description,expected,observed,sources,verification,parent_id,
        version,updated_at) VALUES ('w',?,'system',?,'','','','[]','unverified',NULL,1,'now')`, `system-${i}`, `System ${i}`);
    }

    const result = workspaceKnowledgeCoverage(store, "w");
    assert.ok(result);
    assert.equal(result.scope.entities, 3_000);
    assert.equal(result.scope.totals.entities, 3_003);
    assert.equal(result.scope.truncated, true);
    assert.equal(result.scope.totals.claims, 1_001);
    assert.equal(result.scope.totals.records, 5_001);
    assert.deepEqual(result.scope.samples.claims, { loaded: 1_000, workspaceTotal: 1_001, limit: 1_000, truncated: true });
    assert.deepEqual(result.scope.samples.verification, { loaded: 5_000, workspaceTotal: 5_001, limit: 5_000, truncated: true });
    assert.equal(result.dimensions.structural.indexedFiles, 1);
    assert.equal(result.dimensions.structural.filesWithoutEntityEvidence, 1);
    assert.equal(result.gaps.find(gap => gap.dimension === "structural")?.count, 1);
    assert.deepEqual(result.gaps.find(gap => gap.dimension === "structural")?.targets, [
      { id: null, name: "src/index.ts", path: "src/index.ts" },
    ]);
    assert.equal(result.dimensions.semantic.systems.total, 3_001);
    assert.equal(result.dimensions.semantic.requirements.total, 1);
    assert.equal(result.dimensions.semantic.requirements.approved, 1);
    assert.equal(workspaceKnowledgeCoverage(store, "missing"), null);
  } finally {
    store.close();
  }
});

test("workspace investigation loads only the selected entity area and its bounded source context", () => {
  const store = new Store(":memory:");
  try {
    store.run("INSERT INTO workspaces(id,name,team_id) VALUES ('w','Example','local')");
    const feature = entity("feature", "feature", { sources: [source("src/feature.ts", "feature-blob")] });
    const requirement = entity("requirement", "requirement", { parentId: feature.id, expected: "Expected behavior" });
    const implementation = entity("implementation", "system", { sources: [source("src/implementation.ts", "impl-blob")] });
    for (const item of [feature, requirement, implementation]) store.run(`INSERT INTO entities(workspace_id,id,kind,name,description,
      expected,observed,sources,verification,parent_id,version,updated_at) VALUES ('w',?,?,?,?,?,?,?,?,?,?,?)`, item.id, item.kind,
    item.name, item.description, item.expected, item.observed, JSON.stringify(item.sources), item.verification, item.parentId, item.version, item.updatedAt);
    store.run("INSERT INTO relationships VALUES ('w','requirement','implementation','implements','manual')");
    store.run("INSERT INTO file_index VALUES ('w','src/feature.ts','feature-blob','{}')");
    store.run("INSERT INTO file_index VALUES ('w','src/implementation.ts','impl-blob','{}')");

    const request = workspaceInvestigationRequest(store, "w", feature.id);
    assert.ok(request);
    assert.equal(request.focus.id, feature.id);
    assert.equal(request.scope.entities.some(item => item.id === implementation.id), true);
    assert.equal(request.sources.every(item => item.freshness === "current"), true);
    assert.equal(workspaceInvestigationRequest(store, "w", "missing"), null);
  } finally {
    store.close();
  }
});
