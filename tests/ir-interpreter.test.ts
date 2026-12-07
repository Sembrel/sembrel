import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { interpretConcepts } from "../core/conceptual-reasoning.ts";
import { inquire, type Inquiry } from "../core/ir-interpreter.ts";
import { bundledSemanticPack, type SemanticPack } from "../core/semantic-contracts.ts";
import { validateProgram } from "../core/semantic-ir.ts";
import { parseHermesIr } from "../eval/frontends/hermes-ir.ts";

// Dumps were produced by the pinned hermes-compiler with `-O0 -dump-ir -dump-source-location=both` from the
// authored adversarial fixtures beside them. The binary is not needed to run these tests.
const fixture = (name: string) => {
  const text = readFileSync(new URL(`./fixtures/hermes-ir/${name}.js`, import.meta.url), "utf8");
  const parsed = parseHermesIr(readFileSync(new URL(`./fixtures/hermes-ir/${name}.ir`, import.meta.url), "utf8"), "input.js");
  return { text, parsed };
};
// Explicitly synthetic presence contract for unit tests, as in the callable tests. Evaluations acquire it from the pinned specification.
const pack: SemanticPack = { ...bundledSemanticPack, collections: bundledSemanticPack.collections.map(collection => ({
  ...collection, operations: [...collection.operations, { method: "has", effect: "has-key", clause: "sec-test-presence",
    algorithm: "0".repeat(64), key: collection.constructor === "WeakMap" ? "weakly-held" : "any",
    invalid: collection.constructor === "WeakMap" ? "false" : "impossible" }],
})) };
const run = (name: string, contracts = pack) => {
  const { text, parsed } = fixture(name);
  assert.deepEqual(validateProgram(parsed.program), []);
  return inquire(parsed.program, { path: `${name}.js`, line: 1, blob: "fixture", text }, "createMemoizer", contracts);
};
const scoped = (inquiry: Inquiry) => {
  const normal = new Set(inquiry.facts.exits!.filter(exit => exit.kind !== "throw").map(exit => exit.path));
  return interpretConcepts({ ...inquiry.facts, facts: inquiry.facts.facts.filter(fact => normal.has(Number(fact.values[0]))) })
    .concepts[0].findings.map(finding => finding.verdict);
};
const returned = (inquiries: Inquiry[]) => inquiries.filter(item => item.label.includes("→"));

test("the Hermes adapter yields a valid program with mapped sites and no unsupported operations for the memoizer", () => {
  const { parsed } = fixture("base");
  assert.deepEqual(parsed.unsupported, []);
  assert.deepEqual(validateProgram(parsed.program), []);
  const memoized = parsed.program.functions.find(fn => fn.name === "memoized")!;
  const calls = memoized.blocks.flatMap(block => block.body).filter(item => item.operation.op === "call");
  assert.deepEqual(calls.map(item => item.site?.line), [3, 3, 4, 5]);
});

test("autonomous inquiry finds the default-cache condition and supports reuse only there", () => {
  const inquiries = returned(run("base"));
  const supported = inquiries.filter(item => scoped(item).includes("supported"));
  assert.equal(supported.length, 2);
  for (const item of supported) assert.ok(item.conditions.some(condition => /is undefined/.test(condition)));
  const supplied = inquiries.find(item => item.conditions.some(condition => /\.cache .* is not undefined/.test(condition)))!;
  assert.deepEqual(scoped(supplied), []);
  for (const item of supported) {
    const lookup = item.facts.applications.filter(application => application.source.contract);
    assert.deepEqual([...new Set(lookup.map(application => application.source.line))], [3, 5]);
  }
});

test("removing the acquired presence contract removes the conclusion", () => {
  for (const item of returned(run("base", bundledSemanticPack))) assert.deepEqual(scoped(item), []);
});

test("escape, overriding, returning the receiver and shadowing prevent contract application", () => {
  for (const name of ["escape", "override", "alias-returned", "shadowed"]) for (const item of returned(run(name))) {
    assert.equal(item.facts.applications.length, 0, name);
    assert.deepEqual(scoped(item), [], name);
  }
});

test("conditional store, reassigned capture and wrong key never yield support", () => {
  for (const name of ["conditional-store", "reassigned-capture", "wrong-key"]) {
    const verdicts = returned(run(name)).flatMap(scoped);
    assert.ok(!verdicts.includes("supported"), name);
  }
  assert.ok(returned(run("conditional-store")).flatMap(scoped).includes("contradicted"));
});

test("collections retrieved from one allocation site are paired only through the same value", () => {
  // Both inner caches come from the same `new WeakMap()` site. Storing into the other one must not count as storing into the probed one.
  const alias = returned(run("retrieved-alias")).flatMap(scoped);
  assert.ok(!alias.includes("supported"));
  assert.ok(alias.includes("contradicted"));
  assert.ok(returned(run("retrieved-inner")).flatMap(scoped).includes("supported"));
});

test("an explicit throw is an exceptional exit and normal-return reuse remains supported", () => {
  const inquiries = returned(run("explicit-throw"));
  assert.ok(inquiries.some(item => item.facts.exits!.some(exit => exit.kind === "throw")));
  assert.ok(inquiries.some(item => scoped(item).includes("supported")));
});
