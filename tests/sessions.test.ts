import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createHandoff, deleteHandoff, deleteSession, getHandoff, getSession, getSessionFreshness, listHandoffHistory, listHandoffs,
  listSessionEvents, recordSessionEvent, startSession, updateHandoff, updateSession, SESSION_LIMITS } from "../core/sessions.ts";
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
    assert.throws(() => startSession(store, { workspaceId, actorId: "agent-a", title: "Token: api_key=abcdefghijklm",
      objective: "Do not persist credentials." }), /cannot contain credentials/);
    assert.throws(() => startSession(store, { workspaceId, actorId: "agent-a", title: "Investigate local workspace",
      objective: "The checkout lives at C:\\Users\\developer\\private-repo." }), /private absolute filesystem paths/);
    assert.throws(() => startSession(store, { workspaceId, actorId: "agent-a", title: "Investigate local workspace",
      objective: "The checkout lives at /home/developer/private-repo." }), /private absolute filesystem paths/);
    assert.throws(() => recordSessionEvent(store, { workspaceId, sessionId: session.id, actorId: "agent-a", kind: "note",
      content: "access_token=very-long-test-token" }), /cannot contain credentials/);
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

test("committed revisions are the snapshot fallback and absent snapshots remain explicitly unknown", () => {
  const { store, workspaceId } = setup();
  try {
    store.run("UPDATE workspaces SET source_snapshot=NULL,commit_id='commit-current' WHERE id=?", workspaceId);
    const committed = startSession(store, { workspaceId, actorId: "agent", title: "Committed checkout", objective: "Check exact revisions." });
    assert.equal(committed.startingSnapshot, "commit-current");
    assert.throws(() => startSession(store, { workspaceId, actorId: "agent", title: "Null is not current",
      objective: "A supplied null must not bypass the committed revision.", snapshot: null }), /not current/);
    assert.throws(() => recordSessionEvent(store, { workspaceId, sessionId: committed.id, actorId: "agent", kind: "note",
      content: "wrong revision", snapshot: null }), /not current/);
    recordSessionEvent(store, { workspaceId, sessionId: committed.id, actorId: "agent", kind: "note",
      content: "recorded at current commit", snapshot: "commit-current", sourceRefs: [{ path: "src/feature.ts", blob: "blob-a" }] });
    assert.equal(getSessionFreshness(store, workspaceId, committed.id).snapshotStatus, "current");

    store.run("UPDATE workspaces SET source_snapshot=NULL,commit_id=NULL WHERE id=?", workspaceId);
    const detached = startSession(store, { workspaceId, actorId: "agent", title: "Unversioned checkout", objective: "Keep blob evidence without claiming a revision.", snapshot: null });
    const event = recordSessionEvent(store, { workspaceId, sessionId: detached.id, actorId: "agent", kind: "discovery",
      content: "Indexed file is still directly referenced.", snapshot: null, sourceRefs: [{ path: "src/feature.ts", blob: "blob-a" }] });
    assert.equal(event.sourceRefs[0].blob, "blob-a");
    assert.equal(event.sourceRefs[0].snapshot, null);
    const freshness = getSessionFreshness(store, workspaceId, detached.id);
    assert.equal(freshness.snapshotStatus, "unknown");
    assert.equal(freshness.snapshotChanged, false);
    assert.deepEqual(freshness.staleRefs, []);
    assert.throws(() => recordSessionEvent(store, { workspaceId, sessionId: detached.id, actorId: "agent", kind: "note",
      content: "cannot assert an unrelated snapshot", snapshot: "snapshot-a" }), /not current/);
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
    assert.equal(listHandoffs(store, workspaceId, { query: "trace" })[0].id, handoff.id, "filters against the handoff objective");
    assert.equal(listHandoffs(store, workspaceId, { query: "bug" })[0].id, handoff.id, "filters against the session title");
    assert.deepEqual(listHandoffs(store, workspaceId, { query: "missing" }), []);
    assert.throws(() => listHandoffs(store, workspaceId, { query: "x".repeat(121) }), /exceeds 120 characters/);
    assert.throws(() => getHandoff(store, "another-workspace", handoff.id), /not found in this workspace/);
    const resumed = updateHandoff(store, { workspaceId, handoffId: handoff.id, actorId: "codex", status: "resumed",
      expectedVersion: handoff.version, data: { ...handoffData(), progress: "Resumed by the next client." } });
    assert.equal(resumed.updatedBy, "codex");
    assert.equal(resumed.actorId, "claude", "the original handoff author does not change when another actor updates it");
    assert.equal(resumed.status, "resumed");
    assert.equal(listHandoffHistory(store, workspaceId, handoff.id)[1].actorId, "codex", "revision actor records the editor");
    assert.equal(resumed.sourceRefs[0].blob, "blob-a", "data/status edits retain the original evidence until explicitly refreshed");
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

test("workspace totals reject excess records with actionable deletion guidance", () => {
  const { store, workspaceId } = setup();
  try {
    const now = new Date().toISOString();
    for (let i = 0; i < SESSION_LIMITS.workspaceSessions; i++) {
      store.run(`INSERT INTO agent_sessions(workspace_id,id,actor_id,updated_by,title,objective,status,created_at,updated_at)
        VALUES(?,?,?,?,?,?,'archived',?,?)`, workspaceId, `s-${i}`, "fixture", "fixture", "old", "old objective", now, now);
    }
    assert.throws(() => startSession(store, { workspaceId, actorId: "agent", title: "New", objective: "Start work." }),
      /Delete an old session.*events and handoffs/);
  } finally { store.close(); }
});

test("workspace event and handoff totals are bounded, and individual handoffs can be deleted", () => {
  const eventFixture = setup();
  try {
    const now = new Date().toISOString();
    eventFixture.store.transaction(() => {
      for (let i = 0; i < SESSION_LIMITS.workspaceEvents / SESSION_LIMITS.eventsPerSession; i++) {
        const sessionId = `event-cap-${i}`;
        eventFixture.store.run(`INSERT INTO agent_sessions(workspace_id,id,actor_id,updated_by,title,objective,status,created_at,updated_at)
          VALUES(?,?,?,?,?,?,'active',?,?)`, eventFixture.workspaceId, sessionId, "fixture", "fixture", "full", "full session", now, now);
        for (let event = 0; event < SESSION_LIMITS.eventsPerSession; event++) {
          eventFixture.store.run(`INSERT INTO agent_session_events(workspace_id,session_id,actor_id,kind,content,source_refs,created_at)
            VALUES(?,?,?,'note','old','[]',?)`, eventFixture.workspaceId, sessionId, "fixture", now);
        }
      }
    });
    const emptySession = startSession(eventFixture.store, { workspaceId: eventFixture.workspaceId, actorId: "agent",
      title: "New session", objective: "Need one event." });
    assert.throws(() => recordSessionEvent(eventFixture.store, { workspaceId: eventFixture.workspaceId, sessionId: emptySession.id,
      actorId: "agent", kind: "note", content: "Over the workspace event cap." }), /Delete an old session.*free event capacity/);
  } finally { eventFixture.store.close(); }

  const handoffFixture = setup();
  try {
    const now = new Date().toISOString();
    handoffFixture.store.transaction(() => {
      for (let i = 0; i < SESSION_LIMITS.workspaceHandoffs / SESSION_LIMITS.handoffsPerSession; i++) {
        const sessionId = `handoff-cap-${i}`;
        handoffFixture.store.run(`INSERT INTO agent_sessions(workspace_id,id,actor_id,updated_by,title,objective,status,created_at,updated_at)
          VALUES(?,?,?,?,?,?,'active',?,?)`, handoffFixture.workspaceId, sessionId, "fixture", "fixture", "full", "full session", now, now);
        for (let handoff = 0; handoff < SESSION_LIMITS.handoffsPerSession; handoff++) {
          handoffFixture.store.run(`INSERT INTO agent_handoffs(workspace_id,id,session_id,actor_id,updated_by,status,data,source_refs,created_at,updated_at)
            VALUES(?,?,?,?,?,'open',?,'[]',?,?)`, handoffFixture.workspaceId, `h-${i}-${handoff}`, sessionId, "fixture", "fixture",
          JSON.stringify({ objective: "old", progress: "" }), now, now);
        }
      }
    });
    const session = startSession(handoffFixture.store, { workspaceId: handoffFixture.workspaceId, actorId: "agent",
      title: "New session", objective: "Need one handoff." });
    assert.throws(() => createHandoff(handoffFixture.store, { workspaceId: handoffFixture.workspaceId, sessionId: session.id,
      actorId: "agent", data: handoffData() }), /Delete individual handoffs.*whole session/);
    assert.equal(deleteHandoff(handoffFixture.store, { workspaceId: handoffFixture.workspaceId, handoffId: "h-0-0", actorId: "owner" }), true);
    assert.equal(handoffFixture.store.get("SELECT count(*) AS count FROM agent_handoffs WHERE workspace_id=?",
      handoffFixture.workspaceId)?.count, SESSION_LIMITS.workspaceHandoffs - 1);
  } finally { handoffFixture.store.close(); }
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
    assert.throws(() => listHandoffHistory(store, workspaceId, handoff.id), /not found in this workspace/);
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
