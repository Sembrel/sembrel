import type { Store } from "./store.ts";

/** Onboarding milestones per repository. Recorded once, at the first occurrence. */
export const milestoneNames = ["analysis.completed", "agent.first_request", "agent.first_context", "knowledge.first_verified",
  "enrichment.started", "verification.first_result"] as const;
export type Milestone = (typeof milestoneNames)[number];

export function reach(store: Store, workspace: string, name: Milestone, detail?: string) {
  store.run("INSERT OR IGNORE INTO milestones VALUES (?,?,?,?)", workspace, name, Date.now(), detail?.slice(0, 300) ?? null);
}

export function milestones(store: Store, workspace: string) {
  return Object.fromEntries(store.all("SELECT name, at, detail FROM milestones WHERE workspace_id=?", workspace)
    .map(row => [String(row.name), { at: Number(row.at), detail: row.detail === null ? null : String(row.detail) }])) as
    Partial<Record<Milestone, { at: number; detail: string | null }>>;
}
