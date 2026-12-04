import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createHandoff, deleteHandoff, deleteSession, getHandoff, getSession, getSessionFreshness, listHandoffHistory, listHandoffs,
  listSessionEvents, recordSessionEvent, startSession, updateHandoff, updateSession } from "../core/sessions.ts";
import { seedDemo } from "../core/service.ts";
import { Store } from "../core/store.ts";

function setup() {
  const store = new Store(":memory:");
  const workspace = seedDemo(store, "local");
  store.run("UPDATE workspaces SET source_snapshot='snapshot-a' WHERE id=?", workspace.id);
  store.run("INSERT INTO file_index VALUES (?,?,?,?)", workspace.id, "src/feature.ts", "blob-a", "{}");
  return { store, workspaceId: workspace.id, sourceRefs: [{ path: "src/feature.ts", blob: "blob-a", snapshot: "snapshot-a" }] };
}

function handoffData() {
  return { objective: "Trace and fix the feature behavior", progress: "Found its handler and existing test.",
    investigated: ["src/feature.ts"], discoveries: ["The handler validates before writing."], implemented: [], decisions: [],
    attempted: [], remaining: ["Add regression coverage"], tests: ["Not run yet"], uncertainties: ["Concurrent writes are unclear."],
    nextActions: ["Add a focused regression test"] };
}

test("sessions append attributed, source-validated events and report changed evidence as stale", () => {
  const { store, workspaceId, sourceRefs } = setup();
  try {
    const session = startSession(store, { workspaceId, actorId: "agent-a", agentId: "codex", clientId: "mcp",
      title: "Investigate feature", objective: "Understand the feature boundary." });
    const event = recordSessionEvent(store, { workspaceId, sessionId: session.id, actorId: "agent-b", kind: "discovery",
      content: "The validation happens before persistence.", sourceRefs, expectedVersion: session.version });
    assert.equal(event.actorId, "agent-b");
    assert.equal(event.sourceRefs[0].blob, "blob-a");
    assert.equal(getSession(store, workspaceId, session.id).updatedBy, "agent-b");
    assert.equal(listSessionEvents(store, { workspaceId, sessionId: session.id })[0].id, event.id);
    assert.throws(() => recordSessionEvent(store, { workspaceId, sessionId: session.id, actorId: "agent-b", kind: "note",
      content: "bad ref", sourceRefs: [{ path: "src/feature.ts", blob: "wrong" }] }), /not present in the indexed workspace/);
    assert.throws(() => recordSessionEvent(store, { workspaceId, sessionId: session.id, actorId: "agent-b", kind: "note",
      content: "traversal", sourceRefs: [{ path: "../secrets", blob: "blob-a" }] }), /normalized workspace-relative path/);
    store.run("UPDATE file_index SET blob='blob-b' WHERE workspace_id=? AND path=?", workspaceId, "src/feature.ts");
    store.run("UPDATE workspaces SET source_snapshot='snapshot-b' WHERE id=?", workspaceId);
    const freshness = getSessionFreshness(store, workspaceId, session.id);
    assert.equal(freshness.snapshotChanged, true);
    assert.equal(freshness.staleRefCount, 1);
    assert.deepEqual(freshness.staleRefs, [{ path: "src/feature.ts", expectedBlob: "blob-a", actualBlob: "blob-b" }]);
  } finally { store.close(); }
});

test("handoffs are structured, bounded, workspace-scoped and optimistically updated", () => {
  const { store, workspaceId, sourceRefs } = setup();
  try {
    const session = startSession(store, { workspaceId, actorId: "claude", title: "Trace bug", objective: "Find the source." });
    const handoff = createHandoff(store, { workspaceId, sessionId: session.id, actorId: "claude", data: handoffData(), sourceRefs });
    assert.equal(handoff.data.objective, "Trace and fix the feature behavior");
    assert.equal(handoff.freshness.staleRefs.length, 0);
    assert.equal(listHandoffs(store, workspaceId, { status: "open" })[0].id, handoff.id);
    assert.throws(() => getHandoff(store, "another-workspace", handoff.id), /not found in this workspace/);
    const resumed = updateHandoff(store, { workspaceId, handoffId: handoff.id, actorId: "codex", status: "resumed",
      expectedVersion: handoff.version, data: { ...handoffData(), progress: "Resumed by the next client." } });
    assert.equal(resumed.updatedBy, "codex");
    assert.equal(resumed.status, "resumed");
    assert.deepEqual(listHandoffHistory(store, workspaceId, handoff.id).map(item => item.version), [1, 2]);
    assert.equal(listHandoffHistory(store, workspaceId, handoff.id)[0].data.progress, "Found its handler and existing test.");
    const summary = listHandoffs(store, workspaceId, { status: "resumed" })[0];
    assert.equal(summary.data.objective, "Trace and fix the feature behavior");
    assert.equal("sourceRefs" in summary, false);
    assert.throws(() => updateHandoff(store, { workspaceId, handoffId: handoff.id, actorId: "claude", status: "completed",
      expectedVersion: handoff.version }), /changed; reload/);
    assert.throws(() => createHandoff(store, { workspaceId, sessionId: session.id, actorId: "agent", data: handoffData(),
      sourceRefs: [{ path: "src/feature.ts", blob: "blob-a", snapshot: "snapshot-old" }] }), /snapshot is not current/);
    assert.throws(() => createHandoff(store, { workspaceId, sessionId: session.id, actorId: "agent",
      data: { ...handoffData(), discoveries: ["x".repeat(2001)] } }), /exceeds 2000 characters/);
  } finally { store.close(); }
});

test("sessions and handoffs persist across database reopen", () => {
  const folder = mkdtempSync(join(tmpdir(), "sembrel-sessions-"));
  const path = join(folder, "sessions.sqlite");
  let store = new Store(path);
  try {
    const { id: workspaceId } = seedDemo(store, "local");
    const session = startSession(store, { workspaceId, actorId: "agent", title: "Persisted", objective: "Resume later." });
    const handoff = createHandoff(store, { workspaceId, sessionId: session.id, actorId: "agent", data: handoffData() });
    store.close();
    store = new Store(path);
    assert.equal(getSession(store, workspaceId, session.id).objective, "Resume later.");
    assert.equal(getHandoff(store, workspaceId, handoff.id).data.nextActions[0], "Add a focused regression test");
    assert.equal(listHandoffHistory(store, workspaceId, handoff.id).length, 1);
    deleteHandoff(store, { workspaceId, handoffId: handoff.id, actorId: "owner" });
    assert.equal(listHandoffHistorySafe(store, workspaceId, handoff.id), true);
  } finally { store.close(); rmSync(folder, { recursive: true, force: true }); }
});

test("session versions protect updates; lifecycle and deletion cascade without leaking across workspaces", () => {
  const { store, workspaceId } = setup();
  try {
    const session = startSession(store, { workspaceId, actorId: "owner", title: "Task", objective: "Keep state." });
    const updated = updateSession(store, { workspaceId, sessionId: session.id, actorId: "agent", expectedVersion: session.version,
      objective: "Updated objective", status: "completed" });
    assert.equal(updated.status, "completed");
    assert.throws(() => recordSessionEvent(store, { workspaceId, sessionId: session.id, actorId: "agent", kind: "note", content: "late" }), /Only active/);
    assert.throws(() => updateSession(store, { workspaceId, sessionId: session.id, actorId: "agent", expectedVersion: session.version,
      status: "archived" }), /changed; reload/);
    assert.throws(() => getSession(store, "not-the-workspace", session.id), /not found in this workspace/);
    deleteSession(store, { workspaceId, sessionId: session.id, actorId: "owner" });
    assert.equal(store.all("SELECT * FROM agent_sessions WHERE id=?", session.id).length, 0);
    assert.equal(store.all("SELECT * FROM agent_session_events WHERE session_id=?", session.id).length, 0);
  } finally { store.close(); }
});

function listHandoffHistorySafe(store: Store, workspaceId: string, handoffId: string) {
  try { listHandoffHistory(store, workspaceId, handoffId); return true; }
  catch (error) { return error instanceof Error && error.message.includes("not found in this workspace"); }
}
