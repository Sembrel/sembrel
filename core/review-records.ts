import type { Store } from "./store.ts";
import type { Source } from "./model.ts";

export const reviewKinds = ["capture", "update", "interpretation"] as const;
export type ReviewKind = typeof reviewKinds[number];
export type ReviewValues = Record<string, string>;

export interface ReviewRecord {
  version: number;
  original: ReviewValues;
  reviewed: ReviewValues;
  originalSources: Source[];
  sources: Source[];
  reviewer: string;
  delegated: boolean;
  updatedAt: number;
  outcome: "accepted" | "dismissed" | null;
  resultId: string | null;
}

export function reviewRecord(store: Store, workspace: string, kind: ReviewKind, id: string): ReviewRecord | null {
  const row = store.get("SELECT version, original, reviewed, sources, original_sources AS originalSources, reviewer, updated_at AS updatedAt, outcome, delegated_grant IS NOT NULL AS delegated, result_id AS resultId FROM proposal_reviews WHERE workspace_id=? AND kind=? AND proposal_id=?",
    workspace, kind, id);
  return row ? { ...row, delegated: Boolean(row.delegated), original: JSON.parse(String(row.original)), reviewed: JSON.parse(String(row.reviewed)),
    originalSources: JSON.parse(String(row.originalSources)), sources: JSON.parse(String(row.sources)) } as ReviewRecord : null;
}

export function activeEnrichmentRun(store: Store, workspace: string, actor: string | null) {
  return actor ? store.get("SELECT id FROM enrichment_runs WHERE workspace_id=? AND status='open' AND created_by=? ORDER BY created_at DESC LIMIT 1",
    workspace, actor.slice(0, 160))?.id ?? null : null;
}

export function requireDraftReview(store: Store, workspace: string, kind: ReviewKind, id: string) {
  const record = reviewRecord(store, workspace, kind, id);
  if (record && !record.outcome) throw new Error("This proposal has a saved draft. Open it in Change review to decide.");
}

export function pendingReviewCounts(store: Store, workspace: string, asOf = Date.now()) {
  const row = store.get(`SELECT
    (SELECT count(*) FROM proposals WHERE workspace_id=? AND status='pending' AND origin='repository') AS repository,
    (SELECT count(*) FROM proposals WHERE workspace_id=? AND status='pending' AND origin='agent') +
    (SELECT count(*) FROM capture_proposals WHERE workspace_id=? AND status='pending') AS agent,
    (SELECT count(*) FROM semantic_claims WHERE workspace_id=? AND state='pending' AND origin='agent') AS agentInterpretations,
    (SELECT count(*) FROM semantic_claims WHERE workspace_id=? AND state='pending' AND origin='provider') AS provider,
    (SELECT count(*) FROM proposals WHERE workspace_id=? AND status='pending' AND deferred_until>?) AS deferred`,
    workspace, workspace, workspace, workspace, workspace, workspace, asOf)!;
  const repository = Number(row.repository), agent = Number(row.agent) + Number(row.agentInterpretations), provider = Number(row.provider), deferred = Number(row.deferred);
  return { repository, agent, provider, deferred, total: repository + agent + provider };
}
