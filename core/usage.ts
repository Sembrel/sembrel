import { setting } from "./env.ts";
import { mode } from "./config.ts";
import type { Store } from "./store.ts";

/**
 * Metered activity. Daily limits are entitlements: defaults come from the environment and can be overridden per
 * workspace in the entitlements table, which a future billing system can own without changing enforcement.
 */
export const metrics = {
  "repositories": { label: "Repositories", unit: "repositories", daily: false, hosted: 10 },
  "analysis.files": { label: "Files analyzed", unit: "files", daily: true, hosted: 50_000 },
  "sync.runs": { label: "Repository syncs", unit: "syncs", daily: true, hosted: 300 },
  "agent.requests": { label: "Agent requests", unit: "requests", daily: true, hosted: 5_000 },
  "semantic.micros": { label: "Model spend (estimated)", unit: "micro-dollars", daily: true, hosted: 250_000 },
} as const;
export type Metric = keyof typeof metrics;

export class QuotaError extends Error {}

const today = () => new Date().toISOString().slice(0, 10);

export function limitFor(store: Store, team: string, metric: Metric): number | null {
  const override = store.get("SELECT daily_limit FROM entitlements WHERE team_id=? AND metric=?", team, metric);
  if (override) return override.daily_limit === null ? null : Number(override.daily_limit);
  const env = setting(`LIMIT_${metric.replace(".", "_").toUpperCase()}`);
  if (env !== undefined && /^\d+$/.test(env)) return Number(env);
  return mode() === "hosted" ? metrics[metric].hosted : null;
}

export function used(store: Store, team: string, metric: Metric) {
  if (metric === "repositories") return Number(store.get("SELECT COUNT(*) AS total FROM workspaces WHERE team_id=? AND demo=0", team)?.total ?? 0);
  return Number(store.get("SELECT quantity FROM usage_events WHERE team_id=? AND metric=? AND day=?", team, metric, today())?.quantity ?? 0);
}

/** Throws before work starts when the request would exceed the workspace's limit. */
export function ensureQuota(store: Store, team: string, metric: Metric, quantity = 1) {
  const limit = limitFor(store, team, metric);
  if (limit !== null && used(store, team, metric) + quantity > limit) {
    const { label, daily } = metrics[metric];
    throw new QuotaError(`${label} limit reached (${limit}${daily ? " per UTC day" : ""}). Ask the operator to raise it or try again tomorrow.`);
  }
}

export function record(store: Store, team: string | null, metric: Exclude<Metric, "repositories">, quantity = 1) {
  if (!team || quantity <= 0) return;
  store.run(`INSERT INTO usage_events VALUES (?,?,?,?) ON CONFLICT(team_id, metric, day)
    DO UPDATE SET quantity=quantity+excluded.quantity`, team, metric, today(), Math.round(quantity));
}

export function teamOf(store: Store, workspace: string) {
  const team = store.get("SELECT team_id FROM workspaces WHERE id=?", workspace)?.team_id;
  return team ? String(team) : null;
}

export function usageSummary(store: Store, team: string) {
  const storage = store.get(`SELECT
    (SELECT COUNT(*) FROM entities e JOIN workspaces w ON w.id=e.workspace_id WHERE w.team_id=?) AS entities,
    (SELECT COUNT(*) FROM revisions r JOIN workspaces w ON w.id=r.workspace_id WHERE w.team_id=?) AS revisions,
    (SELECT COALESCE(SUM(LENGTH(f.data)),0) FROM file_index f JOIN workspaces w ON w.id=f.workspace_id WHERE w.team_id=?) AS indexBytes`,
  team, team, team);
  return {
    day: today(),
    metrics: (Object.keys(metrics) as Metric[]).map(metric => ({ metric, ...metrics[metric], used: used(store, team, metric), limit: limitFor(store, team, metric) })),
    storage: { entities: Number(storage?.entities ?? 0), revisions: Number(storage?.revisions ?? 0), indexBytes: Number(storage?.indexBytes ?? 0) },
  };
}
