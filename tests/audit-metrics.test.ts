import assert from "node:assert/strict";
import test from "node:test";
import { coldWorkspace } from "../eval/cold-start.ts";
import { answerContains, observableAnswer, validateAuditResponse } from "../eval/audit-metrics.ts";
import { corpusFingerprint } from "../eval/audit-corpus.ts";
import { assessAuditTruth } from "../eval/audit-truth.ts";

test("audit expectations cannot be satisfied by the echoed question, goal, or missing-evidence wording", () => {
  const response = { kind: "architecture", investigation: { query: "What depends on TargetService?" }, answer: {
    goal: { references: ["TargetService"] }, gaps: ["No evidence for TargetService"], directAnswer: "Insufficient evidence", workflow: [], components: [] } };
  assert.equal(answerContains(response, "TargetService"), false);
  assert.equal(answerContains({ kind: "architecture", answer: { workflow: [{ operation: "render", unresolved: ["TargetService: unresolved"] }] } }, "TargetService"), false);
  response.answer.directAnswer = "TargetService is called by Host";
  assert.equal(answerContains(response, "TargetService"), true);
  assert.equal(observableAnswer({ ...response, answer: { ...response.answer, knowledgeStatus: "computed" } }),
    observableAnswer({ ...response, answer: { ...response.answer, knowledgeStatus: "reused" } }));
});

test("audit checks actual source identity, citation bounds, and sibling call relationships", () => {
  const project = coldWorkspace({ "src/parcels.ts": `export class ParcelController {
    sendParcel(id:string) { this.prepareParcel(id); return this.saveParcel(id); }
    prepareParcel(id:string) { if(!id) throw new Error('required'); return id; }
    saveParcel(id:string) { return {id}; }
  }` });
  const query = "What happens when a user sends a parcel?";
  try {
    const result = project.ask({ operation: "investigate", query });
    const validation = validateAuditResponse(project.store, project.workspace, query, result);
    assert.deepEqual(validation.issues, []);
    assert.ok(validation.transitions >= 2);
    assert.equal(validation.supportedTransitions, validation.transitions);
    const mismatch = structuredClone(result);
    (mismatch.investigation as { query: string }).query = "A different question";
    assert.ok(validateAuditResponse(project.store, project.workspace, query, mismatch).issues.some(issue => issue.code === "investigation-identity"));
    const wrongBlob = structuredClone(result) as typeof result & { answer: { workflow: { evidence: { line: number; blob: string }[] }[] } };
    wrongBlob.answer.workflow[0].evidence[0] = { ...wrongBlob.answer.workflow[0].evidence[0], blob: "0".repeat(64), line: 10_000 };
    const citationIssues = validateAuditResponse(project.store, project.workspace, query, wrongBlob).issues;
    assert.ok(citationIssues.some(issue => issue.code === "citation-blob"));
    assert.ok(citationIssues.some(issue => issue.code === "citation-line"));
    const fabricated = structuredClone(result) as typeof result & { answer: { workflow: { symbolId: string; parent?: string }[]; edges: { from: string; to: string }[] } };
    const prepare = fabricated.answer.workflow.find(stage => stage.symbolId.endsWith(".prepareParcel"))!;
    const save = fabricated.answer.workflow.find(stage => stage.symbolId.endsWith(".saveParcel"))!;
    const saveEdge = fabricated.answer.edges.find(edge => edge.to === save.symbolId)!;
    save.parent = prepare.symbolId;
    saveEdge.from = prepare.symbolId;
    assert.ok(validateAuditResponse(project.store, project.workspace, query, fabricated).issues.some(issue => issue.code === "unsupported-workflow-edge"));
  } finally { project.dispose(); }
});

test("audit corpus fingerprints bind file contents and paths independently of property insertion order", () => {
  const files = { "a.ts": "a", "b.ts": "b" };
  assert.equal(corpusFingerprint(files), corpusFingerprint({ "b.ts": "b", "a.ts": "a" }));
  assert.notEqual(corpusFingerprint(files), corpusFingerprint({ "a.ts": "changed", "b.ts": "b" }));
  assert.notEqual(corpusFingerprint(files), corpusFingerprint({ "renamed.ts": "a", "b.ts": "b" }));
});

test("functional obligations require caller relationships rather than a method inventory", () => {
  const files = { "src/jobs/jobRunner.ts": "return this.runJobWithRetry(jobId, token, controller.signal);" };
  const inventory = { answer: { components: [{ name: "JobRunner", keyMethods: ["enqueueJob", "runJobWithRetry"] }] } };
  const rejected = assessAuditTruth("flow-13", "event-plugins", files, inventory)!;
  assert.equal(rejected.passed, false);
  assert.ok(rejected.reasons.some(reason => reason.includes("caller relationship")));
  const from = "src/jobs/jobRunner.ts#JobRunner.enqueueJob", to = "src/jobs/jobRunner.ts#JobRunner.runJobWithRetry";
  const connected = { answer: { workflow: [{ symbolId: from }, { symbolId: to }], edges: [{ kind: "calls", from, to }] } };
  assert.equal(assessAuditTruth("flow-13", "event-plugins", files, connected)?.passed, true);
  assert.equal(assessAuditTruth("flow-13", "event-plugins", {}, connected)?.passed, false);
  assert.equal(assessAuditTruth("holdout-case", "event-plugins", files, connected), undefined);
});
