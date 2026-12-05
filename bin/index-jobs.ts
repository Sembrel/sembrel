import { setTimeout as wait } from "node:timers/promises";
import { Worker } from "node:worker_threads";
import { freemem } from "node:os";
import { mode } from "../core/config.ts";
import { runSemanticWork } from "../core/embeddings.ts";
import { runNextIndex } from "../core/index-engine.ts";
import { indexHardware, indexHeartbeat } from "../core/index-jobs.ts";
import { databasePath, withStore } from "../core/store.ts";

if (mode() !== "local") throw new Error("The local indexing worker cannot run in hosted mode.");
const database = databasePath();
withStore(store => store.get("PRAGMA journal_mode=WAL"), database);
const heartbeat = () => withStore(store => store.run(`INSERT INTO worker_heartbeats(name,at) VALUES (?,?)
  ON CONFLICT(name) DO UPDATE SET at=excluded.at`, indexHeartbeat, Date.now()), database);
function pulse() {
  try { heartbeat(); } catch (error) { console.warn("Indexing heartbeat:", (error as Error).message); }
}
pulse();
const timer = setInterval(pulse, 2500);
let running = true;
process.once("SIGINT", () => { running = false; });
process.once("SIGTERM", () => { running = false; });
const maxSlots = indexHardware().jobSlots;
// Structural indexing always comes first; optional semantic work runs in short passes only while no index job is queued
// or running, and stops at the next batch when one arrives.
const structuralIdle = () => withStore(store => !store.get(`SELECT 1 FROM index_jobs WHERE github_job_id IS NULL AND status IN ('queued','running')
  UNION ALL SELECT 1 FROM github_jobs WHERE status='running' LIMIT 1`), database);
async function work(slot: number) {
  while (running) {
    try {
      const slots = freemem() >= 3 * 1024 ** 3 ? maxSlots : 1;
      if (await runNextIndex(database, slots)) continue;
      if (slot === 0 && structuralIdle() && await runSemanticWork(database, 4_000, () => running && structuralIdle())) continue;
      await wait(500);
    } catch (error) {
      console.warn("Local indexing:", (error as Error).message);
      await wait(1500);
    }
  }
}
const intelligence = new Worker(new URL("./intelligence-worker.ts", import.meta.url), { workerData: database });
intelligence.on("error", error => { console.warn("Intelligence worker stopped:", error.message); running = false; });
const intelligenceStopped = new Promise<void>(resolve => intelligence.once("exit", () => resolve()));
try { await Promise.all(Array.from({ length: maxSlots }, (_, slot) => work(slot))); }
finally {
  clearInterval(timer);
  intelligence.postMessage("stop");
  await intelligenceStopped;
}
