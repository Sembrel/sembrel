"use client";

import { ArrowLeft, ArrowRight, ArrowUpRight, CircleAlert, CircleCheck, GitBranch, Github, LockKeyhole, RotateCw, Stethoscope } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import type { Team } from "../core/accounts.ts";
import type { Installation, Repository } from "../core/github/client.ts";
import type { Check, Connection, JobSummary } from "../core/github/repositories.ts";
import type { Workspace } from "../core/model.ts";
import { dateLabel, Dialog, hrefFor } from "./ui.tsx";
import { useNavigate } from "./navigation.tsx";

export interface GitHubViewData {
  configured: boolean;
  installUrl: string | null;
  login: string | null;
  callback: string | null;
  connection: Connection | null;
  jobs: JobSummary[];
}

export async function githubRequest<T>(body: Record<string, unknown>, signal?: AbortSignal) {
  const response = await fetch("/api/github", {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body), signal,
  });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(payload.error ?? "Sembrel could not complete this GitHub request.");
  return payload.result as T;
}

type Page = { total: number; items: Installation[] | Repository[] };
const emptyPage: Page = { total: 0, items: [] };
const date = (value: number) => dateLabel(new Date(value).toISOString());

export function GitHubView({ settings, workspace, team }: { settings: GitHubViewData; workspace?: Workspace; team: Team | null }) {
  const [installation, setInstallation] = useState<number | null>(null);
  const [repo, setRepo] = useState<Repository | null>(null);
  const [page, setPage] = useState(1);
  const [revision, setRevision] = useState(0);
  const [loadingKey, setLoadingKey] = useState("");
  const [listing, setListing] = useState<Page>(emptyPage);
  const [listError, setListError] = useState("");
  const [actionError, setActionError] = useState("");
  const [busy, setBusy] = useState(false);
  const router = useRouter();
  const navigate = useNavigate();
  const key = `${settings.login ?? ""}:${installation}:${page}:${revision}`;

  useEffect(() => {
    if (!settings.configured || !settings.login || repo) return;
    const controller = new AbortController();
    const request = installation
      ? githubRequest<{ total_count: number; repositories: Repository[] }>({ action: "repositories", installation, page }, controller.signal)
        .then(result => ({ total: result.total_count, items: result.repositories }))
      : githubRequest<{ total_count: number; installations: Installation[] }>({ action: "installations", page }, controller.signal)
        .then(result => ({ total: result.total_count, items: result.installations }));
    void request.then(result => {
      if (controller.signal.aborted) return;
      setListing(result); setListError(""); setLoadingKey(key);
    }).catch(error => {
      if (controller.signal.aborted) return;
      setListing(emptyPage); setListError((error as Error).message); setLoadingKey(key);
    });
    return () => controller.abort();
  }, [settings.configured, settings.login, repo, installation, page, key]);

  async function perform(operation: () => Promise<void>) {
    setBusy(true); setActionError("");
    try { await operation(); } catch (error) { setActionError((error as Error).message); }
    finally { setBusy(false); }
  }
  const authorize = () => void perform(async () => { window.location.assign(await githubRequest<string>({ action: "authorize" })); });
  function reset(nextInstallation: number | null) {
    setPage(1); setRevision(value => value + 1); setInstallation(nextInstallation); setRepo(null); setActionError("");
  }
  const callbackError = settings.callback === "expired" ? "The authorization session expired. Unlock Sembrel again if needed, then retry."
    : settings.callback === "failed" ? "GitHub authorization did not complete. Check the App configuration and try again."
      : settings.callback === "denied" ? "GitHub authorization was cancelled." : "";

  const canConnect = team && ["owner", "admin"].includes(team.role);
  return <>
    <div className="title-block">
      <h1>GitHub</h1><p>Track a branch and keep its source-backed knowledge current as code changes.</p></div>
    {!canConnect && <p className="box-empty">Only workspace owners and admins can connect repositories. Ask one to add the repository you need.</p>}
     {settings.connection && workspace && <ConnectionPanel key={workspace.id} workspace={workspace}
       initial={settings.connection} initialJobs={settings.jobs} canAdmin={Boolean(canConnect)} canWrite={Boolean(team && team.role !== "viewer")} />}
    <section className="github-picker rail-card">
      <div className="section-heading"><div><h2>Connect a repository</h2>
        <p>Choose a repository from a personal or organization installation.</p></div>
        {settings.login && <span className="gh-account">@{settings.login}</span>}</div>
      {!settings.configured ? <div className="gh-empty"><GitBranch size={20} /><strong>GitHub App setup required</strong>
        <p>Ask the operator of this Sembrel installation to configure the App. Local import is available now.</p>
        <Link className="text-button" href="/docs#github">Read setup instructions <ArrowUpRight size={14} /></Link></div>
        : !canConnect ? <p className="muted">Repository selection requires the admin role in {team?.name ?? "this workspace"}.</p> : <>
          {(callbackError || actionError) && <p role="alert" className="error message">{actionError || callbackError}</p>}
          <div className="gh-toolbar">
            {settings.installUrl && <a className="button" href={settings.installUrl} target="_blank" rel="noreferrer">Install GitHub App <ArrowUpRight size={14} /></a>}
            {!settings.login ? <button className="button primary" disabled={busy} onClick={authorize}><Github size={15} /> Authorize GitHub</button>
              : <>
                <button className="button" disabled={busy} onClick={() => reset(null)}><RotateCw size={14} /> Refresh access</button>
                <button className="button" disabled={busy} onClick={authorize}>Reauthorize</button>
                <button className="text-button" disabled={busy} onClick={() => void perform(async () => {
                  await githubRequest({ action: "forget" }); reset(null); navigate(hrefFor(workspace?.id, "github"), { replace: true, guard: false }); router.refresh();
                })}>Forget account</button>
              </>}
          </div>
          {!settings.login && <p>Install the App on the account that owns the repository, then authorize your GitHub account here.</p>}
          {settings.login && !repo && <>
            {installation && <button className="text-button gh-back" onClick={() => reset(null)}><ArrowLeft size={14} /> All installations</button>}
            <div className="gh-list" aria-live="polite" aria-busy={loadingKey !== key}>
              {loadingKey !== key ? <p>Loading {installation ? "repositories" : "installations"}…</p>
                : listError ? <p role="alert" className="error">{listError}</p>
                  : !listing.items.length ? <p>{installation ? "No repositories are accessible in this installation." : "No installations yet. Install the App or ask an organization owner for access."}</p>
                    : listing.items.map(item => "full_name" in item ? <button key={item.id} onClick={() => setRepo(item)}>
                      {item.private ? <LockKeyhole size={15} /> : <Github size={15} />}<strong>{item.full_name}</strong><code>{item.default_branch}</code><ArrowRight size={14} />
                    </button> : <button key={item.id} disabled={Boolean(item.suspended_at)} onClick={() => reset(item.id)}>
                      <Github size={15} /><strong>{item.account?.login ?? `Installation ${item.id}`}</strong>
                      <small>{item.suspended_at ? "Suspended" : item.account?.type}</small><ArrowRight size={14} /></button>)}
            </div>
            {loadingKey === key && listing.total > 50 && <div className="gh-pagination">
              <button className="button" disabled={page <= 1} onClick={() => setPage(page - 1)}>Previous</button>
              <code>Page {page} · {listing.total} results</code>
              <button className="button" disabled={page >= 20 || page * 50 >= listing.total} onClick={() => setPage(page + 1)}>Next</button>
            </div>}
          </>}
          {repo && installation && <form className="gh-branch" onSubmit={event => {
            event.preventDefault();
            const branch = new FormData(event.currentTarget).get("branch");
            void perform(async () => {
              const connected = await githubRequest<Workspace>({ action: "connect", team: team?.id, installation, repository: repo.id, branch });
              reset(null); navigate(hrefFor(connected.id, "github")); router.refresh();
            });
          }}>
            <div><strong>{repo.full_name}</strong><p>A workspace tracks one branch. The worker starts analysis as soon as you connect.</p></div>
            <label>Branch<input name="branch" defaultValue={repo.default_branch} maxLength={240} required /></label>
            <div className="action-row"><button type="button" className="button" disabled={busy} onClick={() => setRepo(null)}>Back to repositories</button>
              <button className="button primary" disabled={busy}><GitBranch size={15} /> {busy ? "Connecting…" : "Connect and analyze"}</button></div>
          </form>}
        </>}
    </section>
  </>;
}

export function ConnectionPanel({ workspace, initial, initialJobs, canAdmin, canWrite }: {
  workspace: Workspace; initial: Connection; initialJobs: JobSummary[];
  canAdmin: boolean; canWrite: boolean;
}) {
  const [state, setState] = useState<{ connection: Connection | null; jobs: JobSummary[] } | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const [checks, setChecks] = useState<Check[] | null>(null);
  const router = useRouter();
  const navigate = useNavigate();
  const repo = state?.connection ?? initial;
  const jobs = state?.jobs ?? initialJobs;
  const ongoing = jobs.some(job => job.status === "running" || job.status === "queued");
  useEffect(() => {
    const controller = new AbortController();
    const interval = window.setInterval(async () => {
      if (document.visibilityState !== "visible") return;
      try {
        const result = await githubRequest<{ connection: Connection | null; jobs: JobSummary[] }>(
          { action: "status", workspace: workspace.id }, controller.signal);
        if (controller.signal.aborted) return;
        if (!result.connection) { router.replace("/?v=github"); router.refresh(); return; }
        setState(result);
        if (result.jobs.find(job => job.status === "succeeded")?.commit !== workspace.commit) {
          const latest = result.jobs.find(job => job.status === "succeeded")?.commit;
          if (latest) router.refresh();
        }
      } catch {
        // Keep the last successful status and retry on the next tick.
      }
    }, ongoing ? 2_000 : 12_000);
    return () => { controller.abort(); window.clearInterval(interval); };
  }, [ongoing, workspace.id, workspace.commit, router]);

  async function manage(operation: string, confirmation?: string) {
    setBusy(true); setError("");
    try {
      await githubRequest({ action: "manage", workspace: workspace.id, operation, confirmation });
      if (operation === "delete") {
        setConfirm(false); navigate("/?v=github", { replace: true, guard: false }); router.refresh();
      } else {
        setState(await githubRequest({ action: "status", workspace: workspace.id }));
      }
    } catch (error) { setError((error as Error).message); }
    finally { setBusy(false); }
  }
  const current = jobs.find(job => job.status === "running" || job.status === "queued");
  const phase = current?.stage ?? (repo.state === "active" ? jobs[0]?.stage || "Connected" : repo.state === "paused" ? "Paused" : "Access revoked");
  return <section className="rail-card gh-connection">
    <div className="section-heading"><div><h2>{repo.fullName}</h2>
      <p><GitBranch size={13} /> <code>{repo.branch}</code> · {repo.private ? "Private" : "Public"} · Connected by @{repo.connectedBy}</p></div>
      <span className="gh-account">{repo.state}</span></div>
    <div className="gh-phase" role="status"><span className={`signal ${ongoing ? "" : "neutral"}`} /> {phase}
      {workspace.commit && <a className="text-button" href={`https://github.com/${repo.fullName}/commit/${workspace.commit}`} target="_blank" rel="noreferrer">
        <code>{workspace.commit.slice(0, 10)}</code> <ArrowUpRight size={13} /></a>}
    </div>
    {current?.status === "queued" && <p>{current.attempts ? `Next attempt after ${date(current.availableAt)}.` : "Waiting for the instance’s GitHub worker to pick up this job."}</p>}
    {repo.reason && <p className={repo.state === "revoked" ? "error" : "muted"}>{repo.reason}</p>}
    {repo.state === "revoked" && <p>Restore access on GitHub (App installation → Repository access), then reconnect it from the picker below. Existing knowledge is kept.</p>}
    {!confirm && error && <p role="alert" className="error">{error}</p>}
    <div className="gh-toolbar">
      {canWrite && repo.state === "active" && <><button className="button primary" disabled={busy || ongoing} onClick={() => void manage("sync")}>
        <RotateCw size={14} /> {jobs[0]?.status === "failed" ? "Retry sync" : "Check for changes"}</button>
        {canAdmin && <button className="button" disabled={busy} onClick={() => void manage("pause")}>Pause sync</button>}</>}
      {canWrite && repo.state === "paused" && <button className="button primary" disabled={busy} onClick={() => void manage("resume")}>Resume sync</button>}
      <button className="button" disabled={busy} onClick={async () => {
        setBusy(true); setError("");
        try { setChecks(await githubRequest<Check[]>({ action: "diagnose", workspace: workspace.id })); }
        catch (error) { setError((error as Error).message); } finally { setBusy(false); }
      }}><Stethoscope size={14} /> Diagnose</button>
      {workspace.commit && <Link className="text-button" href={hrefFor(workspace.id)}>Open product model <ArrowRight size={14} /></Link>}
    </div>
    {checks && <ol className="diagnostics" aria-label="Connection diagnostics">{checks.map(check => <li key={check.name} className={check.ok ? "ok" : "fail"}>
      {check.ok ? <CircleCheck size={14} /> : <CircleAlert size={14} />}<div><strong>{check.name}</strong><p>{check.detail}</p></div></li>)}</ol>}
    {canAdmin && repo.state !== "revoked" && <form className="branch-form" onSubmit={event => {
      event.preventDefault();
      void manage("branch", String(new FormData(event.currentTarget).get("branch")));
    }}><label>Tracked branch<input name="branch" defaultValue={repo.branch} maxLength={240} required /></label>
      <button className="button" disabled={busy}>Switch branch</button>
      <small>Knowledge is kept; differences on the new branch arrive as reviewable changes.</small></form>}
    {jobs.length > 0 && <div className="gh-history"><h3>Sync history</h3>
      {jobs.map(job => <div key={job.id} className="gh-history-row">
        <span className={`gh-job-status ${job.status}`}>{job.status}</span>
        <div><strong>{job.trigger}</strong>{job.pull && <a className="text-button"
          href={`https://github.com/${repo.fullName}/pull/${job.pull}`} target="_blank" rel="noreferrer">PR #{job.pull} <ArrowUpRight size={12} /></a>}
          <small>{job.error ?? job.stage}</small></div>
        <time>{date(job.finishedAt ?? job.createdAt)}</time>
      </div>)}</div>}
    {canAdmin && <div className="gh-danger action-row">
      {repo.state !== "revoked" && <button className="button" disabled={busy} onClick={() => void manage("disconnect")}>Disconnect, keep knowledge</button>}
      <button className="text-button" disabled={busy} onClick={() => { setError(""); setConfirm(true); }}>Delete repository…</button>
    </div>}
    {confirm && <Dialog title="Delete this repository’s knowledge?" onClose={() => { if (!busy) setConfirm(false); }}>
      <form className="dialog-form" onSubmit={event => {
        event.preventDefault();
        void manage("delete", String(new FormData(event.currentTarget).get("confirmation")));
      }}><p>This permanently removes its product model, proposals, revisions, and sync history from Sembrel. It does not modify the GitHub repository.</p>
        <label>Type <code>{repo.fullName}</code> to confirm<input name="confirmation" required maxLength={180} data-autofocus /></label>
        {error && <p role="alert" className="error">{error}</p>}
        <div className="dialog-actions"><button type="button" className="button" disabled={busy} onClick={() => setConfirm(false)}>Cancel</button>
          <button className="button destructive" disabled={busy}>{busy ? "Deleting…" : "Delete repository"}</button></div></form>
    </Dialog>}
  </section>;
}
