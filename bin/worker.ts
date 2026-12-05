import { setTimeout } from "node:timers/promises";
import { Worker } from "node:worker_threads";
import { configProblems } from "../core/config.ts";
import { GitHub, githubConfig } from "../core/github/client.ts";
import { heartbeat, runNextJob } from "../core/github/jobs.ts";
import { log } from "../core/log.ts";
import { databasePath, withStore } from "../core/store.ts";

try {
  const problems = configProblems("worker");
  if (problems.length) throw new Error(`Configuration is incomplete:\n- ${problems.join("\n- ")}`);
  const github = new GitHub(githubConfig());
  const database = databasePath();
  withStore(store => store.get("PRAGMA journal_mode=WAL"), database);
  let stopped = false;
  let processed = 0;
  process.on("SIGINT", () => { stopped = true; });
  process.on("SIGTERM", () => { stopped = true; });
  log("info", "worker.ready", { database });
  const pulse = () => {
    try { heartbeat(database, `${processed} jobs processed`); }
    catch (error) { log("warn", "worker.heartbeat_unavailable", { error }); }
  };
  pulse();
  const timer = setInterval(pulse, 15_000);
  const intelligence = new Worker(new URL("./intelligence-worker.ts", import.meta.url), { workerData: database });
  intelligence.on("error", error => { log("error", "intelligence.worker_failed", { error }); stopped = true; });
  const intelligenceStopped = new Promise<void>(resolve => intelligence.once("exit", () => resolve()));
  try {
    while (!stopped) {
      try {
        if (await runNextJob(github, database)) processed += 1; else await setTimeout(2_000);
      } catch (error) {
        log("error", "worker.queue_unavailable", { error });
        await setTimeout(10_000);
      }
    }
  } finally {
    clearInterval(timer);
    intelligence.postMessage("stop");
    await intelligenceStopped;
  }
  log("info", "worker.stopped", { processed });
} catch (error) {
  log("error", "worker.start_failed", { error });
  process.exitCode = 1;
}
