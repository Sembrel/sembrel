import { resolve } from "node:path";
import { Worker } from "node:worker_threads";
import { AccessError } from "./accounts.ts";
import type { User } from "./accounts.ts";
import type { SemanticQuery } from "./embeddings.ts";
import type { IntelligenceQuery } from "./intelligence-synthesis.ts";
import { databasePath } from "./store.ts";

type Scope = { workspace: string; principal: User };
export type WebReadRequest = Scope & (
  { action: "graph-read"; version?: number; query: object }
  | { action: "task"; task: string; sibling?: string; explain?: boolean; budget?: number; semantic: SemanticQuery | null }
  | { action: "change-impact"; value: string; type: "path" | "entity" }
  | { action: "code-intelligence"; query: IntelligenceQuery }
  | { action: "knowledge-coverage"; focus?: string }
  | { action: "view-details"; view: "coverage" | "maintenance" }
);
type Reply = { id: number; data?: unknown; error?: { message: string; status?: AccessError["status"]; internal?: boolean } };
type Job = { resolve: (result: unknown) => void; reject: (error: Error) => void };
type Lane = { worker: Worker; pending: Map<number, Job>; next: number };
type LaneName = "graph" | "retrieval" | "intelligence" | "views";
const host = globalThis as typeof globalThis & { sembrelReadWorkers?: Partial<Record<LaneName, Lane>> };
const workers = host.sembrelReadWorkers ??= {};

function createLane(name: LaneName) {
  const worker = new Worker(resolve(/* turbopackIgnore: true */ "bin/web-read-worker.ts"));
  const lane: Lane = { worker, pending: new Map(), next: 0 };
  const fail = (error: Error) => {
    if (workers[name] === lane) delete workers[name];
    for (const job of lane.pending.values()) job.reject(error);
    lane.pending.clear();
  };
  worker.on("message", (reply: Reply) => {
    const job = lane.pending.get(reply.id);
    if (!job) return;
    lane.pending.delete(reply.id);
    if (reply.error) {
      if (reply.error.status) job.reject(new AccessError(reply.error.message, reply.error.status));
      else if (reply.error.internal) {
        const err = new Error(reply.error.message) as NodeJS.ErrnoException;
        err.code = "ERR_WORKER_INTERNAL";
        job.reject(err);
      } else job.reject(new Error(reply.error.message));
    } else job.resolve(reply.data);
    if (!lane.pending.size) worker.unref();
  });
  worker.on("error", fail);
  worker.on("exit", () => fail(new Error("Repository read service stopped. Try again.")));
  return lane;
}

/** Cold graph builds and task retrieval have separate queues and never run on the web event loop. */
export function readInWorker(request: WebReadRequest) {
  const name = request.action === "graph-read" ? "graph" : request.action === "code-intelligence" ? "intelligence"
    : request.action === "knowledge-coverage" || request.action === "view-details" ? "views" : "retrieval";
  const lane = workers[name] ??= createLane(name);
  if (lane.pending.size >= 32) throw new AccessError("Repository read service is busy. Try again.", 409);
  return new Promise<unknown>((resolve, reject) => {
    const id = ++lane.next;
    lane.pending.set(id, { resolve, reject });
    lane.worker.ref();
    lane.worker.postMessage({ ...request, id, database: databasePath() });
  });
}
