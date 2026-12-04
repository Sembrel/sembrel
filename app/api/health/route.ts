import { configProblems, mode } from "../../../core/config.ts";
import { migrations } from "../../../core/migrations.ts";
import { withStore } from "../../../core/store.ts";

/** Liveness and readiness for load balancers. Reports no secrets, paths, or tenant data. */
export function GET() {
  const checks: Record<string, { ok: boolean; detail?: string }> = {};
  try {
    const { schema, worker } = withStore(store => ({
      schema: Number(store.get("PRAGMA user_version")?.user_version),
      worker: store.get("SELECT at FROM worker_heartbeats WHERE name='github'"),
    }));
    checks.database = { ok: schema === migrations.length, detail: `schema ${schema}/${migrations.length}` };
    const age = worker ? Date.now() - Number(worker.at) : null;
    checks.worker = { ok: age !== null && age < 60_000, detail: age === null ? "not reporting" : `last seen ${Math.round(age / 1000)}s ago` };
  } catch {
    checks.database = { ok: false, detail: "unavailable" };
  }
  const problems = configProblems();
  checks.configuration = { ok: problems.length === 0, detail: problems.length ? `${problems.length} problem(s); run npm run doctor` : "valid" };
  // Web readiness is separate from worker health. Deployment checks must inspect checks.worker for GitHub sync.
  const ready = checks.database.ok && checks.configuration.ok;
  return Response.json({ status: ready ? "ok" : "degraded", mode: mode(), checks },
    { status: ready ? 200 : 503, headers: { "Cache-Control": "no-store" } });
}
