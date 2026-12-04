import type { GitHub, Repository } from "./client.ts";
import { branchName } from "./client.ts";
import type { IndexSettings } from "../index-jobs.ts";
import { createWorkspace, evidenceExcerpt, evidenceSource, purgeWorkspace } from "../service.ts";
import type { Store } from "../store.ts";
import { ensureQuota } from "../usage.ts";

export interface Connection {
  workspace: string;
  installation: number;
  repository: number;
  fullName: string;
  branch: string;
  private: number;
  state: "active" | "paused" | "revoked";
  connectedBy: string;
  reason: string | null;
}

export interface JobSummary {
  id: number;
  status: "queued" | "running" | "failed" | "succeeded" | "cancelled";
  trigger: string;
  stage: string;
  attempts: number;
  createdAt: number;
  availableAt: number;
  finishedAt: number | null;
  error: string | null;
  commit: string | null;
  pull: number | null;
}

export function connection(store: Store, workspace: string) {
  return store.get(`SELECT workspace_id AS workspace, installation_id AS installation, repository_id AS repository,
    full_name AS fullName, branch, private, state, connected_by AS connectedBy, reason FROM github_repositories WHERE workspace_id=?`,
  workspace) as unknown as Connection | undefined;
}

export function jobHistory(store: Store, workspace: string) {
  return store.all(`SELECT id, status, trigger, stage, attempts, created_at AS createdAt, available_at AS availableAt,
    finished_at AS finishedAt, error, commit_id AS 'commit', pull FROM github_jobs WHERE workspace_id=? ORDER BY id DESC LIMIT 20`,
  workspace) as unknown as JobSummary[];
}

export function enqueue(store: Store, workspace: string, trigger: string, pull?: number) {
  const now = Date.now();
  store.run(`INSERT INTO github_jobs(workspace_id, trigger, status, created_at, available_at, pull)
    VALUES (?,?,'queued',?,?,?) ON CONFLICT(workspace_id) WHERE status='queued'
    DO UPDATE SET pull=COALESCE(excluded.pull,github_jobs.pull),
    trigger=CASE WHEN excluded.pull IS NOT NULL THEN excluded.trigger ELSE github_jobs.trigger END`,
  workspace, trigger, now, now, pull ?? null);
}

export function connectRepository(store: Store, repo: Repository, installation: number, branch: string, login: string, team = "local") {
  const selected = branchName.parse(branch);
  return store.transaction(() => {
    const found = store.get("SELECT workspace_id FROM github_repositories WHERE team_id=? AND repository_id=? AND branch=?", team, repo.id, selected);
    if (!found) ensureQuota(store, team, "repositories");
    const label = selected === repo.default_branch ? repo.full_name : `${repo.full_name} (${selected})`;
    const workspace = found ? store.workspace(String(found.workspace_id))
      : createWorkspace(store, label.slice(0, 120), null, false, team);
    if (found && connection(store, workspace.id)?.installation !== installation) stopConnection(store, workspace.id, "paused");
    store.run(`INSERT INTO github_repositories VALUES (?,?,?,?,?,?,?,'active',?,NULL)
      ON CONFLICT(workspace_id) DO UPDATE SET installation_id=excluded.installation_id, full_name=excluded.full_name,
      private=excluded.private, state='active', connected_by=excluded.connected_by, reason=NULL`,
    workspace.id, team, installation, repo.id, repo.full_name, selected, Number(repo.private), login);
    enqueue(store, workspace.id, found ? "Reconnect" : "Initial analysis");
    return workspace;
  });
}

export function stopConnection(store: Store, workspace: string, state: "paused" | "revoked", reason: string | null = null) {
  store.run("UPDATE github_repositories SET state=?, reason=? WHERE workspace_id=?", state, reason, workspace);
  cancelSyncs(store, workspace, "Connection stopped");
}

function cancelSyncs(store: Store, workspace: string, stage: string) {
  store.run(`UPDATE github_jobs SET status='cancelled', stage=?, finished_at=?, lease=NULL, expires_at=NULL
    WHERE workspace_id=? AND status IN ('queued','running')`, stage, Date.now(), workspace);
  store.run("DELETE FROM index_jobs WHERE workspace_id=? AND github_job_id IS NOT NULL", workspace);
}

export function configureGitHubIndex(store: Store, workspace: string, settings: IndexSettings) {
  const repo = connection(store, workspace);
  if (!repo || repo.state === "revoked") throw new Error("Reconnect GitHub before changing the indexing scope.");
  cancelSyncs(store, workspace, "Indexing settings changed");
  store.run("INSERT OR REPLACE INTO index_preferences VALUES (?,?)", workspace, JSON.stringify(settings));
  store.run("DELETE FROM index_graph WHERE workspace_id=?", workspace);
  if (repo.state === "active") enqueue(store, workspace, "Indexing settings changed");
  return { waiting: repo.state === "paused" };
}

export function manageConnection(store: Store, workspace: string, action: "pause" | "sync" | "resume" | "delete" | "branch" | "disconnect",
  confirmation?: string) {
  return store.transaction(() => {
    const repo = connection(store, workspace);
    if (!repo) throw new Error("This repository has no GitHub connection.");
    if (action === "pause") {
      if (repo.state === "active") stopConnection(store, workspace, "paused", "Paused by a workspace member");
      return;
    }
    if (action === "disconnect") {
      stopConnection(store, workspace, "revoked", "Disconnected in Sembrel. Reconnect through the GitHub picker to resume access.");
      return;
    }
    if (action === "delete") {
      if (confirmation !== repo.fullName) throw new Error("Enter the full repository name to confirm deletion.");
      purgeWorkspace(store, workspace);
      return;
    }
    if (action === "branch") {
      const branch = branchName.parse(confirmation);
      if (branch === repo.branch) return;
      const team = String(store.get("SELECT team_id FROM github_repositories WHERE workspace_id=?", workspace)?.team_id);
      if (store.get("SELECT 1 FROM github_repositories WHERE team_id=? AND repository_id=? AND branch=?", team, repo.repository, branch)) {
        throw new Error("This workspace already tracks that branch in another repository entry.");
      }
      store.run("UPDATE github_repositories SET branch=? WHERE workspace_id=?", branch, workspace);
      // Existing knowledge is kept; the next sync compares the new branch tip with the indexed snapshot and queues review.
      if (repo.state === "active") enqueue(store, workspace, `Branch changed to ${branch}`);
      return;
    }
    if (repo.state === "revoked") throw new Error("GitHub access was removed. Restore access on GitHub, then reconnect this repository.");
    if (action === "resume") store.run("UPDATE github_repositories SET state='active', reason=NULL WHERE workspace_id=?", workspace);
    if (action === "sync" && repo.state !== "active") throw new Error("Resume this connection before syncing.");
    enqueue(store, workspace, action === "sync" ? "Manual sync" : "Connection resumed");
  });
}

export interface Check { name: string; ok: boolean; detail: string }

/** Verifies each link the worker depends on, in order, and stops at the first failure with a corrective step. */
export async function diagnoseConnection(github: GitHub, store: Store, workspace: string) {
  const repo = connection(store, workspace);
  if (!repo) throw new Error("This repository has no GitHub connection.");
  const checks: Check[] = [{ name: "Connection state", ok: repo.state === "active",
    detail: repo.state === "active" ? "Sync is enabled." : repo.reason ?? `Connection is ${repo.state}.` }];
  try {
    const token = await github.installationToken(repo.installation, repo.repository);
    checks.push({ name: "Installation access", ok: true, detail: "Minted a read-only token for this repository." });
    const metadata = await github.repository(token, repo.repository);
    checks.push({ name: "Repository", ok: true, detail: `${metadata.full_name} is ${metadata.private ? "private" : "public"}.` });
    const tip = await github.branchTip(token, metadata, repo.branch);
    checks.push({ name: "Branch", ok: true, detail: `${repo.branch} is at ${tip.slice(0, 10)}${tip !== store.workspace(workspace).commit ? " (newer than the index)" : " (already indexed)"}.` });
  } catch (error) {
    const message = error instanceof Error ? error.message : "GitHub request failed.";
    const step = checks.length === 1 ? "Installation access" : checks.length === 2 ? "Repository" : "Branch";
    checks.push({ name: step, ok: false, detail: `${message} ${step === "Installation access"
      ? "Check that the App is still installed and this repository is selected in its installation settings."
      : step === "Repository" ? "The repository may have been deleted, transferred, or removed from the installation."
        : "Check that the branch exists and has a commit, or switch the tracked branch."}` });
  }
  const heartbeat = store.get("SELECT at FROM worker_heartbeats WHERE name='github'");
  const age = heartbeat ? Date.now() - Number(heartbeat.at) : null;
  checks.push({ name: "Sync worker", ok: age !== null && age < 60_000,
    detail: age === null ? "No worker has reported yet. Start `npm run worker`." : age < 60_000 ? "Worker is running."
      : `Last seen ${Math.round(age / 60_000)} minutes ago. Restart the worker process.` });
  return checks;
}

export async function githubEvidence(github: GitHub, store: Store, workspace: string, id: string, index: number, proposal?: string, version?: number) {
  const { source } = evidenceSource(store, workspace, id, index, proposal, version);
  const repo = connection(store, workspace);
  if (!repo || repo.state === "revoked") throw new Error("Reconnect GitHub to read this source excerpt.");
  const token = await github.installationToken(repo.installation, repo.repository);
  const metadata = await github.repository(token, repo.repository);
  const text = await github.blob(token, metadata, source.blob);
  const current = connection(store, workspace);
  if (!current || current.state === "revoked" || current.installation !== repo.installation) throw new Error("GitHub access changed while reading this source.");
  return evidenceExcerpt(source, text);
}
