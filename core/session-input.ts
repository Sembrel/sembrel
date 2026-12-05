import { z } from "zod";
import type { Store } from "./store.ts";
import { getHandoff, getSession, getSessionFreshness, listHandoffs, listSessionEvents, listSessions } from "./sessions.ts";

const id = z.string().trim().min(1).max(200);
const version = z.number().int().positive();
const paths = z.array(z.string().min(1).max(1024)).max(20).optional();
const notes = z.array(z.string().max(1000)).max(10).default([]);
const handoffData = z.object({
  progress: z.string().max(2000), investigated: notes, discoveries: notes, implemented: notes, decisions: notes, attempted: notes,
  remaining: notes, tests: notes, uncertainties: notes, nextActions: notes,
});
const snapshot = z.string().min(1).max(128).optional();
export const handoffStatus = z.enum(["open", "resumed", "completed", "archived"]);
export const sessionStatus = z.enum(["active", "completed", "archived"]);
export const sessionReadInput = z.object({
  sessionId: id.optional(), handoffId: id.optional(), handoffStatus: handoffStatus.optional(), status: sessionStatus.optional(),
  limit: z.number().int().min(1).max(10).default(5), offset: z.number().int().min(0).max(10_000).default(0),
  beforeId: version.optional(), query: z.string().trim().max(120).optional(),
});

export const sessionWriteInput = z.discriminatedUnion("operation", [
  z.object({ operation: z.literal("start"), title: z.string().max(200), objective: z.string().max(2000), task: z.string().max(1024).optional() }),
  z.object({ operation: z.literal("record"), sessionId: id, kind: z.enum(["discovery", "decision", "progress", "implementation", "verification", "blocker", "approach", "note"]),
    content: z.string().max(4000), paths, snapshot }),
  z.object({ operation: z.literal("save-handoff"), sessionId: id, paths, snapshot, data: handoffData }),
  z.object({ operation: z.literal("update-handoff"), handoffId: id, status: handoffStatus, expectedVersion: version,
    data: handoffData.optional() }),
  z.object({ operation: z.literal("update-session"), sessionId: id, status: sessionStatus, expectedVersion: version }),
]);

export function sessionContext(store: Store, workspace: string, input: z.output<typeof sessionReadInput>) {
  return store.transaction(() => {
    const { sessionId, handoffId, limit, offset } = input;
    const basis = "unverified session content; verify claims against current source";
    if (handoffId) return { basis, handoff: getHandoff(store, workspace, handoffId) };
    const handoffs = listHandoffs(store, workspace, { sessionId, status: input.handoffStatus, query: input.query, limit, offset }).map(item => ({
      id: item.id, title: item.title, sessionId: item.sessionId, status: item.status, updatedAt: item.updatedAt,
      version: item.version, objective: item.data.objective,
    }));
    if (sessionId) {
      const freshness = getSessionFreshness(store, workspace, sessionId);
      return { basis, handoffs, session: getSession(store, workspace, sessionId),
        events: listSessionEvents(store, { workspaceId: workspace, sessionId, limit, beforeId: input.beforeId, query: input.query }),
        freshness: { ...freshness, staleRefs: freshness.staleRefs.slice(0, 20), truncated: freshness.staleRefCount > 20 } };
    }
    return { basis, handoffs, sessions: listSessions(store, workspace, { status: input.status, limit, offset, query: input.query }) };
  }, false);
}
