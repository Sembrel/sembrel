import type { ProjectAppearance } from "./project-identity.ts";
import { randomUUID } from "node:crypto";
import { availableParallelism, totalmem } from "node:os";
import { z } from "zod";
import { AccessError, authorizeTeam, localOperatorId } from "./accounts.ts";
import type { User } from "./accounts.ts";
import { lstatSync, realpathSync } from "node:fs";
import { basename, isAbsolute } from "node:path";
import { resolveRevision } from "./git.ts";
import { isLive } from "./index-providers.ts";
import type { IndexSelection } from "./index-providers.ts";
import { localName, localSelection } from "./local-source.ts";
import { projectSelection, purgeWorkspace } from "./service.ts";
import type { Store } from "./store.ts";
import { ensureQuota } from "./usage.ts";

const mib = 1024 ** 2;
export const leaseMs = 60_000;
export const settingsInput = z.object({
  files: z.number().int().min(1).max(250_000),
  mib: z.number().int().min(1).max(4096),
  workers: z.number().int().min(1).max(8),
  include: z.array(z.string().min(1).max(260).refine(path => !/[\u0000-\u001f\\:]/.test(path) &&
    !path.split("/").some(part => !part || part === "." || part === ".."), "Use a relative directory path, for example packages/app.")).max(32),
  exclude: z.array(z.string().min(1).max(260).refine(path => !/[\u0000-\u001f\\:]/.test(path) &&
    !path.split("/").some(part => !part || part === "." || part === ".."), "Use a relative directory path, for example packages/app.")).max(32),
});
export type IndexSettings = z.infer<typeof settingsInput>;
export type IndexStatus = "queued" | "running" | "paused" | "failed" | "cancelled" | "complete";
export type IndexStage = "discovery" | "analysis" | "dependencies" | "publication";
export interface IndexJob {
  id: string; team: string; workspace: string | null; name: string; status: IndexStatus; stage: IndexStage;
  discovered: number; processed: number; indexed: number; bytes: number; processedBytes: number; excluded: number;
  concepts: number; relationships: number; published: number; startedAt: number | null; finishedAt: number | null; updatedAt: number;
  error: string | null; workerOnline: boolean; settings: IndexSettings; requested: "pause" | "cancel" | null;
  refresh: number;
  project?: ({ id: string; name: string; syncedAt: string | null } & Partial<ProjectAppearance>) | null;
  /** Optional background semantic indexing of the published project, when it is turned on. */
  semantic: { status: string; done: number; total: number } | null;
}

export function indexHardware() {
  const parallelism = availableParallelism();
  const memoryMiB = Math.floor(totalmem() / mib);
  const maxWorkers = Math.max(1, Math.min(8, parallelism - 1, Math.floor(memoryMiB / 768)));
  const jobSlots = parallelism >= 8 && memoryMiB >= 16_384 ? 2 : 1;
  return { parallelism, memoryMiB, maxWorkers, jobSlots };
}

export function defaultIndexSettings(): IndexSettings {
  const { memoryMiB, maxWorkers } = indexHardware();
  return { files: memoryMiB >= 8192 ? 125_000 : 50_000, mib: memoryMiB >= 8192 ? 2048 : 512,
    workers: Math.min(4, maxWorkers), include: [], exclude: [] };
}

const fields = `id, team_id AS team, workspace_id AS workspace, name, status, stage, discovered, processed, indexed, bytes,
  processed_bytes AS processedBytes, excluded, concepts, relationships, published, started_at AS startedAt, finished_at AS finishedAt,
  updated_at AS updatedAt, error, action AS requested, options, refresh`;
export const indexHeartbeat = "index-jobs";

function workerOnline(store: Store) {
  return Number(store.get("SELECT at FROM worker_heartbeats WHERE name=?", indexHeartbeat)?.at) > Date.now() - 10_000;
}

export function indexJob(store: Store, id: string, githubJob?: number): IndexJob {
  const row = store.get(`SELECT ${fields} FROM index_jobs WHERE id=? AND github_job_id IS ?`, id, githubJob ?? null);
  if (!row) throw new AccessError("Indexing job not found.", 404);
  const { options, ...rest } = row;
  const semantic = rest.workspace && store.get("SELECT 1 FROM semantic_settings WHERE id=1 AND enabled=1")
    ? store.get(`SELECT s.status, s.done, s.total FROM semantic_state s JOIN semantic_settings c ON c.id=1 AND s.model LIKE c.model || '@%'
      WHERE s.workspace_id=?`, rest.workspace) ?? { status: "pending", done: 0, total: 0 } : null;
  const project = rest.workspace ? store.get(`SELECT w.id, w.name, w.synced_at AS syncedAt, a.display_name AS displayName,
    a.icon_mode AS iconMode, a.emoji, a.version AS appearanceVersion FROM workspaces w
    LEFT JOIN project_appearance a ON a.workspace_id=w.id WHERE w.id=? AND w.team_id=? AND w.staging=0`, rest.workspace, rest.team) : null;
  return { ...rest, settings: JSON.parse(String(options)), workerOnline: workerOnline(store), semantic, project } as IndexJob;
}

export function indexActivity(store: Store, team: string) {
  const projects = new Map(store.teamWorkspaces(team).map(project => [project.id, project]));
  const jobs = store.all(`SELECT id,name,status,workspace_id AS workspace FROM index_jobs WHERE team_id=? AND github_job_id IS NULL
    ORDER BY status IN ('queued','running','paused') DESC, created_at DESC LIMIT 20`, team) as Pick<IndexJob, "id" | "name" | "status" | "workspace">[];
  return jobs.map(job => {
    const item = job.workspace ? projects.get(job.workspace) : undefined;
    const project = item && { id: item.id, name: item.name, displayName: item.displayName, iconMode: item.iconMode,
      emoji: item.emoji, syncedAt: item.syncedAt, appearanceVersion: item.appearanceVersion };
    return { ...job, project };
  });
}

export function projectIndexSettings(store: Store, workspace: string): IndexSettings | undefined {
  const options = store.get("SELECT options FROM index_preferences WHERE workspace_id=?", workspace)?.options;
  return typeof options === "string" ? JSON.parse(options) as IndexSettings : undefined;
}

export function enqueueRefresh(store: Store, workspace: string, settings?: IndexSettings, paths?: string[]) {
  const project = store.workspace(workspace);
  if (!project.team) throw new Error("Only a local project can request this index operation.");
  const options = settings ?? projectIndexSettings(store, workspace) ?? defaultIndexSettings();
  const selection = refreshSelection(store, workspace);
  // A committed refresh compares the whole tree listing; unchanged blobs reuse their extraction, so no paths are needed.
  if (!isLive(selection)) paths = undefined;
  return store.transaction(() => {
    const now = Date.now();
    const queued = store.get("SELECT id,changed_paths AS paths FROM index_jobs WHERE workspace_id=? AND status='queued' ORDER BY created_at LIMIT 1", workspace);
    if (queued) {
      // Fold new events into the job that has not started yet, so a burst becomes one refresh. A job without a path
      // list is a full reconciliation and already covers them.
      const job = String(queued.id);
      if (settings) store.run("UPDATE index_jobs SET options=?, changed_paths=NULL, updated_at=? WHERE id=?", JSON.stringify(options), now, job);
      else if (queued.paths !== null) {
        const merged = paths?.length ? [...new Set([...JSON.parse(String(queued.paths)) as string[], ...paths])] : [];
        store.run("UPDATE index_jobs SET changed_paths=?, updated_at=? WHERE id=?",
          merged.length && merged.length <= 128 ? JSON.stringify(merged) : null, now, job);
      }
      return { job, waiting: false, status: "queued" };
    }
    const active = store.get(`SELECT id,status,refresh,updated_at AS updated FROM index_jobs
      WHERE workspace_id=? AND status IN ('running','paused','failed') ORDER BY created_at DESC LIMIT 1`, workspace);
    if (active) {
      const job = String(active.id);
      // A running job leaves a persisted follow-up below, so events that arrive during analysis survive a restart of
      // the watcher. Paused jobs wait for the person who paused them.
      if (active.status === "paused") return { job, waiting: true, status: "paused" };
      if (active.status === "failed") {
        // A failed refresh must not block later changes forever. It is replaced by a full reconciliation, which also
        // covers whatever paths it was asked about, after a delay that doubles with each consecutive failure.
        if (!(active.refresh === 1 && Number(active.updated) < now - refreshBackoff(store, workspace))) {
          return { job, waiting: true, status: "failed" };
        }
        clearIndexStage(store, job);
        store.run("UPDATE index_jobs SET status='cancelled', error=coalesce(error,'') || ' Superseded by a newer refresh.', finished_at=?, updated_at=? WHERE id=?", now, now, job);
        paths = undefined;
      }
    }
    ensureQuota(store, project.team!, "sync.runs");
    const id = randomUUID();
    store.run(`INSERT INTO index_jobs(id,team_id,actor,name,selection,options,workspace_id,status,created_at,updated_at,refresh,changed_paths)
      VALUES (?,?,?,?,?,?,?,'queued',?,?,1,?)`, id, project.team, localOperatorId, project.name, JSON.stringify(selection),
    JSON.stringify(options), workspace, now, now, paths?.length ? JSON.stringify(paths) : null);
    return { job: id, waiting: false, status: "queued" };
  });
}

/** One minute after the first failure, doubling per consecutive failure since the last success, up to 30 minutes. */
export function refreshBackoff(store: Store, workspace: string) {
  const failures = Number(store.get(`SELECT count(*) AS total FROM index_jobs WHERE workspace_id=? AND refresh=1
    AND status IN ('failed','cancelled') AND error IS NOT NULL AND created_at > coalesce((SELECT max(created_at) FROM index_jobs
      WHERE workspace_id=? AND status='complete'), 0)`, workspace, workspace)?.total);
  return Math.min(60_000 * 2 ** Math.max(0, failures - 1), 30 * 60_000);
}

export type IndexSource = "live" | "committed" | "archive";

/** The selection an import job reads. Paths are resolved once; later scans refuse a retargeted root. */
export function importSelection(paths: string[], source: IndexSource = "live", ref = "HEAD"): { selection: IndexSelection; name: string } {
  if (source === "live") {
    const selection = localSelection(paths);
    return { selection, name: localName(selection) };
  }
  if (paths.length !== 1 || !isAbsolute(paths[0])) throw new Error("Select one location.");
  if (source === "committed") {
    const { repo } = resolveRevision(paths[0], ref);
    return { selection: { kind: "git", repo, ref }, name: `${basename(repo)}${ref === "HEAD" ? "" : ` @ ${ref}`}` };
  }
  if (!/\.zip$/i.test(paths[0])) throw new Error("Choose a ZIP archive.");
  let archive: string;
  try {
    archive = realpathSync.native(paths[0]);
    if (!lstatSync(archive).isFile()) throw new Error();
  } catch { throw new Error("The ZIP archive could not be opened."); }
  return { selection: { kind: "zip", archive }, name: basename(archive).replace(/\.zip$/i, "") };
}

export function enqueueIndex(store: Store, actor: User, input: { paths: string[]; team: string; settings?: IndexSettings; source?: IndexSource; ref?: string }): { job?: string; workspace?: string } {
  authorizeTeam(store, actor, input.team, "admin");
  const { selection, name } = importSelection(input.paths, input.source, input.ref);
  const encoded = JSON.stringify(selection);
  const location = isLive(selection) ? selection.files ? null : selection.root : selection.kind === "git" ? selection.repo : null;
  return store.transaction(() => {
    const existing = isLive(selection) && selection.files ? store.get("SELECT id,team_id FROM workspaces WHERE source_files=?", encoded)
      : location ? store.get("SELECT id,team_id FROM workspaces WHERE repo=?", location) : undefined;
    const previous = store.get(`SELECT id,team_id FROM index_jobs WHERE selection=?
      AND status IN ('queued','running','paused','failed') AND refresh=0`, encoded);
    if ([existing, previous].some(item => item && item.team_id !== input.team)) throw new Error("This location is already open in another workspace.");
    if (existing) return { workspace: String(existing.id) };
    if (previous) return { job: String(previous.id) };
    ensureQuota(store, input.team, "repositories");
    if (Number(store.get("SELECT count(*) AS total FROM index_jobs WHERE status IN ('queued','running','paused','failed')")?.total) >= 20) {
      throw new Error("The local queue contains 20 unfinished jobs. Cancel or complete a job first.");
    }
    const id = randomUUID(), now = Date.now();
    store.run(`INSERT INTO index_jobs(id,team_id,actor,name,selection,options,status,created_at,updated_at) VALUES (?,?,?,?,?,?,'queued',?,?)`,
      id, input.team, actor.id, name.slice(0, 120), encoded, JSON.stringify(input.settings ?? defaultIndexSettings()), now, now);
    return { job: id };
  });
}

/** What a refresh of an existing project reads: its live selection, or the repository and ref it was imported from. */
export function refreshSelection(store: Store, workspace: string): IndexSelection {
  const project = store.workspace(workspace);
  if (project.sourceMode === "live") return projectSelection(store, workspace);
  if (project.sourceMode === "committed" && project.repo) {
    const previous = store.get("SELECT selection FROM index_jobs WHERE workspace_id=? ORDER BY created_at DESC LIMIT 1", workspace)?.selection;
    const parsed = typeof previous === "string" ? JSON.parse(previous) as IndexSelection : undefined;
    return parsed && !isLive(parsed) && parsed.kind === "git" ? parsed : { kind: "git", repo: project.repo, ref: "HEAD" };
  }
  throw new Error(project.sourceMode === "archive" ? "A ZIP snapshot is immutable. Import a new archive to index a newer version."
    : "Only local live or committed projects can request this index operation.");
}

export function controlIndex(store: Store, job: IndexJob, operation: "pause" | "resume" | "cancel", settings?: IndexSettings) {
  const now = Date.now();
  if (operation === "resume") {
    if (job.status !== "paused" && job.status !== "failed") throw new Error("Only paused or failed jobs can be resumed.");
    // The resumed job becomes a full reconciliation, so it absorbs any follow-up queued for the same project.
    if (job.workspace) {
      store.run(`UPDATE index_jobs SET status='cancelled', error='Merged into a resumed index job.', finished_at=?, updated_at=?
        WHERE workspace_id=? AND status='queued' AND id<>?`, now, now, job.workspace, job.id);
    }
    store.run("UPDATE index_jobs SET status='queued', error=NULL, options=?, updated_at=?, changed_paths=NULL WHERE id=?",
      JSON.stringify(settings ?? job.settings), now, job.id);
  } else if (job.status === "complete" || job.status === "cancelled") {
    throw new Error("This job has already ended.");
  } else if (job.status === "running") {
    store.run("UPDATE index_jobs SET action=?, updated_at=? WHERE id=?", operation, now, job.id);
  } else if (operation === "cancel") {
    finishIndexControl(store, job.id, "cancel", now);
  } else {
    store.run("UPDATE index_jobs SET status='paused', updated_at=? WHERE id=?", now, job.id);
  }
  return indexJob(store, job.id);
}

export function clearIndexStage(store: Store, id: string) {
  // A new project's rows are published in batches under a hidden workspace named after its job.
  if (store.get("SELECT 1 FROM workspaces WHERE id=? AND staging=1", id)) purgeWorkspace(store, id);
  store.run("DELETE FROM index_edges WHERE job_id=?", id);
  store.run("DELETE FROM index_job_imports WHERE job_id=?", id);
  store.run("DELETE FROM index_manifest WHERE job_id=?", id);
  store.run("DELETE FROM index_blobs WHERE job_id=?", id);
}

export function finishIndexControl(store: Store, id: string, action: string, now: number) {
  if (action === "cancel") {
    store.run("PRAGMA secure_delete=ON");
    clearIndexStage(store, id);
  }
  store.run(`UPDATE index_jobs SET status=?, action=NULL, lease=NULL, expires_at=NULL, updated_at=?, finished_at=? WHERE id=?`,
    action === "cancel" ? "cancelled" : "paused", now, action === "cancel" ? now : null, id);
}

export function claimIndex(store: Store, now = Date.now(), slots = 1) {
  return store.transaction(() => {
    for (const expired of store.all("SELECT id,action FROM index_jobs WHERE github_job_id IS NULL AND status='running' AND expires_at<=?", now)) {
      if (expired.action) finishIndexControl(store, String(expired.id), String(expired.action), now);
      else store.run("UPDATE index_jobs SET status='queued',lease=NULL,expires_at=NULL,updated_at=? WHERE id=?", now, expired.id);
    }
    if (Number(store.get("SELECT count(*) AS total FROM index_jobs WHERE github_job_id IS NULL AND status='running'")?.total) >= slots) return null;
    // One job per project at a time: a follow-up waits until the job it follows publishes or stops.
    const row = store.get(`SELECT id FROM index_jobs queued WHERE github_job_id IS NULL AND status='queued' AND (workspace_id IS NULL OR NOT EXISTS
      (SELECT 1 FROM index_jobs other WHERE other.workspace_id=queued.workspace_id AND other.status='running')) ORDER BY created_at LIMIT 1`);
    if (!row) return null;
    const lease = randomUUID(), id = String(row.id);
    store.run(`UPDATE index_jobs SET status='running', stage='discovery', lease=?, expires_at=?, started_at=coalesce(started_at, ?),
      updated_at=?, discovered=0, processed=0, indexed=0, excluded=0, bytes=0, processed_bytes=0, concepts=0,
      relationships=0, published=0 WHERE id=?`, lease, now + leaseMs, now, now, id);
    return { id, lease };
  });
}
