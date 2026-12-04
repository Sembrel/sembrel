import { randomUUID } from "node:crypto";
import { localOperatorId } from "../accounts.ts";
import { extractorVersion } from "../analyze.ts";
import { runGitHubIndex } from "../index-engine.ts";
import { clearIndexStage, defaultIndexSettings, indexJob, projectIndexSettings } from "../index-jobs.ts";
import { githubProvider } from "../index-providers.ts";
import { Store, withStore } from "../store.ts";
import { ensureQuota, record } from "../usage.ts";
import { GitHubError } from "./client.ts";
import type { GitHub } from "./client.ts";
import { connection } from "./repositories.ts";
import { log } from "../log.ts";

const maxAttempts = 4;
const leaseMs = 120_000;

function claim(store: Store, now: number) {
  return store.transaction(() => {
    const expired = store.all(`UPDATE github_jobs AS job SET status='failed', stage='Worker interrupted', finished_at=?,
      error='The worker lease expired. Queue another sync to retry.', lease=NULL, expires_at=NULL
      WHERE status='running' AND expires_at<=? AND (attempts>=? OR EXISTS
      (SELECT 1 FROM github_jobs successor WHERE successor.workspace_id=job.workspace_id AND successor.status='queued')) RETURNING id`,
    now, now, maxAttempts);
    for (const row of expired) store.run("DELETE FROM index_jobs WHERE github_job_id=?", row.id);
    store.run(`UPDATE github_jobs SET status='queued', stage='Retrying interrupted run', available_at=?, lease=NULL, expires_at=NULL
      WHERE status='running' AND expires_at<=?`, now, now);
    const row = store.get(`SELECT job.id, job.workspace_id AS workspace, job.attempts
      FROM github_jobs job JOIN github_repositories repo ON repo.workspace_id=job.workspace_id
      WHERE job.status='queued' AND job.available_at<=? AND repo.state='active' AND NOT EXISTS
      (SELECT 1 FROM github_jobs active WHERE active.workspace_id=job.workspace_id AND active.status='running')
      ORDER BY job.available_at, job.id LIMIT 1`, now);
    if (!row) return null;
    const lease = randomUUID();
    const id = Number(row.id);
    const workspace = String(row.workspace);
    const attempts = Number(row.attempts) + 1;
    store.run(`UPDATE github_jobs SET status='running', stage='Resolving branch tip', lease=?, expires_at=?, attempts=?
      WHERE id=?`, lease, now + leaseMs, attempts, id);
    return { id, workspace, lease, attempts };
  });
}

const stageLabels = {
  discovery: "Discovering project files", analysis: "Analyzing source", dependencies: "Mapping relationships", publication: "Publishing snapshot",
} as const;

export async function runNextJob(github: GitHub, database: string, clock = Date.now) {
  const inStore = <T>(callback: (store: Store) => T) => withStore(callback, database);
  const job = inStore(store => claim(store, clock()));
  if (!job) return false;
  let checkingAccess = false;
  try {
    const { repo, workspace } = inStore(store => ({
      workspace: store.workspace(job.workspace), repo: connection(store, job.workspace),
    }));
    const team = workspace.team;
    if (!repo || !team) throw new Error("The GitHub connection no longer exists.");
    inStore(store => ensureQuota(store, team, "sync.runs"));
    function check(store: Store, stage: string) {
      const now = clock();
      const active = store.run(`UPDATE github_jobs SET stage=?, expires_at=?
        WHERE id=? AND lease=? AND status='running' AND expires_at>?`, stage, now + leaseMs, job!.id, job!.lease, now);
      if (!active.changes) throw new Error("The sync job is no longer active.");
      const current = connection(store, job!.workspace);
      if (current?.state !== "active" || current.installation !== repo!.installation || current.repository !== repo!.repository ||
          current.branch !== repo!.branch || store.workspace(job!.workspace).team !== team) {
        throw new Error("The repository connection changed. Queue a fresh sync.");
      }
    }
    checkingAccess = true;
    const token = await github.installationToken(repo.installation, repo.repository);
    const metadata = await github.repository(token, repo.repository);
    checkingAccess = false;
    const commit = await github.branchTip(token, metadata, repo.branch);
    const finish = (store: Store, stage: string) => {
      store.run("UPDATE github_repositories SET full_name=?, private=? WHERE workspace_id=?", metadata.full_name, Number(metadata.private), job.workspace);
      store.run(`UPDATE github_jobs SET status='succeeded', stage=?, finished_at=?, commit_id=?, lease=NULL, expires_at=NULL, error=NULL
        WHERE id=? AND lease=?`, stage, clock(), commit, job.id, job.lease);
      store.run("DELETE FROM index_jobs WHERE github_job_id=?", job.id);
    };
    const store = new Store(database);
    try {
      const staged = store.transaction(() => {
        check(store, stageLabels.discovery);
        if (commit === workspace.commit && commit === store.workspace(workspace.id).commit &&
          store.get("SELECT 1 FROM index_graph WHERE workspace_id=? AND version=?", workspace.id, extractorVersion)) {
          ensureQuota(store, team, "sync.runs");
          record(store, team, "sync.runs");
          finish(store, "Already up to date");
          return null;
        }
        const previous = store.get("SELECT id,extracted_version AS version FROM index_jobs WHERE github_job_id=?", job.id);
        const id = previous ? String(previous.id) : randomUUID();
        if (previous && previous.version !== extractorVersion) clearIndexStage(store, id);
        const now = clock();
        const settings = projectIndexSettings(store, workspace.id) ?? defaultIndexSettings();
        // This internal row uses the built-in service identity for its schema FK. The connection and GitHub lease authorize publication.
        store.run(`INSERT INTO index_jobs(id,team_id,actor,name,selection,options,workspace_id,status,created_at,updated_at,started_at,
          refresh,extracted_version,github_job_id) VALUES (?,?,?,?,?,?,?,'running',?,?,?,1,?,?) ON CONFLICT(id) DO UPDATE SET
          stage='discovery',options=excluded.options,updated_at=excluded.updated_at,extracted_version=excluded.extracted_version`,
        id, team, localOperatorId, workspace.name, "{}", JSON.stringify(settings), workspace.id, now, now, now, extractorVersion, job.id);
        return indexJob(store, id, job.id);
      });
      if (staged) {
        const progress = () => {
          const row = store.get("SELECT stage,processed,discovered FROM index_jobs WHERE id=?", staged.id);
          if (!row) throw new Error("The sync job is no longer active.");
          const stage = row.stage as keyof typeof stageLabels;
          check(store, stage === "analysis" ? `${stageLabels[stage]} (${row.processed}/${row.discovered} files)` : stageLabels[stage]);
        };
        const provider = githubProvider(github, token, metadata, commit, progress);
        await runGitHubIndex(store, database, staged, provider, job.lease, workspace, progress, () => finish(store, "Snapshot indexed"));
      }
    } finally { store.close(); }
  } catch (error) {
    const transient = error instanceof GitHubError ? Boolean(error.retryAfter || error.status >= 500 || error.status === 429)
      : error instanceof TypeError || (error instanceof Error && ["TimeoutError", "AbortError"].includes(error.name));
    const reason = error instanceof TypeError ? "GitHub could not be reached. Check the worker’s network connection."
      : error instanceof Error && ["TimeoutError", "AbortError"].includes(error.name) ? "GitHub did not respond in time."
      : error instanceof Error ? error.message.slice(0, 300) : "The repository sync failed.";
    inStore(store => store.transaction(() => {
      const successor = store.get("SELECT 1 FROM github_jobs WHERE workspace_id=? AND status='queued'", job.workspace);
      if (transient && job.attempts < maxAttempts && !successor) {
        const delay = Math.max(2 ** job.attempts * 15_000, error instanceof GitHubError ? error.retryAfter * 1000 : 0);
        store.run(`UPDATE github_jobs SET status='queued', stage='Waiting to retry', available_at=?,
          lease=NULL, expires_at=NULL, error=? WHERE id=? AND lease=?`, clock() + delay, reason, job.id, job.lease);
      } else {
        const failed = store.run(`UPDATE github_jobs SET status='failed', stage='Sync failed', finished_at=?,
          lease=NULL, expires_at=NULL, error=? WHERE id=? AND lease=?`, clock(), reason, job.id, job.lease);
        // Lost access will not recover by retrying; stop webhook-driven jobs until someone restores it.
        const lost = (checkingAccess && error instanceof GitHubError && !transient && [401, 403, 404].includes(error.status)) ||
          (error instanceof Error && /no longer has access/.test(error.message));
        if (failed.changes) {
          store.run("DELETE FROM index_jobs WHERE github_job_id=?", job.id);
          if (lost) store.run("UPDATE github_repositories SET state='revoked', reason=? WHERE workspace_id=?",
            "GitHub no longer grants this installation access to the repository. Check the App installation, then reconnect.", job.workspace);
        }
      }
    }));
    log("warn", "github.sync_failed", { workspace: job.workspace, job: job.id, attempt: job.attempts, transient, reason });
  }
  return true;
}

export function heartbeat(database: string, detail: string, clock = Date.now) {
  withStore(store => store.run(`INSERT INTO worker_heartbeats VALUES ('github', ?, ?)
    ON CONFLICT(name) DO UPDATE SET at=excluded.at, detail=excluded.detail`, clock(), detail), database);
}
