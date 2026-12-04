import { resolve } from "node:path";
import { Worker } from "node:worker_threads";
import type { Workspace } from "./model.ts";
import type { SourceScope } from "./local-source.ts";
import type { IndexSettings } from "./index-jobs.ts";
import type { syncRepo } from "./service.ts";
import { AccessError } from "./accounts.ts";
import { QuotaError } from "./usage.ts";

export type LocalIndexRequest =
  | { action: "import"; team: string; paths: string[]; source: "live" | "committed" | "archive"; name?: string }
  | { action: "preview"; team: string; paths: string[]; source: "live" | "committed" | "archive"; ref?: string; settings?: IndexSettings }
  | { action: "sync" | "enable-live"; workspace: string };
export type LocalIndexResult = Workspace | SourceScope | ReturnType<typeof syncRepo>;
export type LocalIndexReply = { result: LocalIndexResult } | { error: string; status: AccessError["status"] | 400 | 429 };

let active = false;

/** Keep file walks, parsing and SQLite writes off the Next.js request thread. */
export function runLocalIndex(request: LocalIndexRequest, database: string, token: string | undefined) {
  if (active) throw new AccessError("An index operation is already running. Wait for it to finish and try again.", 409);
  active = true;
  return new Promise<LocalIndexResult>((accept, reject) => {
    try {
      const worker = new Worker(resolve(/* turbopackIgnore: true */ "bin/local-index.ts"), {
        workerData: { request, database, token }, execArgv: [],
      });
      const timer = setTimeout(() => {
        reject(new Error("Indexing timed out. Check the project location or narrow the indexing scope."));
        void worker.terminate();
      }, 120_000);
      worker.once("message", (reply: LocalIndexReply) => {
        if ("result" in reply) accept(reply.result);
        else if (reply.status === 400) reject(new Error(reply.error));
        else if (reply.status === 429) reject(new QuotaError(reply.error));
        else reject(new AccessError(reply.error, reply.status));
      });
      worker.once("error", () => reject(new Error("The local indexing process could not start.")));
      worker.once("exit", () => {
        active = false;
        clearTimeout(timer);
        reject(new Error("The local indexing process ended unexpectedly."));
      });
    } catch {
      active = false;
      reject(new Error("The local indexing process could not start."));
    }
  });
}
