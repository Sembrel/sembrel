import { randomUUID } from "node:crypto";
import type { Store } from "./store.ts";

export const SESSION_LIMITS = {
  workspaceSessions: 200,
  workspaceEvents: 20_000,
  workspaceHandoffs: 1_000,
  eventsPerSession: 1_000,
  handoffsPerSession: 100,
  sourceRefsPerRecord: 20,
  revisionsPerHandoff: 100,
} as const;

const credentialPatterns = [
  /-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----/i,
  /\b(?:AKIA|ASIA)[A-Z0-9]{16}\b/,
  /\b(?:gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,})\b/,
  /\bglpat-[A-Za-z0-9_-]{20,}\b/,
  /\bnpm_[A-Za-z0-9]{30,}\b/,
  /\bAIza[0-9A-Za-z_-]{30,}\b/,
  /\bxox[baprs]-[A-Za-z0-9-]{10,}\b/,
  /\b(?:sk|rk)_(?:live|test)_[A-Za-z0-9]{16,}\b/,
  /\bsk-[A-Za-z0-9_-]{20,}\b/,
  /\bBearer\s+[A-Za-z0-9._~+/-]{16,}={0,2}/i,
  /\b(?:password|passwd|secret|token|api[_-]?key|access[_-]?token|refresh[_-]?token|client[_-]?secret|private[_-]?key)\b\s*[:=]\s*["']?[^\s"',;]{8,}/i,
  /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/,
];
const privatePathPatterns = [
  /\b[A-Za-z]:[\\/](?:Users|Documents and Settings)[\\/][^\s"'<>]+/i,
  /\\\\[^\\\s]+\\(?:Users|home)\\[^\s"'<>]+/i,
  /(?:^|[\s("'`])\/(?:Users|home)\/[^\s"'<>),;]+/i,
  /(?:^|[\s("'`])\/(?:root|private\/var|tmp)\/[^\s"'<>),;]+/i,
];

function rejectSensitiveText(value: string, label: string) {
  if (credentialPatterns.some(pattern => pattern.test(value))) throw new Error(`${label} cannot contain credentials or credential-like values.`);
  if (privatePathPatterns.some(pattern => pattern.test(value))) throw new Error(`${label} cannot contain private absolute filesystem paths.`);
}

const text = (value: unknown, label: string, max: number, optional = false): string | null => {
  if (value == null && optional) return null;
  if (typeof value !== "string") throw new Error(`${label} must be text.`);
  const result = value.trim();
  if (!result && !optional) throw new Error(`${label} is required.`);
  if (result.length > max) throw new Error(`${label} exceeds ${max} characters.`);
  rejectSensitiveText(result, label);
  return result || (optional ? null : "");
};

const snapshot = (value: unknown, label = "Snapshot") => {
  const result = text(value, label, 256, true);
  return result;
};

export interface SessionSourceRef {
  path: string;
  blob: string;
  snapshot?: string | null;
}

export type SessionEventKind = "discovery" | "decision" | "progress" | "implementation" | "verification" | "blocker" | "approach" | "note";
export type SessionStatus = "active" | "completed" | "archived";
export type HandoffStatus = "open" | "resumed" | "completed" | "archived";

export interface SessionRecord {
  workspaceId: string; id: string; actorId: string; updatedBy: string; agentId: string | null; clientId: string | null;
  title: string; objective: string; task: string | null; status: SessionStatus; startingSnapshot: string | null;
  latestSnapshot: string | null; version: number; createdAt: string; updatedAt: string;
}

export interface SessionEvent {
  id: number; workspaceId: string; sessionId: string; actorId: string; kind: SessionEventKind;
  content: string; sourceRefs: SessionSourceRef[]; snapshot: string | null; createdAt: string;
}

export interface HandoffRecord {
  workspaceId: string; id: string; sessionId: string; actorId: string; updatedBy: string;
  status: HandoffStatus; version: number; data: HandoffData; sourceRefs: SessionSourceRef[];
  snapshot: string | null; createdAt: string; updatedAt: string;
}

export interface HandoffSummary extends Omit<HandoffRecord, "data" | "sourceRefs"> {
  data: Pick<HandoffData, "objective" | "progress">;
  title: string;
}

export interface HandoffData {
  objective: string;
  progress: string;
  investigated: string[];
  discoveries: string[];
  implemented: string[];
  decisions: string[];
  attempted: string[];
  remaining: string[];
  tests: string[];
  uncertainties: string[];
  nextActions: string[];
}

export interface SessionFreshness {
  snapshot: string | null;
  snapshotStatus: "current" | "changed" | "unknown";
  snapshotChanged: boolean;
  checkedRefs: number;
  staleRefCount: number;
  truncated: boolean;
  staleRefs: Array<{ path: string; expectedBlob: string; actualBlob: string | null }>;
}

const sessionFrom = (row: Record<string, unknown>): SessionRecord => ({
  workspaceId: String(row.workspaceId), id: String(row.id), actorId: String(row.actorId), updatedBy: String(row.updatedBy),
  agentId: row.agentId == null ? null : String(row.agentId), clientId: row.clientId == null ? null : String(row.clientId),
  title: String(row.title), objective: String(row.objective), task: row.task == null ? null : String(row.task),
  status: row.status as SessionStatus, startingSnapshot: row.startingSnapshot == null ? null : String(row.startingSnapshot),
  latestSnapshot: row.latestSnapshot == null ? null : String(row.latestSnapshot), version: Number(row.version),
  createdAt: String(row.createdAt), updatedAt: String(row.updatedAt),
});

const sessionSelect = `SELECT workspace_id AS workspaceId,id,actor_id AS actorId,updated_by AS updatedBy,
  agent_id AS agentId,client_id AS clientId,title,objective,task,status,starting_snapshot AS startingSnapshot,
  latest_snapshot AS latestSnapshot,version,created_at AS createdAt,updated_at AS updatedAt FROM agent_sessions`;
const handoffSelect = `SELECT workspace_id AS workspaceId,id,session_id AS sessionId,actor_id AS actorId,
  updated_by AS updatedBy,status,version,data,source_refs AS sourceRefs,snapshot,created_at AS createdAt,
  updated_at AS updatedAt FROM agent_handoffs`;

function currentSnapshot(store: Store, workspaceId: string) {
  const row = store.get("SELECT coalesce(source_snapshot,commit_id) AS snapshot FROM workspaces WHERE id=?", workspaceId);
  if (!row) throw new Error("Workspace not found.");
  return row.snapshot == null ? null : String(row.snapshot);
}

function requireSession(store: Store, workspaceId: string, sessionId: string) {
  const row = store.get(`${sessionSelect} WHERE workspace_id=? AND id=?`, workspaceId, sessionId);
  if (!row) throw new Error("Session not found in this workspace.");
  return sessionFrom(row);
}

function normalizeRefs(store: Store, workspaceId: string, refs: SessionSourceRef[] = [], snapshotId: string | null): SessionSourceRef[] {
  if (!Array.isArray(refs) || refs.length > 20) throw new Error("A record may cite at most 20 source files.");
  const current = currentSnapshot(store, workspaceId);
  return refs.map((ref, index) => {
    const path = text(ref?.path, `Source ${index + 1} path`, 1024)!;
    const blob = text(ref?.blob, `Source ${index + 1} blob`, 256)!;
    if (path.includes("\0") || path.startsWith("/") || /^[a-zA-Z]:/.test(path) || path.includes("\\") ||
      path.split("/").some(part => part === ".." || part === "." || !part)) {
      throw new Error(`Source path is not a normalized workspace-relative path: ${path}`);
    }
    const suppliedSnapshot = ref.snapshot !== undefined;
    const refSnapshot = suppliedSnapshot ? snapshot(ref.snapshot, `Source ${index + 1} snapshot`) : snapshotId;
    if (suppliedSnapshot && refSnapshot !== current) throw new Error(`Source snapshot is not current for ${path}.`);
    const indexed = store.get("SELECT blob FROM file_index WHERE workspace_id=? AND path=?", workspaceId, path);
    if (!indexed || String(indexed.blob) !== blob) throw new Error(`Source reference is not present in the indexed workspace: ${path}.`);
    return { path, blob, snapshot: refSnapshot };
  });
}

function refsFromJson(value: unknown): SessionSourceRef[] {
  try { return JSON.parse(String(value)) as SessionSourceRef[]; }
  catch { throw new Error("Stored session source references are invalid."); }
}

function handoffFrom(row: Record<string, unknown>): HandoffRecord {
  return {
    workspaceId: String(row.workspaceId), id: String(row.id), sessionId: String(row.sessionId),
    actorId: String(row.actorId), updatedBy: String(row.updatedBy), status: row.status as HandoffStatus,
    version: Number(row.version), data: JSON.parse(String(row.data)) as HandoffData,
    sourceRefs: refsFromJson(row.sourceRefs), snapshot: row.snapshot == null ? null : String(row.snapshot),
    createdAt: String(row.createdAt), updatedAt: String(row.updatedAt),
  };
}

function boundedList(value: unknown, label: string, maxItems = 30): string[] {
  if (value == null) return [];
  if (!Array.isArray(value) || value.length > maxItems) throw new Error(`${label} must contain at most ${maxItems} items.`);
  return value.map((item, i) => text(item, `${label}[${i}]`, 2000)!);
}

function normalizeHandoffData(data: HandoffData): HandoffData {
  const normalized = {
    objective: text(data.objective, "Handoff objective", 4000)!,
    progress: text(data.progress, "Handoff progress", 4000, true) ?? "",
    investigated: boundedList(data.investigated, "Investigated"),
    discoveries: boundedList(data.discoveries, "Discoveries"),
    implemented: boundedList(data.implemented, "Implemented work"),
    decisions: boundedList(data.decisions, "Decisions"),
    attempted: boundedList(data.attempted, "Attempted approaches"),
    remaining: boundedList(data.remaining, "Remaining work"),
    tests: boundedList(data.tests, "Verification"),
    uncertainties: boundedList(data.uncertainties, "Uncertainties"),
    nextActions: boundedList(data.nextActions, "Next actions"),
  };
  if (JSON.stringify(normalized).length > 48_000) throw new Error("Handoff content exceeds 48 KB.");
  return normalized;
}

export function startSession(store: Store, input: {
  workspaceId: string; actorId: string; agentId?: string | null; clientId?: string | null;
  title: string; objective: string; task?: string | null; snapshot?: string | null;
}) {
  const workspaceId = text(input.workspaceId, "Workspace", 200)!;
  const actorId = text(input.actorId, "Actor", 200)!;
  const title = text(input.title, "Session title", 200)!;
  const objective = text(input.objective, "Session objective", 4000)!;
  const task = text(input.task, "Task", 1000, true);
  const agentId = text(input.agentId, "Agent", 200, true);
  const clientId = text(input.clientId, "Client", 200, true);
  const current = currentSnapshot(store, workspaceId);
  const starting = input.snapshot === undefined ? current : snapshot(input.snapshot, "Starting snapshot");
  if (input.snapshot !== undefined && starting !== current) throw new Error("Starting snapshot is not current for this workspace.");
  const now = new Date().toISOString(), id = randomUUID();
  return store.transaction(() => {
    const count = Number(store.get("SELECT count(*) AS count FROM agent_sessions WHERE workspace_id=?", workspaceId)?.count ?? 0);
    if (count >= SESSION_LIMITS.workspaceSessions) {
      throw new Error(`Workspace session limit reached (${SESSION_LIMITS.workspaceSessions}). Delete an old session to remove it and its events and handoffs, or archive it to retain it without freeing capacity.`);
    }
    store.run(`INSERT INTO agent_sessions(workspace_id,id,actor_id,updated_by,agent_id,client_id,title,objective,task,status,
      starting_snapshot,latest_snapshot,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,'active',?,?,?,?)`,
    workspaceId, id, actorId, actorId, agentId, clientId, title, objective, task, starting, starting, now, now);
    return requireSession(store, workspaceId, id);
  });
}

export function getSession(store: Store, workspaceId: string, sessionId: string) {
  return requireSession(store, workspaceId, sessionId);
}

export function listSessions(store: Store, workspaceId: string, options: { status?: SessionStatus; limit?: number; offset?: number; query?: string } = {}) {
  const limit = Math.max(1, Math.min(50, Math.trunc(options.limit ?? 20)));
  const offset = Math.max(0, Math.trunc(options.offset ?? 0));
  const status = options.status;
  if (status && !["active", "completed", "archived"].includes(status)) throw new Error("Invalid session status.");
  const rows = store.all(`${sessionSelect} WHERE workspace_id=? ${status ? "AND status=?" : ""}
    AND (? IS NULL OR instr(lower(title || ' ' || objective || ' ' || coalesce(task,'')),lower(?))>0)
    ORDER BY updated_at DESC,id LIMIT ? OFFSET ?`, workspaceId, ...(status ? [status] : []), options.query ?? null, options.query ?? null, limit, offset);
  return rows.map(sessionFrom);
}

export function listSessionEvents(store: Store, input: { workspaceId: string; sessionId: string; limit?: number; beforeId?: number; query?: string }) {
  requireSession(store, input.workspaceId, input.sessionId);
  const limit = Math.max(1, Math.min(50, Math.trunc(input.limit ?? 20)));
  const beforeId = input.beforeId == null ? Number.MAX_SAFE_INTEGER : Math.max(1, Math.trunc(input.beforeId));
  return store.all(`SELECT id,workspace_id AS workspaceId,session_id AS sessionId,actor_id AS actorId,kind,content,
    source_refs AS sourceRefs,snapshot,created_at AS createdAt FROM agent_session_events
    WHERE workspace_id=? AND session_id=? AND id<? AND (? IS NULL OR instr(lower(content),lower(?))>0) ORDER BY id DESC LIMIT ?`, input.workspaceId, input.sessionId, beforeId, input.query ?? null, input.query ?? null, limit)
    .map(row => ({ ...row, id: Number(row.id), kind: String(row.kind) as SessionEventKind,
      content: String(row.content), sourceRefs: refsFromJson(row.sourceRefs), snapshot: row.snapshot == null ? null : String(row.snapshot),
      createdAt: String(row.createdAt) } as SessionEvent));
}

export function recordSessionEvent(store: Store, input: {
  workspaceId: string; sessionId: string; actorId: string; kind: SessionEventKind; content: string;
  sourceRefs?: SessionSourceRef[]; snapshot?: string | null; expectedVersion?: number;
}) {
  if (!["discovery", "decision", "progress", "implementation", "verification", "blocker", "approach", "note"].includes(input.kind)) {
    throw new Error("Invalid session event kind.");
  }
  const content = text(input.content, "Event content", 4000)!;
  const actorId = text(input.actorId, "Actor", 200)!;
  const now = new Date().toISOString();
  return store.transaction(() => {
    const session = requireSession(store, input.workspaceId, input.sessionId);
    if (session.status !== "active") throw new Error("Only active sessions accept new events.");
    if (input.expectedVersion != null && session.version !== input.expectedVersion) throw new Error("Session changed; reload it before appending.");
    const current = currentSnapshot(store, input.workspaceId);
    const recordSnapshot = input.snapshot === undefined ? current : snapshot(input.snapshot, "Event snapshot");
    if (input.snapshot !== undefined && recordSnapshot !== current) throw new Error("Event snapshot is not current for this workspace.");
    const refs = normalizeRefs(store, input.workspaceId, input.sourceRefs, recordSnapshot);
    const count = Number(store.get("SELECT count(*) AS count FROM agent_session_events WHERE workspace_id=? AND session_id=?",
      input.workspaceId, input.sessionId)?.count ?? 0);
    const workspaceCount = Number(store.get("SELECT count(*) AS count FROM agent_session_events WHERE workspace_id=?",
      input.workspaceId)?.count ?? 0);
    if (count >= SESSION_LIMITS.eventsPerSession || workspaceCount >= SESSION_LIMITS.workspaceEvents) {
      throw new Error(`Session event limit reached (${SESSION_LIMITS.eventsPerSession} per session; ${SESSION_LIMITS.workspaceEvents} per workspace). Delete an old session to remove its events and free event capacity; deleting individual handoffs only frees handoff capacity.`);
    }
    const result = store.run(`INSERT INTO agent_session_events(workspace_id,session_id,actor_id,kind,content,source_refs,snapshot,created_at)
      VALUES(?,?,?,?,?,?,?,?)`, input.workspaceId, input.sessionId, actorId, input.kind, content, JSON.stringify(refs), recordSnapshot, now);
    const update = store.run(`UPDATE agent_sessions SET updated_by=?,latest_snapshot=?,version=version+1,updated_at=?
      WHERE workspace_id=? AND id=? AND version=?`, actorId, recordSnapshot, now, input.workspaceId, input.sessionId, session.version);
    if (Number(update.changes) !== 1) throw new Error("Session changed; reload it before appending.");
    return listSessionEvents(store, { workspaceId: input.workspaceId, sessionId: input.sessionId, limit: 1, beforeId: Number(result.lastInsertRowid) + 1 })[0];
  });
}

export function updateSession(store: Store, input: {
  workspaceId: string; sessionId: string; actorId: string; expectedVersion: number;
  title?: string; objective?: string; task?: string | null; status?: SessionStatus;
}) {
  const actorId = text(input.actorId, "Actor", 200)!;
  const session = requireSession(store, input.workspaceId, input.sessionId);
  if (session.version !== input.expectedVersion) throw new Error("Session changed; reload it before updating.");
  const title = input.title == null ? session.title : text(input.title, "Session title", 200)!;
  const objective = input.objective == null ? session.objective : text(input.objective, "Session objective", 4000)!;
  const task = input.task === undefined ? session.task : text(input.task, "Task", 1000, true);
  const status = input.status ?? session.status;
  if (!(["active", "completed", "archived"] as string[]).includes(status)) throw new Error("Invalid session status.");
  if (session.status === "archived" && status !== "archived") throw new Error("Archived sessions cannot be reopened.");
  const now = new Date().toISOString();
  const result = store.run(`UPDATE agent_sessions SET updated_by=?,title=?,objective=?,task=?,status=?,version=version+1,updated_at=?
    WHERE workspace_id=? AND id=? AND version=?`, actorId, title, objective, task, status, now,
  input.workspaceId, input.sessionId, input.expectedVersion);
  if (Number(result.changes) !== 1) throw new Error("Session changed; reload it before updating.");
  return requireSession(store, input.workspaceId, input.sessionId);
}

export function createHandoff(store: Store, input: {
  workspaceId: string; sessionId: string; actorId: string; data: HandoffData;
  sourceRefs?: SessionSourceRef[]; snapshot?: string | null;
}) {
  const actorId = text(input.actorId, "Actor", 200)!;
  const data = normalizeHandoffData(input.data);
  const now = new Date().toISOString(), id = randomUUID();
  return store.transaction(() => {
    const session = requireSession(store, input.workspaceId, input.sessionId);
    const workspaceCount = Number(store.get("SELECT count(*) AS count FROM agent_handoffs WHERE workspace_id=?",
      input.workspaceId)?.count ?? 0);
    if (workspaceCount >= SESSION_LIMITS.workspaceHandoffs) {
      throw new Error(`Workspace handoff limit reached (${SESSION_LIMITS.workspaceHandoffs}). Delete individual handoffs, or delete a whole session to also remove its events and handoffs.`);
    }
    const handoffCount = Number(store.get("SELECT count(*) AS count FROM agent_handoffs WHERE workspace_id=? AND session_id=?",
      input.workspaceId, input.sessionId)?.count ?? 0);
    if (handoffCount >= SESSION_LIMITS.handoffsPerSession) {
      throw new Error(`Session handoff limit reached (${SESSION_LIMITS.handoffsPerSession}). Delete an individual handoff, or delete the session to remove all of its events and handoffs.`);
    }
    const current = currentSnapshot(store, input.workspaceId);
    const sourceSnapshot = input.snapshot === undefined ? current : snapshot(input.snapshot, "Handoff snapshot");
    if (input.snapshot !== undefined && sourceSnapshot !== current) throw new Error("Handoff snapshot is not current for this workspace.");
    const refs = normalizeRefs(store, input.workspaceId, input.sourceRefs, sourceSnapshot);
    store.run(`INSERT INTO agent_handoffs(workspace_id,id,session_id,actor_id,updated_by,status,data,source_refs,snapshot,created_at,updated_at)
      VALUES(?,?,?,?,?,'open',?,?,?,?,?)`, input.workspaceId, id, input.sessionId, actorId, actorId,
    JSON.stringify(data), JSON.stringify(refs), sourceSnapshot, now, now);
    store.run(`INSERT INTO agent_handoff_revisions(workspace_id,handoff_id,version,actor_id,status,data,created_at)
      VALUES(?,?,1,?,'open',?,?)`, input.workspaceId, id, actorId, JSON.stringify(data), now);
    store.run(`UPDATE agent_sessions SET updated_by=?,latest_snapshot=?,version=version+1,updated_at=?
      WHERE workspace_id=? AND id=? AND version=?`, actorId, sourceSnapshot, now, input.workspaceId, input.sessionId, session.version);
    return getHandoff(store, input.workspaceId, id);
  });
}

export function getHandoff(store: Store, workspaceId: string, handoffId: string) {
  const row = store.get(`${handoffSelect} WHERE workspace_id=? AND id=?`, workspaceId, handoffId);
  if (!row) throw new Error("Handoff not found in this workspace.");
  const handoff = handoffFrom(row);
  return { ...handoff, freshness: freshness(store, workspaceId, handoff.snapshot, handoff.sourceRefs) };
}

export function listHandoffs(store: Store, workspaceId: string, options: {
  sessionId?: string; status?: HandoffStatus; query?: string; limit?: number; offset?: number;
} = {}) {
  const limit = Math.max(1, Math.min(50, Math.trunc(options.limit ?? 20)));
  const offset = Math.max(0, Math.trunc(options.offset ?? 0));
  const status = options.status;
  if (status && !["open", "resumed", "completed", "archived"].includes(status)) throw new Error("Invalid handoff status.");
  const query = text(options.query, "Handoff search", 120, true);
  const where = ["h.workspace_id=?"], args: (string | number)[] = [workspaceId];
  if (options.sessionId) { where.push("h.session_id=?"); args.push(options.sessionId); }
  if (status) { where.push("h.status=?"); args.push(status); }
  if (query) {
    const pattern = `%${query.replace(/[\\%_]/g, "\\$&")}%`;
    where.push("(s.title LIKE ? ESCAPE '\\' COLLATE NOCASE OR json_extract(h.data,'$.objective') LIKE ? ESCAPE '\\' COLLATE NOCASE)");
    args.push(pattern, pattern);
  }
  args.push(limit, offset);
  const rows = store.all(`SELECT h.workspace_id AS workspaceId,h.id,h.session_id AS sessionId,h.actor_id AS actorId,
    h.updated_by AS updatedBy,h.status,h.version,json_extract(h.data,'$.objective') AS objective,
    json_extract(h.data,'$.progress') AS progress,h.snapshot,h.created_at AS createdAt,h.updated_at AS updatedAt,
    s.title FROM agent_handoffs h JOIN agent_sessions s ON s.workspace_id=h.workspace_id AND s.id=h.session_id
    WHERE ${where.join(" AND ")} ORDER BY h.updated_at DESC,h.id LIMIT ? OFFSET ?`, ...args);
  return rows.map(row => ({
    workspaceId: String(row.workspaceId), id: String(row.id), sessionId: String(row.sessionId),
    actorId: String(row.actorId), updatedBy: String(row.updatedBy), status: row.status as HandoffStatus,
    version: Number(row.version), data: { objective: String(row.objective ?? ""), progress: String(row.progress ?? "") },
    title: String(row.title),
    snapshot: row.snapshot == null ? null : String(row.snapshot), createdAt: String(row.createdAt), updatedAt: String(row.updatedAt),
  } as HandoffSummary));
}

export function updateHandoff(store: Store, input: {
  workspaceId: string; handoffId: string; actorId: string; expectedVersion: number;
  status: HandoffStatus; data?: HandoffData;
}) {
  const actorId = text(input.actorId, "Actor", 200)!;
  return store.transaction(() => {
    const handoff = getHandoff(store, input.workspaceId, input.handoffId);
    if (handoff.version !== input.expectedVersion) throw new Error("Handoff changed; reload it before updating.");
    if (handoff.version >= SESSION_LIMITS.revisionsPerHandoff) {
      throw new Error("Handoff revision limit reached. Save a new handoff or delete the old record when it is no longer needed.");
    }
    if (!(["open", "resumed", "completed", "archived"] as string[]).includes(input.status)) throw new Error("Invalid handoff status.");
    if (handoff.status === "archived" && input.status !== "archived") throw new Error("Archived handoffs cannot be reopened.");
    const data = input.data ? normalizeHandoffData(input.data) : handoff.data;
    const now = new Date().toISOString(), nextVersion = handoff.version + 1;
    const result = store.run(`UPDATE agent_handoffs SET updated_by=?,status=?,data=?,version=?,updated_at=?
      WHERE workspace_id=? AND id=? AND version=?`, actorId, input.status, JSON.stringify(data), nextVersion, now,
    input.workspaceId, input.handoffId, input.expectedVersion);
    if (Number(result.changes) !== 1) throw new Error("Handoff changed; reload it before updating.");
    store.run(`INSERT INTO agent_handoff_revisions(workspace_id,handoff_id,version,actor_id,status,data,created_at)
      VALUES(?,?,?,?,?,?,?)`, input.workspaceId, input.handoffId, nextVersion, actorId, input.status, JSON.stringify(data), now);
    return getHandoff(store, input.workspaceId, input.handoffId);
  });
}

export function listHandoffHistory(store: Store, workspaceId: string, handoffId: string) {
  if (!store.get("SELECT 1 FROM agent_handoffs WHERE workspace_id=? AND id=?", workspaceId, handoffId)) {
    throw new Error("Handoff not found in this workspace.");
  }
  return store.all(`SELECT version,actor_id AS actorId,status,data,created_at AS createdAt FROM agent_handoff_revisions
    WHERE workspace_id=? AND handoff_id=? ORDER BY version`, workspaceId, handoffId).map(row => ({
    version: Number(row.version), actorId: String(row.actorId), status: String(row.status) as HandoffStatus,
    data: JSON.parse(String(row.data)) as HandoffData, createdAt: String(row.createdAt),
  }));
}

export function deleteHandoff(store: Store, input: { workspaceId: string; handoffId: string; actorId: string }) {
  text(input.actorId, "Actor", 200)!;
  const result = store.run("DELETE FROM agent_handoffs WHERE workspace_id=? AND id=?", input.workspaceId, input.handoffId);
  if (Number(result.changes) !== 1) throw new Error("Handoff not found in this workspace.");
  return true;
}

export function getSessionFreshness(store: Store, workspaceId: string, sessionId: string): SessionFreshness {
  requireSession(store, workspaceId, sessionId);
  const rows = store.all(`SELECT source_refs FROM agent_session_events WHERE workspace_id=? AND session_id=?`, workspaceId, sessionId);
  const refs = rows.flatMap(row => refsFromJson(row.source_refs));
  const latest = store.get("SELECT latest_snapshot FROM agent_sessions WHERE workspace_id=? AND id=?", workspaceId, sessionId);
  return freshness(store, workspaceId, latest?.latest_snapshot == null ? null : String(latest.latest_snapshot), refs);
}

function freshness(store: Store, workspaceId: string, basedOn: string | null, refs: SessionSourceRef[]): SessionFreshness {
  const current = currentSnapshot(store, workspaceId);
  const unique = new Map(refs.map(ref => [`${ref.path}\0${ref.blob}`, ref]));
  const actualByPath = new Map<string, string>();
  const paths = [...new Set([...unique.values()].map(ref => ref.path))];
  for (let index = 0; index < paths.length; index += 200) {
    const batch = paths.slice(index, index + 200);
    const rows = store.all(`SELECT path,blob FROM file_index WHERE workspace_id=? AND path IN (${batch.map(() => "?").join(",")})`, workspaceId, ...batch);
    for (const row of rows) actualByPath.set(String(row.path), String(row.blob));
  }
  const staleRefs = [...unique.values()].flatMap(ref => {
    const actualBlob = actualByPath.get(ref.path) ?? null;
    return actualBlob !== ref.blob ? [{ path: ref.path, expectedBlob: ref.blob, actualBlob }] : [];
  });
  const snapshotStatus: SessionFreshness["snapshotStatus"] = current === null ? "unknown" : basedOn === current ? "current" : "changed";
  return { snapshot: current, snapshotStatus, snapshotChanged: snapshotStatus === "changed", checkedRefs: unique.size,
    staleRefCount: staleRefs.length, truncated: staleRefs.length > 100, staleRefs: staleRefs.slice(0, 100) };
}

export function deleteSession(store: Store, input: { workspaceId: string; sessionId: string; actorId: string }) {
  text(input.actorId, "Actor", 200)!;
  const result = store.run("DELETE FROM agent_sessions WHERE workspace_id=? AND id=?", input.workspaceId, input.sessionId);
  if (Number(result.changes) !== 1) throw new Error("Session not found in this workspace.");
  return true;
}
