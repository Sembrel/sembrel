import { analyzerVersion } from "./code-analysis.ts";
import type { Store } from "./store.ts";

export function intelligenceRevision(store: Store, workspace: string) {
  const row = store.get("SELECT id,revision_id FROM sync_runs WHERE workspace_id=? ORDER BY id DESC LIMIT 1", workspace);
  return { id: Number(row?.id ?? 0), source: row?.revision_id ?? null };
}

export function intelligenceState(store: Store, workspace: string, includeOverview = true) {
  const revision = intelligenceRevision(store, workspace);
  const job = store.get(includeOverview
    ? "SELECT revision,analyzer,status,phase,compact,standard FROM intel_jobs WHERE workspace_id=?"
    : "SELECT revision,analyzer,status,phase FROM intel_jobs WHERE workspace_id=?", workspace);
  const current = job?.revision === revision.id && job.analyzer === analyzerVersion;
  const status = !revision.id ? "unsupported" : current || job?.status === "paused" ? String(job?.status) : "queued";
  return {
    sourceRevision: revision.source, revision: revision.id, status,
    phase: current ? String(job?.phase) : "analysis",
    freshness: status === "unsupported" ? "unsupported" : current ? status === "ready" ? "current" : "partial" : job ? "stale" : "pending",
    ...(includeOverview && current && status === "ready" ? { compact: String(job.compact), standard: String(job.standard) } : {}),
  };
}

export function controlIntelligence(store: Store, workspace: string, operation: "pause" | "resume" | "cancel" | "retry") {
  return store.transaction(() => {
    const current = intelligenceState(store, workspace, false);
    if (current.status === "ready" || current.status === "unsupported") return { status: current.status };
    const status = operation === "pause" ? "paused" : operation === "cancel" ? "cancelled" : "queued";
    store.run(`INSERT INTO intel_jobs(workspace_id,revision,analyzer,status,phase,updated_at) VALUES (?,?,?,?,'analysis',?)
      ON CONFLICT(workspace_id) DO UPDATE SET status=excluded.status,owner=NULL,lease_until=0,failures=0,updated_at=excluded.updated_at,
      phase=CASE WHEN revision=excluded.revision AND analyzer=excluded.analyzer THEN phase ELSE 'analysis' END,
      synthesis_stage=CASE WHEN revision=excluded.revision AND analyzer=excluded.analyzer THEN synthesis_stage ELSE 0 END,
      parse_after=CASE WHEN revision=excluded.revision AND analyzer=excluded.analyzer THEN parse_after ELSE '' END,
      revision=excluded.revision,analyzer=excluded.analyzer`, workspace, current.revision, analyzerVersion, status, Date.now());
    return { status };
  });
}
