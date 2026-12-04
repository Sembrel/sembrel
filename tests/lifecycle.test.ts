import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import type { TestContext } from "node:test";
import { proposeEntity } from "../core/capture.ts";
import { requirementCoverage } from "../core/coverage.ts";
import { startEnrichment } from "../core/enrichment.ts";
import { archiveEntity, contradiction, duplicates, mergeEntities } from "../core/lifecycle.ts";
import { backup } from "../core/portable.ts";
import { addEntity, seedDemo } from "../core/service.ts";
import { Store } from "../core/store.ts";
import { ingestReport, ingestResults, parseJUnit } from "../core/verification.ts";

function open(t: TestContext) {
  const folder = mkdtempSync(join(tmpdir(), "sema-lifecycle-"));
  const store = new Store(join(folder, "sema.sqlite"));
  t.after(() => { store.close(); rmSync(folder, { recursive: true, force: true }); });
  return store;
}

test("test results move a requirement from associated to passing, failing and stale", t => {
  const store = open(t);
  const sample = seedDemo(store, "local");
  const requirement = store.entities(sample.id).find(item => item.kind === "requirement")!;
  store.run("INSERT INTO file_index VALUES (?,?,?,?)", sample.id, requirement.sources[0].path, requirement.sources[0].blob, "{}");
  assert.deepEqual(parseJUnit(`<testsuite><testcase name="a &amp; b" file="x.test.ts"><failure/></testcase></testsuite>`),
    [{ path: "x.test.ts", name: "a & b", outcome: "failed" }]);
  const report = `<testsuite><testcase name="drafts stay private [req: ${requirement.id}]" file="tests/notes.test.ts"/>
    <testcase name="unrelated" file="tests/other.test.ts"/></testsuite>`;
  const result = ingestReport(store, sample.id, "ci", "CI via test", { format: "junit", report, commit: "abc1234" });
  assert.equal(result.recorded, 1);
  assert.equal(result.unmatchedCount, 1);
  const state = () => requirementCoverage(store, sample.id).requirements.find(item => item.id === requirement.id)!.verification.state;
  assert.equal(state(), "stale", "a result for an unindexed commit does not verify current behavior");
  ingestReport(store, sample.id, "ci", "CI via test", { format: "junit", report });
  assert.equal(state(), "verified");
  ingestResults(store, sample.id, "agent", "Agent via test", { results: [{ name: `drafts stay private [req: ${requirement.id}]`,
    path: "tests/notes.test.ts", outcome: "failed" }] });
  assert.equal(state(), "failing");
  store.run("UPDATE file_index SET blob='0000000000000000000000000000000000000000' WHERE workspace_id=?", sample.id);
  assert.equal(state(), "stale", "results recorded against changed code are stale");
});

test("duplicates are found, merged into one entity, and stay merged", t => {
  const store = open(t);
  const sample = seedDemo(store, "local");
  const base = { description: "", parentId: null, kind: "requirement" as const };
  const keep = addEntity(store, sample.id, { ...base, name: "Notes export to PDF", expected: "Members can export a note as PDF." });
  const other = addEntity(store, sample.id, { ...base, name: "Note exports to PDF", expected: "" });
  assert.ok(duplicates(store.entities(sample.id)).some(pair => [pair.keep.id, pair.other.id].includes(other.id)));
  mergeEntities(store, sample.id, keep.id, other.id, "tester");
  assert.equal(store.entities(sample.id).some(item => item.id === other.id), false);
  assert.throws(() => archiveEntity(store, sample.id, other.id, "tester", true), /stay merged/);
  assert.ok(contradiction("Admins can delete notes.", "Admins cannot delete notes."));
});

test("enrichment groups agent proposals and flags likely duplicates", t => {
  const store = open(t);
  const sample = seedDemo(store, "local");
  const existing = store.entities(sample.id).find(item => item.kind === "requirement")!;
  const run = startEnrichment(store, sample.id, "Agent via test");
  assert.ok(run.steps.length > 3);
  const proposal = proposeEntity(store, sample.id, "Agent via test", { kind: "requirement", name: `${existing.name} always`,
    expected: existing.expected, rationale: "Restates the handler check.", category: "business-rule" });
  assert.equal(proposal.runId, run.run);
  assert.equal(proposal.duplicateOf?.id, existing.id);
});

test("a SQLite backup restores migrated evidence and passes integrity checks", t => {
  const store = open(t);
  const sample = seedDemo(store);
  const folder = mkdtempSync(join(tmpdir(), "sema-restore-"));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  const target = join(folder, "sema's verification backup.sqlite");
  backup(store, target);
  const restored = new Store(target);
  try {
    assert.equal(restored.get("PRAGMA integrity_check")?.integrity_check, "ok");
    assert.deepEqual(restored.all("PRAGMA foreign_key_check"), []);
    assert.deepEqual(restored.entities(sample.id), store.entities(sample.id));
  } finally { restored.close(); }
});
