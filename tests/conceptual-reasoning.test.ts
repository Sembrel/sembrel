import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { evaluateConcept, type ConceptRule } from "../core/conceptual-reasoning.ts";
import { composeEffects } from "../core/effect-composition.ts";
import { Intelligence } from "../core/intelligence.ts";
import { syncRepo } from "../core/service.ts";
import { coldWorkspace, finishIntelligence } from "../eval/cold-start.ts";

const entry = 'import { save } from "./save";\nexport function run(allowed: boolean) { if (allowed) save(); }';
const mutate = "let stored = false;\nexport function save() { stored = true; }";
const inspect = (files: Record<string, string>) => {
  const project = coldWorkspace(files);
  try {
    const effects = composeEffects(new Intelligence(project.store, project.workspace), { path: "entry.ts", name: "run" }, 3);
    return { baseline: effects.mechanism, symbolic: evaluateConcept(effects), effects };
  } finally { project.dispose(); }
};

test("declarative guarded mutation uses matched cross-file calls and follows callee revisions", () => {
  const files = { "entry.ts": entry, "save.ts": mutate };
  const before = inspect(files);
  assert.equal(before.baseline?.recognized, true);
  assert.equal(before.symbolic.findings.length, 1);
  const [finding] = before.symbolic.findings;
  assert.equal(finding.verdict, "supported");
  assert.equal(finding.roles.input, "allowed");
  assert.equal(finding.roles.polarity, true);
  assert(finding.witness.some(item => item.path === "save.ts" && item.line === 2));
  assert(finding.witness.some(item => item.path === "entry.ts" && item.line === 2));
  assert(finding.supportingScope.length > 0);

  const after = inspect({ ...files, "save.ts": "export function save() { return false; }" });
  assert.deepEqual(after.symbolic.findings, []);
  assert.notEqual(before.symbolic.dependencies[0].source.blob, after.symbolic.dependencies[0].source.blob);
});

test("reachable alternatives distinguish contradiction and uncertainty", () => {
  const unconditional = 'let stored = false;\nexport function run(allowed: boolean) { stored = true; if (allowed) stored = true; }';
  const opposed = inspect({ "entry.ts": unconditional }).symbolic.findings;
  assert(opposed.length > 0 && opposed.every(item => item.verdict === "contradicted" && item.opposingScope.length > 0));
  const unknown = "let stored = false;\nexport function run(allowed: boolean) { if (allowed) stored = true; else external(); }";
  const open = inspect({ "entry.ts": unknown }).symbolic.findings;
  assert.equal(open[0].verdict, "unknown");
  assert(open[0].unresolvedScope.some(item => item.line === 2));
  assert.deepEqual(inspect({ "entry.ts": "export function run(allowed: boolean) { if (allowed) return true; }" }).symbolic.findings, []);
});

test("a rule can reuse the relations without changing the evaluator", () => {
  const presence: ConceptRule = { id: "reachable-write", version: 1, roles: ["resource"], match: [
    { relation: "write", variables: ["path", "resource"] }, { relation: "complete", variables: ["path"] },
  ], obligations: [] };
  const { effects } = inspect({ "entry.ts": entry, "save.ts": mutate });
  assert.equal(evaluateConcept(effects, presence).findings[0].verdict, "supported");
  assert.throws(() => evaluateConcept(effects, { ...presence, match: [
    { relation: "write", variables: ["value", "value"] },
  ] }), /name or sort/);
});

interface Result {
  source: { blob: string };
  concepts: { rule: string; findings: { verdict: string; witness: { blob: string; line: number; offset?: number }[];
    inquiries: { status: string }[] }[] }[];
  gaps: { reason: string }[];
}
function analyze(text: string) {
  const project = coldWorkspace({ "example.ts": text });
  try {
    return project.ask({ operation: "concepts", from: "example.ts#run" }) as unknown as Result;
  } finally { project.dispose(); }
}
const finding = (result: Result, rule = "stored-value-reuse") => result.concepts.find(concept => concept.rule === rule)?.findings[0];
const memoize = (setup: string, lookup: string, store: string, key = "key: string") => `${setup}
export function run(${key}) {
  const existing = ${lookup};
  if (existing !== undefined) return existing;
  const value = 0;
  ${store}
  return value;
}`;

test("the same rule proves stored-value reuse for Map and dictionary storage", () => {
  const map = analyze(memoize("const cache = new Map();\nconst alias = cache;", "alias.get(key)", "cache.set(key, value);"));
  const dictionary = analyze(memoize("const table = Object.create(null);", "table[key]", "table[key] = value;"));
  for (const result of [map, dictionary]) {
    assert.equal(finding(result)?.verdict, "supported");
    assert.equal(finding(result)?.inquiries[0].status, "discharged");
    assert(finding(result)?.witness.every(item => item.blob === result.source.blob && item.offset !== undefined));
  }
  assert.equal(finding(map, "stored-value-reuse-through-alias")?.verdict, "supported");
  assert.equal(finding(dictionary, "stored-value-reuse-through-alias"), undefined);
});

test("stored values require a surviving write with corresponding resource, key and value", () => {
  const setup = "const cache = new Map(); const other = new Map();";
  for (const store of ['other.set("same", value);', 'cache.set("different", value);',
    'cache.set("same", value); cache.set("same", 42);', 'cache.set("same", 42);']) {
    const result = analyze(memoize(setup, 'cache.get("same")', store));
    assert.equal(finding(result)?.verdict, "contradicted");
    assert.equal(finding(result)?.inquiries[0].status, "counterexample");
  }
  assert.equal(finding(analyze(memoize(setup, "cache.get(key)", "cache.set(other, value);", "key: string, other: string")))?.inquiries[0].status,
    "unresolved-relation");
  assert.equal(finding(analyze(memoize(setup, "cache.get(key)", "external(); cache.set(key, value);")))?.inquiries[0].status,
    "coverage-gap");
});

test("binding identity follows aliases and respects rebinding and scope", () => {
  const alias = analyze("export function run(input: { flag: boolean }) { const other = input; other.flag = true; }");
  const write = finding(alias, "parameter-property-write");
  assert.equal(write?.verdict, "supported");
  assert.equal(new Set(write?.witness.map(item => item.offset)).size, 3);
  assert.match(alias.gaps[0].reason, /setter/);
  const rebind = analyze("export function run(input: { flag: boolean }) { let other = input; other = {}; other.flag = true; }");
  assert.equal(finding(rebind, "parameter-property-write"), undefined);
  const shadow = analyze("const store = new Map(); export function run(Map: unknown) { const store = new Map(); return store.get('x'); }");
  assert.equal(finding(shadow), undefined);
  assert(shadow.gaps.length > 0);
  const fresh = analyze("export function run(key: string) { const map = new Map(); const old = map.get(key); return old; }");
  assert.match(fresh.gaps[0].reason, /persistent allocation/);
  const escaped = analyze(memoize("const map = new Map(); export { map };", "map.get(key)", "map.set(key, value);"));
  assert.equal(finding(escaped), undefined);
  assert(escaped.gaps.length > 0);
});

test("a published key change revises a finding and moves its evidence to the new blob", () => {
  const text = memoize("const cache = new Map();", 'cache.get("key")', 'cache.set("key", value);');
  const project = coldWorkspace({ "example.ts": text });
  const ask = () => project.ask({ operation: "concepts", from: "example.ts#run" }) as unknown as Result;
  try {
    const before = ask();
    assert.equal(finding(before)?.verdict, "supported");
    const detail = project.ask({ operation: "concepts", from: "example.ts#run", includeFacts: true });
    assert((detail.facts as { relation: string; inference: string }[]).some(
      fact => fact.relation === "lookup" && fact.inference === "derived"));
    writeFileSync(join(project.root, "example.ts"), text.replace('set("key"', 'set("other"'));
    assert.equal(ask().source.blob, before.source.blob);
    syncRepo(project.store, project.workspace);
    finishIntelligence(project.store, project.workspace);
    const after = ask();
    assert.equal(finding(after)?.verdict, "contradicted");
    assert.notEqual(after.source.blob, before.source.blob);
    assert(finding(after)?.witness.every(item => item.blob === after.source.blob));
  } finally { project.dispose(); }
});
