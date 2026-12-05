import { watch } from "node:fs";
import type { FSWatcher } from "node:fs";
import { mode } from "./config.ts";
import { localPathKind, outsideLocalScope, sourcePath } from "./local-source.ts";
import { resolveRevision } from "./git.ts";
import { enqueueRefresh, projectIndexSettings, refreshSelection } from "./index-jobs.ts";
import { projectSelection, syncRepo } from "./service.ts";
import { withStore } from "./store.ts";
import type { Store } from "./store.ts";
import { ensureQuota } from "./usage.ts";

const heartbeatName = "local-index";
const tickMs = 750;
const reconciliationMs = 30_000;
const pollMs = 5_000;
/** With a recursive watcher, reconciliation only recovers missed notifications; a no-change pass over 40,000 files costs about 10 s. */
const reconcileWatchedMs = 15 * 60_000;

export function localStatus(store: Store, workspace: string) {
  const project = store.workspace(workspace);
  const row = store.get("SELECT paused, checked_at, error FROM local_sync WHERE workspace_id=?", workspace);
  const heartbeat = store.get("SELECT at FROM worker_heartbeats WHERE name=?", heartbeatName);
  const activity = store.get(`SELECT id,status,stage FROM index_jobs WHERE workspace_id=? AND status IN ('queued','running','paused','failed')
    ORDER BY created_at DESC LIMIT 1`, workspace) as { id: string; status: string; stage: string } | undefined;
  return { snapshot: project.snapshot ?? null, paused: row?.paused === 1, checkedAt: typeof row?.checked_at === "number" ? row.checked_at : null,
    running: Number(heartbeat?.at) > Date.now() - 15_000, error: typeof row?.error === "string" ? row.error : null, job: activity ?? null };
}

export function pauseLocal(store: Store, workspace: string, paused: boolean) {
  if (store.workspace(workspace).sourceMode !== "live") throw new Error("Only live projects can pause automatic indexing.");
  store.run(`INSERT INTO local_sync(workspace_id,paused) VALUES (?,?)
    ON CONFLICT(workspace_id) DO UPDATE SET paused=excluded.paused`, workspace, Number(paused));
  return localStatus(store, workspace);
}

export function checkedLocal(store: Store, workspace: string, error: string | null) {
  store.run(`INSERT INTO local_sync(workspace_id,checked_at,error) VALUES (?,?,?)
    ON CONFLICT(workspace_id) DO UPDATE SET checked_at=excluded.checked_at,error=excluded.error`, workspace, Date.now(), error);
}

type Schedule = { watcher?: FSWatcher; due: number; first?: number; paths?: Set<string>; full?: boolean; reconcileAt?: number };

/** A single trusted operator process monitors registered roots and reconciles missed notifications. */
export function watchLocal(database: string, report = console.warn) {
  if (mode() !== "local") throw new Error("The local filesystem worker cannot run in hosted mode.");
  const schedules = new Map<string, Schedule>();
  let nextHeartbeat = 0, nextAttempt = 0, busyAttempts = 0;
  function tick() {
    if (Date.now() < nextAttempt) return;
    try {
      withStore(store => {
        if (Date.now() >= nextHeartbeat) {
          store.run(`INSERT INTO worker_heartbeats(name,at) VALUES (?,?)
            ON CONFLICT(name) DO UPDATE SET at=excluded.at`, heartbeatName, Date.now());
          nextHeartbeat = Date.now() + 5_000;
        }
        // Live folders, plus committed repositories indexed by the job engine (which follow their imported ref).
        const projects = store.all(`SELECT id, team_id AS team, source_mode AS mode, repo, commit_id AS 'commit' FROM workspaces
          WHERE staging=0 AND (source_mode='live' OR (source_mode IS NULL AND repo IS NOT NULL AND demo=0
            AND id IN (SELECT workspace_id FROM index_preferences)))
          AND id NOT IN (SELECT workspace_id FROM local_sync WHERE paused=1)`);
        const open = new Set(projects.map(row => String(row.id)));
        for (const [id, schedule] of schedules) {
          if (!open.has(id)) { schedule.watcher?.close(); schedules.delete(id); }
        }
        for (const project of projects) {
          const id = String(project.id);
          let schedule = schedules.get(id);
          if (!schedule) {
            // Events are not observed while the watcher is stopped or paused, so the first pass reconciles in full.
            schedule = { due: 0, full: true };
            schedules.set(id, schedule);
          }
          if (schedule.due > Date.now()) continue;
          const entry = schedule;
          try {
            if (project.mode === null) {
              // A commit changes only through Git, so poll the ref instead of watching the working tree.
              const selection = refreshSelection(store, id);
              const active = store.get("SELECT 1 FROM index_jobs WHERE workspace_id=? AND status IN ('queued','running','paused','failed')", id);
              if (!active && "kind" in selection && selection.kind === "git" &&
                resolveRevision(selection.repo, selection.ref).commit !== project.commit) {
                ensureQuota(store, String(project.team), "sync.runs");
                enqueueRefresh(store, id);
              }
              entry.due = Date.now() + 30_000;
              entry.first = undefined;
              continue;
            }
            const { root, files } = projectSelection(store, id);
            // Linux recursive watchers need many inotify handles, so use bounded reconciliation there.
            if (!entry.watcher && !files && (process.platform === "win32" || process.platform === "darwin")) {
              try {
                entry.watcher = watch(root, { recursive: true }, (event, name) => {
                  const path = name?.replaceAll("\\", "/");
                  if (path && outsideLocalScope(path)) return;
                  // Creations, deletions and atomic replacements arrive as "rename". A file path (or a missing one,
                  // which the index job checks against indexed paths) stays targeted; a directory or an ignore-file
                  // change needs a walk. Non-source files such as editor temporaries are ignored.
                  const kind = event === "rename" && path ? localPathKind(root, path) : "file";
                  if (!path || kind === "directory" || kind === "other" || /(?:^|\/)\.(?:gitignore|semaignore|sembrelignore)$/.test(path)) entry.full = true;
                  else if (kind === "missing" || sourcePath(path)) (entry.paths ??= new Set()).add(path);
                  else return;
                  if ((entry.paths?.size ?? 0) > 128) { entry.paths?.clear(); entry.full = true; }
                  const now = Date.now();
                  entry.first ??= now;
                  entry.due = Math.min(now + tickMs, entry.first + pollMs);
                });
                entry.watcher.on("error", () => {
                  entry.watcher?.close();
                  entry.watcher = undefined;
                  entry.full = true;
                  entry.due = Date.now() + tickMs;
                });
              } catch { /* Unavailable or unsupported watcher. The scheduled scan reports read failures. */ }
            }
            const authorize = () => {
              if (store.get("SELECT paused FROM local_sync WHERE workspace_id=?", id)?.paused === 1) throw new Error("Automatic sync is paused.");
              ensureQuota(store, String(project.team), "sync.runs");
            };
            authorize();
            if (projectIndexSettings(store, id)) {
              const now = Date.now();
              entry.reconcileAt ??= now + (entry.watcher ? reconcileWatchedMs : 30_000);
              const full = entry.full || now >= entry.reconcileAt;
              const paths = entry.paths ? [...entry.paths] : [];
              if (full || paths.length) {
                const queued = enqueueRefresh(store, id, undefined, full ? undefined : paths);
                if (!queued.waiting) {
                  entry.reconcileAt = now + (entry.watcher ? reconcileWatchedMs : 30_000);
                  entry.full = false;
                  entry.paths?.clear();
                }
              }
              entry.due = now + (entry.full || entry.paths?.size || full ? pollMs : entry.reconcileAt - now);
            } else {
              syncRepo(store, id, { authorize });
              checkedLocal(store, id, null);
              entry.due = Date.now() + (entry.watcher ? reconciliationMs : pollMs);
            }
          } catch (error) {
            if (error instanceof Error && /database is (?:locked|busy)/i.test(error.message)) throw error;
            if (store.get("SELECT 1 FROM workspaces WHERE id=?", id)) {
              const message = error instanceof Error ? error.message : "Local sync failed.";
              checkedLocal(store, id, message);
            }
            entry.due = Date.now() + pollMs;
          }
          entry.first = undefined;
        }
      }, database);
      busyAttempts = 0;
    } catch (error) {
      // Keep queued filesystem events intact when a concurrent writer holds the lock.
      const message = error instanceof Error ? error.message : "Local indexing worker failed.";
      if (/database is (?:locked|busy)/i.test(message)) {
        busyAttempts = Math.min(busyAttempts + 1, 4);
        nextAttempt = Date.now() + Math.min(pollMs, tickMs * 2 ** (busyAttempts - 1));
        report("Filesystem watcher: database busy; retrying.");
      } else report(message);
    }
  }
  tick();
  const timer = setInterval(tick, tickMs);
  return () => {
    clearInterval(timer);
    for (const entry of schedules.values()) entry.watcher?.close();
    withStore(store => store.run("DELETE FROM worker_heartbeats WHERE name=?", heartbeatName), database);
  };
}
