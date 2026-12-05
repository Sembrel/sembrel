import { setTimeout as wait } from "node:timers/promises";
import { parentPort, workerData } from "node:worker_threads";
import { nextIntelligenceWorkspace, runIntelligenceStep } from "../core/intelligence-jobs.ts";
import { withStore } from "../core/store.ts";

const database = workerData as string;
let running = true;
parentPort?.once("message", () => { running = false; });
while (running) {
  try {
    const workspace = withStore(store => {
      // Let structural publication finish before taking another analysis slice.
      if (store.get(`SELECT 1 FROM index_jobs WHERE status IN ('queued','running')
        UNION ALL SELECT 1 FROM github_jobs WHERE status='running' LIMIT 1`)) return undefined;
      return nextIntelligenceWorkspace(store);
    }, database);
    if (workspace) withStore(store => runIntelligenceStep(store, workspace), database);
    await wait(workspace ? 30 : 750);
  } catch (error) {
    const busy = error instanceof Error && /database is (?:locked|busy)/i.test(error.message);
    console.warn(busy ? "Intelligence worker: database busy; retrying." : "Intelligence worker: analysis slice failed; see job status.");
    await wait(1_500);
  }
}
