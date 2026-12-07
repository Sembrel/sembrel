import assert from "node:assert/strict";
import { test } from "node:test";
import { counter, memoizer } from "../eval/callable-fixture.ts";
import { interpretConcepts } from "../core/conceptual-reasoning.ts";
import { bundledSemanticPack, type SemanticPack } from "../core/semantic-contracts.ts";
import { semanticFacts } from "../core/semantic-facts.ts";
import type { ScenarioValue } from "../core/callable-perception.ts";

// Explicitly synthetic presence contract for unit tests. The evaluation derives it from pinned specification bytes.
const pack: SemanticPack = { ...bundledSemanticPack, collections: bundledSemanticPack.collections.map(collection => ({
  ...collection, operations: [...collection.operations, { method: "has", effect: "has-key", clause: "sec-test-presence",
    algorithm: "0".repeat(64), key: collection.constructor === "WeakMap" ? "weakly-held" : "any",
    invalid: collection.constructor === "WeakMap" ? "false" : "impossible" }],
})) };
const callback = { kind: "callback", effect: "no-modeled-effects" } as const;
const analyze = (text = memoizer, args: readonly ScenarioValue[] = [callback], context = "first", history: "prior-calls" | "fresh" = "prior-calls") =>
  semanticFacts({ path: "fixture.js", line: 1, blob: "test-fixture" }, "createMemoizer", text, pack, "receiver-uses",
    { context, arguments: args, invoke: { arguments: [{ kind: "object" }], history } });
const reuse = (result: ReturnType<typeof analyze>) => interpretConcepts(result).concepts[0].findings;

test("selected factory and returned activation preserve the exact cache slot and hit/miss value relationships", () => {
  const result = analyze();
  assert.deepEqual(result.gaps, []);
  assert.deepEqual(result.exits?.map(item => item.kind), ["return", "return", "throw"]);
  assert.deepEqual(result.applications.map(item => item.source.line), [3, 3, 5]);
  assert.equal(reuse(result)[0].verdict, "contradicted");
  const matched = result.facts.find(fact => fact.relation === "lookup" && fact.values[0] === 0);
  assert.equal(matched?.evidence.filter(site => site.contract && site.line === 3).length, 2);
  const returning = new Set(result.exits?.filter(exit => exit.kind === "return").map(exit => exit.path));
  assert.equal(reuse({ ...result, facts: result.facts.filter(fact => returning.has(Number(fact.values[0]))) })[0].verdict, "supported");
  const cache = result.callable?.find(item => item.stage === "receiver")?.identity;
  assert.ok(cache);
  assert.notEqual(cache, analyze(memoizer, [callback], "second").callable?.find(item => item.stage === "receiver")?.identity);
  assert.equal(analyze(memoizer, [callback], "fresh", "fresh").facts.some(fact => fact.relation === "hit"), false);
});

test("parameter initialization distinguishes omission, undefined, null, absent properties and supplied values", () => {
  const explicit = analyze(memoizer, [callback, undefined]);
  const absent = analyze(memoizer, [callback, { kind: "object" }]);
  const undefinedField = analyze(memoizer, [callback, { kind: "object", fields: { cache: undefined } }]);
  assert.deepEqual(explicit.callable?.filter(event => event.stage === "default").length, 2);
  assert.equal(absent.callable?.find(event => event.stage === "property")?.detail, "cache:absent");
  assert.equal(undefinedField.callable?.find(event => event.stage === "property")?.detail, "cache:undefined");
  assert.deepEqual(analyze(memoizer, [callback, null]).exits?.map(item => item.kind), ["throw"]);
  for (const cache of [null, false, 0, "", { kind: "object" }] as const) {
    const supplied = analyze(memoizer, [callback, { kind: "object", fields: { cache } }]);
    assert.equal(supplied.callable?.some(event => event.stage === "default"), false);
    assert.equal(supplied.applications.length, 0);
  }
});

test("escapes, reassignment, overridden methods, unknown calls and explicit throws leave distinct proof outcomes", () => {
  for (const insert of ["escape(cache);", "cache.get = evil;", "const alias = cache; return alias;"]) {
    const result = analyze(memoizer.replace("if (cache.has", `${insert}\n    if (cache.has`));
    assert.equal(result.applications.length, 0);
    assert.equal(result.gaps.length, 1);
  }
  const rebound = analyze(memoizer.replace("return function", "let selected = cache; return function")
    .replaceAll("cache.", "selected.").replace("const value", "selected = new Map(); const value"));
  assert.equal(rebound.applications.length, 0);
  const opaque = analyze(memoizer, [{ kind: "callback" }]);
  assert.equal(reuse(opaque)[0].verdict, "unknown");
  assert.ok(opaque.gaps[0].reason.includes("reenter"));
  const throwing = analyze(memoizer, [{ kind: "callback", effect: "throws" }]);
  assert.equal(throwing.facts.some(fact => fact.relation === "storesAfter"), false);
  const explicit = analyze(memoizer.replace("const value = compute(key);", "throw 'failed';"));
  assert.equal(explicit.facts.some(fact => fact.relation === "storesAfter"), false);
  const bypass = analyze(memoizer.replace("cache.set(key, value);", "if (false) cache.set(key, value);"));
  assert.equal(reuse(bypass)[0].verdict, "contradicted");
  const shadow = analyze("const Map = userMap;\n" + memoizer);
  assert.equal(shadow.applications.length, 0);
});

test("short-circuit evaluation preserves order and propagates exceptions from the selected operand only", () => {
  const result = analyze(`const createMemoizer = (boom, first = false) => () => {
    const skipped = first && boom();
    const zero = 0 ?? boom();
    const usable = true || boom();
    return (skipped || usable) ? zero : boom();
  };`, [{ kind: "callback", effect: "throws" }]);
  assert.deepEqual(result.exits?.map(item => item.kind), ["return"]);
  assert.equal(result.callable?.filter(event => event.stage === "operation").length, 0);
  const required = analyze("const createMemoizer = (boom) => () => null ?? boom();", [{ kind: "callback", effect: "throws" }]);
  assert.deepEqual(required.exits?.map(item => item.kind), ["throw"]);
});

test("defaults see earlier arguments and captured cells observe reassignment within one activation", () => {
  const text = `function createMemoizer(first = 1, second = first) {
    let slot = second;
    const closure = () => slot;
    true && (slot = 4);
    false && (slot = 5);
    return closure;
  }`;
  const result = analyze(text, []);
  assert.equal(result.callable?.find(event => event.stage === "parameter-binding" && event.detail === "second")?.identity, "number:1");
  assert.equal(result.callable?.find(event => event.stage === "capture" && event.detail === "slot")?.identity, "number:4");
  assert.deepEqual(result.exits?.map(exit => exit.kind), ["return"]);
});

test("independent counter activations observe their own initial values and prior mutations require a heap summary", () => {
  const inspect = (context: string, inputs: readonly number[], history: "prior-calls" | "fresh") =>
    semanticFacts({ path: "counter.js", line: 1, blob: "test-counter" }, "createCounter", counter, pack, "receiver-uses", {
      context, arguments: inputs, invoke: { arguments: [], history },
    });
  assert.equal(inspect("zero", [], "fresh").facts.find(fact => fact.relation === "returns")?.values[1], "number:1");
  assert.equal(inspect("ten", [10], "fresh").facts.find(fact => fact.relation === "returns")?.values[1], "number:11");
  assert.match(inspect("later", [], "prior-calls").gaps[0].reason, /Earlier calls/);
});
