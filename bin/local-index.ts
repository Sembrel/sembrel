import { basename } from "node:path";
import { parentPort, workerData } from "node:worker_threads";
import { AccessError, audit, authorizeRepository, authorizeTeam, localOperatorId, sessionUser } from "../core/accounts.ts";
import { mode } from "../core/config.ts";
import { archiveSource } from "../core/archive-source.ts";
import { importSelection } from "../core/index-jobs.ts";
import { previewSelection } from "../core/index-providers.ts";
import type { LocalIndexReply, LocalIndexRequest, LocalIndexResult } from "../core/local-index.ts";
import { checkedLocal } from "../core/local-watch.ts";
import { importContent, importRepo, openLiveProject, syncRepo } from "../core/service.ts";
import { Store } from "../core/store.ts";
import { ensureQuota, QuotaError } from "../core/usage.ts";

const { request, database, token } = workerData as { request: LocalIndexRequest; database: string; token?: string };

async function run(): Promise<LocalIndexResult> {
  if (mode() !== "local") throw new AccessError("Local indexing is unavailable in hosted mode.");
  const store = new Store(database);
  try {
    const operator = () => {
      const user = sessionUser(store, token);
      if (user?.id !== localOperatorId) throw new AccessError("Unlock the local workspace first.", 401);
      return user;
    };
    if ("workspace" in request) {
      const authorize = () => {
        authorizeRepository(store, operator(), request.workspace, request.action === "sync" ? "member" : "admin");
        ensureQuota(store, store.workspace(request.workspace).team!, "sync.runs");
      };
      authorize();
      const result = syncRepo(store, request.workspace, { authorize, live: request.action === "enable-live" });
      if (store.workspace(request.workspace).sourceMode === "live") checkedLocal(store, request.workspace, null);
      return result;
    }
    const authorize = () => {
      authorizeTeam(store, operator(), request.team, "admin");
      if (request.action === "import") ensureQuota(store, request.team, "repositories");
    };
    authorize();
    if (request.source !== "live" && request.paths.length !== 1) throw new Error("Select one location.");
    if (request.action === "preview") {
      // Every provider previews by listing candidates; no file content is read.
      const { selection } = importSelection(request.paths, request.source, request.ref);
      return previewSelection(selection, request.settings ?? { include: [], exclude: [] });
    }

    const { paths, source, team, name } = request;
    const result = source === "committed" ? importRepo(store, { path: paths[0], team, name }, authorize)
      : source === "archive" ? importContent(store, { name: name ?? basename(paths[0], ".zip").slice(0, 120), team, mode: "archive" },
        await archiveSource(paths[0]), authorize)
        : openLiveProject(store, { paths, team, name }, authorize);
    audit(store, team, operator().login, "repository.imported", result.id);
    return result;
  } finally { store.close(); }
}

let reply: LocalIndexReply;
try { reply = { result: await run() }; }
catch (error) {
  reply = { error: error instanceof Error && !(error as NodeJS.ErrnoException).code ? error.message : "Could not complete local indexing.",
    status: error instanceof AccessError ? error.status : error instanceof QuotaError ? 429 : 400 };
}
parentPort!.postMessage(reply);
