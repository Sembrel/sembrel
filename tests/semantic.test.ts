import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import { embedder, indexSemantic, modelInstalled, resolveBackend, saveSemanticSettings, semanticProgress, semanticSearch, semanticSettings } from "../core/embeddings.ts";
import type { Embedder, SemanticSettings } from "../core/embeddings.ts";
import { addEntity, editEntity } from "../core/service.ts";
import { Store } from "../core/store.ts";
import { fuse, retrieveContext, taskContext } from "../core/task-context.ts";

/** A deterministic stand-in model: each text maps to a unit vector from its words, so similar wording is similar. */
function fakeEmbedder(calls: string[][] = []): Embedder {
  const vector = (text: string) => {
    const out = new Float32Array(384);
    for (const word of text.toLowerCase().match(/[a-z]+/g) ?? []) out[createHash("md5").update(word).digest()[0] % 384] += 1;
    const length = Math.hypot(...out) || 1;
    return out.map(value => value / length);
  };
  return { model: "bge-small-en-v1.5", key: "bge-small-en-v1.5@q8#2", backend: "cpu", threads: 1,
    async embed(texts) { calls.push(texts); return texts.map(vector); } };
}

function repository() {
  const store = new Store(":memory:");
  store.run("INSERT INTO workspaces(id,name,team_id) VALUES ('w','Billing','local')");
  const refunds = addEntity(store, "w", { kind: "feature", name: "Refund approvals", description: "Refunds above a limit need a second approver.", expected: "", parentId: null });
  addEntity(store, "w", { kind: "system", name: "Invoice export", description: "Exports invoices as CSV for accountants.", expected: "", parentId: null });
  addEntity(store, "w", { kind: "requirement", name: "Two people approve large refunds", description: "", expected: "A second approver confirms refunds over 500.", parentId: null });
  return { store, refunds };
}

test("vectors are content-hashed, updated incrementally, cleaned up and cancellable", async () => {
  const { store, refunds } = repository();
  const calls: string[][] = [];
  const model = fakeEmbedder(calls);
  assert.deepEqual(await indexSemantic(store, "w", model), { complete: true, embedded: 3 });
  assert.equal(semanticProgress(store, "w", "bge-small-en-v1.5")?.status, "ready");
  assert.deepEqual(await indexSemantic(store, "w", model), { complete: true, embedded: 0 }, "nothing changed, nothing is embedded");
  editEntity(store, "w", refunds.id, { ...refunds, expected: "Refunds over 500 need approval." });
  assert.equal(semanticProgress(store, "w", "bge-small-en-v1.5")?.status, "pending", "an edit makes the repository stale");
  calls.length = 0;
  assert.deepEqual(await indexSemantic(store, "w", model), { complete: true, embedded: 1 }, "only the edited concept is re-embedded");
  assert.match(calls.flat()[0], /Refunds over 500 need approval/);
  store.run("UPDATE entities SET archived_at='2026-12-03' WHERE workspace_id='w' AND name='Invoice export'");
  await indexSemantic(store, "w", model);
  assert.equal(store.get("SELECT count(*) AS n FROM embeddings")?.n, 2, "archived concepts lose their vectors");
  editEntity(store, "w", refunds.id, { ...store.entity("w", refunds.id), expected: "Changed again." });
  assert.deepEqual(await indexSemantic(store, "w", model, { keepGoing: () => false }), { complete: false, embedded: 0 }, "a stop request ends the pass");
  const [query] = await model.embed(["refund approval limit"], "query");
  assert.equal(store.entity("w", semanticSearch(store, "w", "bge-small-en-v1.5", query)[0].id).name, "Refund approvals");
  store.close();
});

test("fusion blends meaning into the ranking without letting meaning-only matches take over", () => {
  const lexical = ["exact", "word", "l3", "l4", "l5"].map((id, index) => ({ id, score: 30 - index * 5, why: [id] }));
  const semantic = ["m1", "m2", "m3", "word", "m4"].map((id, index) => ({ id, similarity: 0.8 - index * 0.01 }));
  const fused = fuse(lexical, semantic, new Set(["exact", "word", "l3", "l4", "l5", "m1", "m2", "m3", "m4"]));
  assert.equal(fused[0].id, "word", "agreement between both rankings ranks first");
  assert.ok(fused.slice(0, 5).filter(hit => !lexical.some(item => item.id === hit.id)).length <= 2, "at most two meaning-only seeds");
  assert.ok(fused.findIndex(hit => hit.id === "exact") < 5, "the exact path match stays a seed");
  const far = fuse(lexical, [{ id: "m1", similarity: 0.8 }, { id: "m9", similarity: 0.5 }], new Set(["exact", "word", "l3", "l4", "l5", "m1", "m9"]));
  assert.ok(!far.some(hit => hit.id === "m9"), "matches far below the best one are ignored");
});

test("auto acceleration uses a GPU only when it measured meaningfully faster, and retrieval works without any model", async () => {
  const settings = (results: SemanticSettings["calibration"]): SemanticSettings => ({ enabled: true, model: "bge-small-en-v1.5", device: "auto", threads: 0, calibration: results, downloads: {} });
  assert.equal(resolveBackend(settings(null), ["cpu", "dml"]).backend, "cpu");
  assert.equal(resolveBackend(settings({ model: "bge-small-en-v1.5", at: 0, results: { cpu: 15, dml: 63, webgpu: 42 } }), ["cpu", "dml", "webgpu"]).backend, "cpu");
  assert.equal(resolveBackend(settings({ model: "bge-small-en-v1.5", at: 0, results: { cpu: 30, dml: 12 } }), ["cpu", "dml"]).backend, "dml");
  assert.equal(resolveBackend(settings({ model: "bge-small-en-v1.5", at: 0, results: { cpu: 30, dml: 12 } }), ["cpu"]).backend, "cpu", "an unavailable accelerator is never chosen");
  assert.equal(resolveBackend({ ...settings(null), device: "webgpu" }, ["cpu"]).backend, "cpu");

  const { store } = repository();
  saveSemanticSettings(store, { enabled: true });
  const previous = process.env.SEMA_MODEL_DIR;
  process.env.SEMA_MODEL_DIR = "Z:/sema-no-models-here";
  try {
    const context = await retrieveContext(store, "w", "refund approval limit");
    assert.equal(context.retrieval.mode, "structural", "a missing model falls back to lexical and structural ranking");
    assert.ok(context.requirements.some(item => item.name === "Two people approve large refunds"));
  } finally { if (previous === undefined) delete process.env.SEMA_MODEL_DIR; else process.env.SEMA_MODEL_DIR = previous; }
  assert.equal(semanticSettings(store).enabled, true);
  store.close();
});

test("real local inference ranks by meaning (runs only when a model is installed)", { skip: !modelInstalled("bge-small-en-v1.5") && "set SEMBREL_MODEL_DIR to a directory with bge-small-en-v1.5" }, async () => {
  const { store } = repository();
  const model = await embedder("bge-small-en-v1.5", "cpu", 2);
  await indexSemantic(store, "w", model);
  const [query] = await model.embed(["who must sign off before money is returned to a customer"], "query");
  const best = store.entity("w", semanticSearch(store, "w", "bge-small-en-v1.5", query)[0].id).name;
  assert.match(best, /refund/i);
  const context = taskContext(store, "w", "who must sign off before money is returned to a customer", { semantic: { model: "bge-small-en-v1.5", vector: query, backend: "cpu" } });
  assert.equal(context.retrieval.mode, "hybrid");
  assert.ok(context.requirements.some(item => item.name === "Two people approve large refunds"));
  store.close();
});
