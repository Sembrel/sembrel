import assert from "node:assert/strict";
import { test } from "node:test";
import { createHash } from "node:crypto";
import { SummarySession } from "../core/behavior-summary.ts";
import { summarySource } from "../core/behavior-summary-source.ts";
import { coldWorkspace } from "../eval/cold-start.ts";

test("optional summary semantics leave a missing same-key write unresolved", () => {
  const project = coldWorkspace({ "ledger.ts": "const ledger = new Map(); export function resolve(key: string) { const prior = ledger.get(key); if (prior !== undefined) return prior; ledger.set('other', 11); return 11; }" });
  try {
    const from = "ledger.ts#resolve";
    const plain = project.ask({ operation: "summary", from });
    assert.equal(plain.semanticEvidence, undefined);
    const reply = project.ask({ operation: "summary", from, knowledge: "ecma262-2025" });
    assert.deepEqual(reply.paths, plain.paths);
    assert.equal(reply.sourceRevision, plain.sourceRevision);
    const semantic = reply.semanticEvidence as { concepts: { rule: string; findings: { verdict: string; inquiries: { status: string }[] }[] }[] };
    const findings = semantic.concepts.find(concept => concept.rule === "stored-value-reuse")!.findings;
    assert.ok(findings.length);
    assert.ok(findings.every(finding => finding.verdict === "unknown"));
    assert.ok(findings.some(finding => finding.inquiries.some(inquiry =>
      ["coverage-gap", "unresolved-relation", "missing-evidence"].includes(inquiry.status))));
  } finally { project.dispose(); }
});

test("summary substitution traces a cross-module assignment and invalidates transitive dependencies", () => {
  const files = new Map([
    ["start.js", "import {mid} from './mid.js'; export function start(a,b) { mid(b); }"],
    ["mid.js", "import {leaf} from './leaf.js'; export function mid(m) { leaf(m); }"],
    ["leaf.js", "export function leaf(o) { o.open = true; }"],
    ["other.js", "export function other(o) { return o; }"],
  ]);
  const identity = (path: string) => files.has(path) ? createHash("sha256").update(files.get(path)!).digest("hex") : null;
  const session = new SummarySession(summarySource({ identity, source: path => {
    const text = files.get(path);
    return text === undefined ? undefined : { text, blob: identity(path)! };
  } }));
  const entry = { path: "start.js", name: "start" }, other = { path: "other.js", name: "other" };
  const first = session.query(entry);
  session.query(other);
  const path = first.paths[0], effect = path.effects[0];
  assert.equal(effect.kind, "write-attempt");
  if (effect.kind !== "write-attempt") throw new Error("Expected a write attempt.");
  assert.deepEqual(effect.receiver, { argument: 1 });
  assert.deepEqual(effect.calls.map(site => site.path), ["start.js", "mid.js"]);
  assert.equal(effect.source.path, "leaf.js");
  assert.equal(path.exit.kind, "unresolved");
  assert.equal(session.query(entry), first);
  files.set("leaf.js", "export function leaf(o) { throw o; }");
  assert.equal(session.query(entry).paths[0].exit.kind, "throw");
  assert.equal(session.metrics.invalidated, 3);
  assert.equal(session.query(other).paths[0].exit.kind, "return");
  assert.equal(session.metrics.reused, 2);
});

test("the published read inquiry returns distinct guarded paths with blob evidence", () => {
  const workspace = coldWorkspace({ "start.js": "export function start(a,on) { if (on) a.open = true; }" });
  try {
    const result = workspace.ask({ operation: "summary", from: "start.js#start" });
    const paths = result.paths as { conditions: { argument: number; truthy: boolean }[]; effects: { source: { blob: string } }[] }[];
    assert.equal(paths.length, 2);
    assert.deepEqual(paths.map(path => [path.conditions[0].argument, path.conditions[0].truthy]), [[1, true], [1, false]]);
    assert.match(paths[0].effects[0].source.blob, /^[a-f0-9]{40,64}$/);
    assert.equal(paths[1].effects.length, 0);
  } finally { workspace.dispose(); }
});
