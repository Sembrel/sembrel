import assert from "node:assert/strict";
import { test } from "node:test";
import { evaluateConcept, type ConceptRule } from "../core/conceptual-reasoning.ts";
import { composeEffects } from "../core/effect-composition.ts";
import { Intelligence } from "../core/intelligence.ts";
import { coldWorkspace } from "../eval/cold-start.ts";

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
