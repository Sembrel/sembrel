import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { architectures, evaluateClaim, type Proposition } from "../core/claims.ts";
import type { Fact } from "../core/conceptual-facts.ts";
import { evaluateConceptFacts, interpretConcepts, storedReuse } from "../core/conceptual-reasoning.ts";
import { inquire } from "../core/ir-interpreter.ts";
import { bundledSemanticPack, type SemanticPack } from "../core/semantic-contracts.ts";
import { validateProgram } from "../core/semantic-ir.ts";
import { parseHermesIr } from "../eval/frontends/hermes-ir.ts";

// Dumps were produced by the pinned hermes-compiler with `-O0 -dump-ir -dump-source-location=both` from the fixtures
// beside them (development fixtures of eval/claims-dev and adversarial ones). The binary is not needed here.
const fixture = (name: string) => {
  const text = readFileSync(new URL(`./fixtures/claims/${name}.js`, import.meta.url), "utf8");
  const parsed = parseHermesIr(readFileSync(new URL(`./fixtures/claims/${name}.ir`, import.meta.url), "utf8"), "input.js");
  assert.deepEqual(validateProgram(parsed.program), []);
  return { text, program: parsed.program, unsupported: parsed.unsupported };
};
// Explicitly synthetic presence contract, as in the interpreter tests. Evaluations acquire it from the pinned specification.
const pack: SemanticPack = { ...bundledSemanticPack, collections: bundledSemanticPack.collections.map(collection => ({
  ...collection, operations: [...collection.operations, { method: "has", effect: "has-key", clause: "sec-test-presence",
    algorithm: "0".repeat(64), key: collection.constructor === "WeakMap" ? "weakly-held" : "any",
    invalid: collection.constructor === "WeakMap" ? "false" : "impossible" }],
})) };
const claim = (name: string, proposition: Proposition, architecture: keyof typeof architectures) => {
  const { text, program } = fixture(name);
  return evaluateClaim(program, { path: `${name}.js`, line: 1, blob: "fixture", text }, proposition, pack, architectures[architecture]);
};
const reuse = (entry: string): Proposition => ({ family: "stored-value-reuse", entry, target: "returned" });
const verdicts = (result: ReturnType<typeof claim>) => Object.fromEntries(Object.entries(result.readings ?? {}).map(([key, value]) => [key, value.verdict]));

test("open world: a missing observation is not a counterexample, a certified negative fact is", () => {
  const facts: Fact[] = [
    { relation: "lookup", values: [0, 1, "r", "k", "stored:1"], evidence: [] }, { relation: "hit", values: [0, 1], evidence: [] },
    { relation: "returns", values: [0, "stored:1"], evidence: [] }, { relation: "complete", values: [0], evidence: [] },
    { relation: "lookup", values: [1, 1, "r", "k", "stored:1"], evidence: [] }, { relation: "miss", values: [1, 1], evidence: [] },
    { relation: "returns", values: [1, "v"], evidence: [] }, { relation: "complete", values: [1], evidence: [] },
  ];
  assert.equal(evaluateConceptFacts(facts, storedReuse).findings[0].verdict, "contradicted");
  assert.equal(evaluateConceptFacts(facts, storedReuse, "open").findings[0].verdict, "unknown");
  const refuting = { ...storedReuse, obligations: storedReuse.obligations.map(item => ({ ...item,
    refuting: [{ relation: "noStoreAfter" as const, variables: ["alternative", "probe", "resource", "key", "none"] }] })) };
  const certified: Fact[] = [...facts, { relation: "noStoreAfter", values: [1, 1, "r", "k", "none"], evidence: [] }];
  assert.equal(evaluateConceptFacts(certified, refuting, "open").findings[0].verdict, "contradicted");
});

test("Checkpoint 5 options are off by default and observation leaves Checkpoint 4 facts unchanged", () => {
  const { text, program } = fixture("d01-rebind-weak");
  const source = { path: "d01.js", line: 1, blob: "fixture", text };
  const plain = inquire(program, source, "memoizeLatest", pack);
  const observed = inquire(program, source, "memoizeLatest", pack, undefined, { observe: true });
  assert.deepEqual(observed.map(item => item.facts), plain.map(item => item.facts));
  assert.ok(plain.every(item => !item.observations));
  // The Checkpoint 4 false contradiction (case 15 shape) is still reproduced by the unchanged rule.
  const returned = plain.find(item => item.label.includes("→"))!;
  const normal = new Set(returned.facts.exits!.filter(exit => exit.kind !== "throw").map(exit => exit.path));
  const findings = interpretConcepts({ ...returned.facts, facts: returned.facts.facts.filter(fact => normal.has(Number(fact.values[0]))) }).concepts[0].findings;
  assert.ok(findings.some(finding => finding.verdict === "contradicted"));
});

test("case 15 reproduced: the closed world refutes a binding claim from absent evidence; E separates the readings", () => {
  assert.equal(claim("d01-rebind-weak", reuse("memoizeLatest"), "A").verdict, "refuted");
  const e = claim("d01-rebind-weak", reuse("memoizeLatest"), "E");
  assert.equal(e.verdict, "ambiguous");
  assert.equal(verdicts(e)["identity:binding"], "proven");
  assert.equal(verdicts(e)["identity:instance"], "refuted");
  // Without identity modelling the open world abstains instead of refuting.
  assert.equal(claim("d01-rebind-weak", reuse("memoizeLatest"), "C").verdict, "unresolved");
});

test("binding versus value: a stale local stores into the probed instance, which later calls no longer consult", () => {
  const e = claim("d08-stale-local", reuse("makeStale"), "E");
  assert.equal(verdicts(e)["identity:instance"], "proven");
  assert.equal(verdicts(e)["identity:binding"], "refuted");
});

test("a sentinel test is a hit only operationally; membership is refuted when undefined can be stored", () => {
  const e = claim("d07-weak-sentinel", reuse("makeWeakLeaf"), "E");
  assert.equal(verdicts(e)["hit:operational"], "proven");
  assert.equal(verdicts(e)["hit:membership"], "refuted");
});

test("vacuity: a callable that always throws is unreachable, never proven", () => {
  assert.equal(claim("d06-vacuous-factory", reuse("makeRecorder"), "E").verdict, "unreachable");
  assert.notEqual(claim("d06-vacuous-factory", reuse("makeRecorder"), "A").verdict, "proven");
});

test("history: only observable writes are earlier states, so a transient value never refutes", () => {
  const post = (entry: string, binding: string, value: string | number | boolean): Proposition =>
    ({ family: "binding-postcondition", entry, target: "returned", binding, value });
  assert.equal(claim("d10-overwritten-status", post("makeStatus", "status", "ready"), "E").verdict, "proven");
  assert.notEqual(claim("d10-overwritten-status", post("makeStatus", "status", "ready"), "A").verdict, "proven");
  assert.equal(claim("d02-lock-reset", post("makeExclusive", "locked", false), "E").verdict, "proven");
  assert.equal(claim("d09-constant-limit", post("makeLimiter", "limit", 3), "E").verdict, "proven");
});

test("non-memoization: reentry that rewrites the same value does not refute; a second writer does", () => {
  const stamp: Proposition = { family: "return-postcondition", entry: "makeStamp", target: "returned", value: 1 };
  assert.equal(claim("a02-same-write", stamp, "E").verdict, "proven");
  assert.equal(claim("a02-same-write", stamp, "A").verdict, "possible");
  const modal: Proposition = { family: "return-postcondition", entry: "makeModal", target: "returned.current", value: "view" };
  assert.equal(claim("a03-second-writer", modal, "E").verdict, "refuted");
});

test("state: an object handed to caller code may change, a private one may not", () => {
  const empty = (entry: string): Proposition => ({ family: "return-postcondition", entry, target: "entry", value: "empty" });
  assert.equal(claim("d03-escaped-box", empty("measure"), "E").verdict, "refuted");
  assert.equal(claim("d03-escaped-box", empty("measure"), "A").verdict, "proven");
  assert.equal(claim("d04-private-box", empty("measurePrivate"), "E").verdict, "proven");
});

test("conditions: conversion of a caller value is sufficient only for primitives and necessity is not overstated", () => {
  const e = claim("d05-prefixed-key", reuse("makePrefixed"), "E");
  assert.equal(e.verdict, "conditional");
  assert.match(e.condition!.text, /\(name\) is a primitive/);
  assert.notEqual(e.condition!.necessary, true);
});

test("an unsupported construct leaves the claim unresolved under every architecture", () => {
  const { unsupported } = fixture("a01-finally-reset");
  assert.ok(unsupported.length);
  const post: Proposition = { family: "binding-postcondition", entry: "makeGuarded", target: "returned", binding: "busy", value: false };
  for (const name of ["A", "B", "C", "D", "E"] as const) assert.equal(claim("a01-finally-reset", post, name).verdict, "unresolved", name);
});

test("every verdict names its readings, obligations and evidence lines", () => {
  const e = claim("d01-rebind-weak", reuse("memoizeLatest"), "E");
  const instance = e.readings!["identity:instance"];
  const refuted = instance.obligations.find(item => item.status === "refuted")!;
  assert.ok(refuted.certified);
  assert.ok(refuted.evidence.some(location => location.line === 5));
  assert.ok(e.principles.includes("open-world") && e.principles.includes("creation-order"));
});
