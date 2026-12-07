import assert from "node:assert/strict";
import { test } from "node:test";
import { interpretConcepts } from "../core/conceptual-reasoning.ts";
import { baselineSemanticPack, bundledSemanticPack, parseSemanticPack } from "../core/semantic-contracts.ts";
import { semanticFacts } from "../core/semantic-facts.ts";
import { acquireSemanticContracts } from "../eval/acquire-semantic-contracts.ts";
import { coldWorkspace } from "../eval/cold-start.ts";

const source = { path: "source.ts", line: 2, blob: "a".repeat(64) };
const memo = `const store = new WeakMap();
export function read(key: object) {
  const alias = store;
  const previous = alias.get(key);
  if (previous !== undefined) return previous;
  store.set(key, 0);
  return 0;
}`;

test("the same interpreter discharges a storage proof after changing only knowledge", () => {
  const before = semanticFacts(source, "read", memo, baselineSemanticPack);
  const after = semanticFacts(source, "read", memo, bundledSemanticPack);
  assert(before.gaps.length);
  assert.deepEqual(interpretConcepts(before).concepts[0].findings, []);
  const [reuse, , alias] = interpretConcepts(after).concepts;
  assert.equal(reuse.findings[0].verdict, "supported");
  assert.equal(alias.findings[0].verdict, "supported");
  assert.deepEqual(after.gaps, []);
  assert.deepEqual(after.applications.map(item => item.source.contract?.clause), [
    "sec-weakmap.prototype.get", "sec-weakmap.prototype.set",
  ]);
  assert(reuse.findings[0].witness.some(item => item.blob === source.blob && item.contract?.revision === bundledSemanticPack.source.revision));
  assert.deepEqual(interpretConcepts(semanticFacts(source, "read", memo, baselineSemanticPack)).concepts[0].findings, []);
});

test("applicability preserves different invalid-key outcomes and uncertain keys", () => {
  const invalidRead = semanticFacts(source, "read", 'const store = new WeakMap(); export function read() { return store.get("x"); }');
  const invalidWrite = semanticFacts(source, "read", 'const store = new WeakMap(); export function read() { store.set("x", 0); return 0; }');
  assert.equal(invalidRead.applications[0].outcome, "undefined");
  assert.equal(invalidWrite.applications[0].outcome, "TypeError");
  assert.equal(invalidWrite.exceptions[0].contract?.clause, "sec-weakmap.prototype.set");
  assert(!invalidWrite.facts.some(item => item.relation === "returns" || item.relation === "storesAfter"));
  assert.match(semanticFacts(source, "read", memo.replace("key: object", "key: unknown")).gaps[0].reason, /proven weakly held/);
  assert(semanticFacts(source, "read", "class WeakMap {}\n" + memo).gaps.length);
  assert(semanticFacts(source, "read", memo.replace("alias.get(key)", "alias.has(key)")).gaps.length);
});

test("conflicting, stale, oversized and executable-looking inputs do not become contracts", () => {
  const pack = bundledSemanticPack, [first] = pack.collections;
  assert.throws(() => parseSemanticPack(JSON.stringify({ ...pack, runtime: "ecma262-2024" })));
  assert.throws(() => parseSemanticPack(JSON.stringify({ ...pack, collections: [first, first] })), /Conflicting/);
  assert.throws(() => parseSemanticPack(JSON.stringify({ ...pack, collections: [{ ...first,
    operations: [{ ...first.operations[0], invalid: "TypeError" }] }] })));
  assert.throws(() => parseSemanticPack(JSON.stringify({ ...pack, execute: "return 1" })));
  assert.throws(() => parseSemanticPack(" ".repeat(32_769)), /size budget/);
  assert.throws(() => acquireSemanticContracts("<emu-alg>invented</emu-alg>", ["WeakMap"]), /pinned/);
});

test("the published workspace query applies and withdraws reviewed knowledge profiles offline", () => {
  const workspace = coldWorkspace({ "source.ts": memo });
  try {
    const read = (knowledge: "baseline" | "ecma262-2025") =>
      workspace.ask({ operation: "concepts", from: "source.ts#read", knowledge, includeFacts: true });
    const before = read("baseline"), after = read("ecma262-2025");
    assert.equal(before.sourceRevision, after.sourceRevision);
    assert.equal(before.generation, after.generation);
    assert.equal((before.applications as unknown[]).length, 0);
    assert.equal((after.applications as unknown[]).length, 2);
    assert.deepEqual(read("baseline"), before);
  } finally { workspace.dispose(); }
});

test("shared collection dispatch needs an acquired operation and non-escaping receiver uses", () => {
  const text = `type Callback = () => void;
const records = new WeakMap();
export function register(callback: Callback) { records.set(callback, 0); }
export function read(callback: Callback) { return records.get(callback); }`;
  const isolated = semanticFacts(source, "read", text, bundledSemanticPack, "isolated");
  assert.equal(isolated.applications.length, 0);
  assert.equal(semanticFacts(source, "read", text, baselineSemanticPack).applications.length, 0);
  const combined = semanticFacts(source, "read", text);
  assert.equal(combined.applications[0].outcome, "normal");
  assert.deepEqual(combined.facts.find(fact => fact.relation === "lookup")?.evidence.map(item => item.line), [2, 3, 4]);

  for (const changed of [
    text.replace("records.set(callback, 0);", "return records.set(callback, 0);"),
    text.replace("records.set(callback, 0);", "records.set(callback, records);"),
    text.replace("records.set(callback, 0);", "records.get = replacement;"),
    text.replace("records.set(callback, 0);", 'eval("consume(records)"); records.set(callback, 0);'),
    text.replace("return records.get(callback);", "return records.set(callback, 1);"),
  ]) {
    const report = semanticFacts(source, "read", changed);
    assert.equal(report.applications.length, 0);
    assert(report.gaps[0].related);
  }
});
