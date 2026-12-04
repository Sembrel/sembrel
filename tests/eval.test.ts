import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { Store } from "../core/store.ts";
import { fixtures } from "../eval/fixtures.ts";
import { evaluateTasks, gitRepository, prepare, summarize } from "../eval/harness.ts";

/** Regression gate for retrieval quality on the representative fixtures. Run `npm run eval` for the full report. */
test("task context finds essential files and recorded intent within budget", t => {
  const folder = mkdtempSync(join(tmpdir(), "sema-eval-test-"));
  const store = new Store(":memory:");
  t.after(() => { store.close(); rmSync(folder, { recursive: true, force: true }); });
  const results = fixtures.flatMap(fixture => {
    const root = gitRepository(join(folder, fixture.name.split(" ")[0]), fixture.files);
    const workspace = prepare(store, root, fixture.intent, fixture.name);
    return evaluateTasks(store, workspace.id, fixture.files, fixture.tasks, 1_800);
  });
  const summary = summarize(results);
  assert.ok(summary.fileRecall >= 0.9, `file recall ${summary.fileRecall}`);
  assert.ok(summary.intentRecall >= 0.9, `intent recall ${summary.intentRecall}`);
  assert.ok(results.every(item => item.tokens <= 1_800), "every package respects its budget");
});
