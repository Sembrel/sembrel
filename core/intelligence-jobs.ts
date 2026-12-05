import { randomUUID } from "node:crypto";
import { analyzerVersion } from "./code-analysis.ts";
import { Intelligence, refreshIntelligence } from "./intelligence.ts";
import { features, invariants, patterns, projectOverview } from "./intelligence-synthesis.ts";
import { intelligenceRevision } from "./intelligence-state.ts";
import type { Store } from "./store.ts";

const leaseMs = 120_000;
const maxFailures = 3;
const synthesisStages = [features, patterns, invariants];
class Superseded extends Error {}

function budgetValue(name: string, fallback: number, maximum: number) {
  const value = Number(process.env[name]);
  return Number.isInteger(value) && value > 0 ? Math.min(value, maximum) : fallback;
}

/** Select only published repositories. Work resumes from persisted file and link checkpoints. */
export function nextIntelligenceWorkspace(store: Store) {
  return store.get(`SELECT w.id FROM workspaces w LEFT JOIN intel_jobs j ON j.workspace_id=w.id
    WHERE w.staging=0 AND EXISTS (SELECT 1 FROM sync_runs WHERE workspace_id=w.id)
      AND coalesce(j.status,'queued')<>'paused'
      AND (j.owner IS NULL OR j.lease_until<=?)
      AND (j.revision IS NULL OR j.analyzer<>? OR j.revision<>(SELECT max(id) FROM sync_runs WHERE workspace_id=w.id)
        OR (j.status IN ('running','queued') AND j.updated_at<=?))
    ORDER BY coalesce(j.updated_at,0),w.id LIMIT 1`, Date.now(), analyzerVersion, Date.now())?.id as string | undefined;
}

export function runIntelligenceStep(store: Store, workspace: string, limits?: Omit<NonNullable<Parameters<typeof refreshIntelligence>[2]>, "check" | "phase" | "after">) {
  const owner = randomUUID();
  const claim = store.transaction(() => {
    const { id: revision } = intelligenceRevision(store, workspace);
    const job = store.get("SELECT revision,analyzer,status,phase,owner,lease_until,failures,updated_at,synthesis_stage,parse_after FROM intel_jobs WHERE workspace_id=?", workspace);
    const current = job?.revision === revision && job.analyzer === analyzerVersion;
    if (job?.status === "paused" || (job?.owner && Number(job.lease_until) > Date.now())) return;
    if (current && (["ready", "cancelled", "failed"].includes(String(job.status)) || Number(job.updated_at) > Date.now())) return;
    const phase = current ? String(job.phase) : "analysis";
    const synthesisStage = current ? Number(job.synthesis_stage) : 0;
    const after = current ? String(job.parse_after) : "";
    store.run(`INSERT INTO intel_jobs(workspace_id,revision,analyzer,status,phase,owner,lease_until,failures,updated_at,synthesis_stage,parse_after)
      VALUES (?,?,?,'running',?,?,?,?,?,?,?) ON CONFLICT(workspace_id) DO UPDATE SET revision=excluded.revision,
      analyzer=excluded.analyzer,status='running',phase=excluded.phase,owner=excluded.owner,lease_until=excluded.lease_until,
      failures=excluded.failures,updated_at=excluded.updated_at,synthesis_stage=excluded.synthesis_stage,parse_after=excluded.parse_after,compact=NULL,standard=NULL`,
    workspace, revision, analyzerVersion, phase, owner, Date.now() + leaseMs, current ? Number(job.failures) : 0, Date.now(), synthesisStage, after);
    return { revision, phase, synthesisStage, after };
  });
  if (!claim) return;
  const check = () => {
    if (intelligenceRevision(store, workspace).id !== claim.revision ||
      !store.get("SELECT 1 FROM intel_jobs WHERE workspace_id=? AND owner=?", workspace, owner)) throw new Superseded();
  };
  try {
    const budget = limits ?? { files: budgetValue("SEMBREL_INTEL_FILES", 256, 2_000), links: budgetValue("SEMBREL_INTEL_LINKS", 256, 2_000),
      ms: budgetValue("SEMBREL_INTEL_SLICE_MS", 750, 10_000) };
    if (claim.phase !== "synthesis") {
      const result = refreshIntelligence(store, workspace, { ...budget, phase: claim.phase === "linking" ? "linking" : "analysis", after: claim.after, check });
      const phase = result.pending ? "analysis" : result.linking ? "linking" : "synthesis";
      store.transaction(() => {
        check();
        if (phase === "synthesis") store.run("UPDATE intel_state SET generation=generation+1 WHERE workspace_id=?", workspace);
        store.run("UPDATE intel_jobs SET phase=?,parse_after=?,owner=NULL,lease_until=0,failures=0,updated_at=? WHERE workspace_id=?", phase, result.analyzed.at(-1) ?? claim.after, Date.now(), workspace);
      });
      return result;
    }
    const intel = new Intelligence(store, workspace, save => store.transaction(() => { check(); save(); }));
    const synthesize = synthesisStages[claim.synthesisStage];
    if (synthesize) {
      synthesize(intel);
      store.transaction(() => {
        check();
        store.run("UPDATE intel_jobs SET synthesis_stage=synthesis_stage+1,owner=NULL,lease_until=0,failures=0,updated_at=? WHERE workspace_id=?",
          Date.now(), workspace);
      });
      return;
    }
    const standard = JSON.stringify(projectOverview(intel, "standard"));
    const compact = JSON.stringify(projectOverview(intel, "compact"));
    store.transaction(() => {
      check();
      store.run("UPDATE intel_jobs SET status='ready',compact=?,standard=?,owner=NULL,lease_until=0,updated_at=? WHERE workspace_id=?",
        compact, standard, Date.now(), workspace);
    });
  } catch (error) {
    if (error instanceof Superseded) {
      store.run("UPDATE intel_jobs SET owner=NULL,lease_until=0 WHERE workspace_id=? AND owner=?", workspace, owner);
      return;
    }
    store.run(`UPDATE intel_jobs SET failures=failures+1,status=CASE WHEN failures+1>=? THEN 'failed' ELSE 'queued' END,
      owner=NULL,lease_until=0,updated_at=?+1000*(failures+1) WHERE workspace_id=? AND owner=?`, maxFailures, Date.now(), workspace, owner);
    throw error;
  }
}
