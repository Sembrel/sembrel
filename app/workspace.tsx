"use client";

import type { CurationItem } from "../core/curation.ts";
import type { pendingReviewCounts } from "../core/review-records.ts";

import Link, { useLinkStatus } from "next/link";
import dynamic from "next/dynamic";
import { useRouter } from "next/navigation";
import { ArrowRight, ArrowUpRight, BookOpen, Check, ChevronDown, ChevronRight, ChevronsUpDown, CircleAlert, CircleCheck, Command, CornerDownLeft,
  Database, Download, Link2, MessageSquare, FileCheck2, Focus, FolderGit2, GitBranch, Github, GitPullRequest, LayoutGrid, LockKeyhole, LogOut,
  Network, PanelLeftClose, PanelLeftOpen, Plug2, Plus, Search, Settings2, SunMoon, Trash2, UserRound, Users, Waypoints, X } from "lucide-react";
import { Fragment, useCallback, useEffect, useOptimistic, useState, useTransition } from "react";
import type { MouseEvent as ReactMouseEvent } from "react";
import type { GraphMapOverview } from "../core/graph-delivery.ts";
import type { ReactNode } from "react";
import type { Team, User } from "../core/accounts.ts";
import type { CaptureProposal, WorkRecord } from "../core/capture.ts";
import type { requirementCoverage } from "../core/coverage.ts";
import type { Completeness } from "../core/lifecycle.ts";
import type { IndexSettings, indexActivity, indexHardware } from "../core/index-jobs.ts";
import type { localStatus } from "../core/local-watch.ts";
import type { milestones } from "../core/milestones.ts";
import type { RemoteCredential } from "../core/mcp-access.ts";
import { kinds, searchKnowledge, sourceModeLabel, sourceRevisionLabel } from "../core/model.ts";
import type { Entity, Kind, Proposal, Workspace, WorkspaceData } from "../core/model.ts";
import type { SemanticClaim } from "../core/semantic.ts";
import type { Store } from "../core/store.ts";
import type { usageSummary } from "../core/usage.ts";
import { Account } from "./account.tsx";
import { Changes } from "./changes.tsx";
import { KnowledgeCoverage } from "./knowledge-coverage.tsx";
import { CoverageView } from "./coverage.tsx";
import { CodeUnderstanding } from "./code-understanding.tsx";
import { EntityForm, Explorer } from "./explorer.tsx";
import { GitHubView } from "./github.tsx";
import type { GitHubViewData } from "./github.tsx";
import { Impact } from "./impact.tsx";
import { ProjectIcon, projectName } from "./project-icon.tsx";
import { ProjectAppearanceSettings } from "./project-appearance.tsx";
import { Integrations } from "./integrations.tsx";
import { LargeAtlas } from "./large-atlas.tsx";
import { LinearView } from "./linear.tsx";
import { LocalOpen } from "./local-open.tsx";
import { cleanedIndexOptions, IndexOptions } from "./index-options.tsx";
import { Intelligence } from "./intelligence.tsx";
import type { LinearData } from "./linear.tsx";
import { Maintenance } from "./maintenance.tsx";
import type { ReviewDetails } from "./maintenance.tsx";
import { Atlas } from "./overview.tsx";
import { ProjectContext } from "./project-context.tsx";
import { request } from "./request.ts";
import { AnalysisSettings } from "./semantics.tsx";
import type { AnalysisStatus } from "./semantics.tsx";
import { Members, UsagePanel } from "./team.tsx";
import type { TeamDetails } from "./team.tsx";
import { Dialog, Empty, hrefFor, KindIcon, kindUi, Lockup, Logo } from "./ui.tsx";
import { ActivityMenu } from "./activity.tsx";
import { GraphSkeleton, Problem, ViewSkeleton } from "./loading-ui.tsx";
import { markPending } from "./pending.ts";

/** A link's own pending state, or the shell's tracked destination when the navigation was routed through it. */
function NavigationPending({ active = false }: { active?: boolean }) {
  const { pending } = useLinkStatus();
  return <span className="navigation-pending" role="status">{(pending || active) && <><span className="spinner" /><span className="sr-only">Loading view</span></>}</span>;
}

/** What a same-origin workspace URL points at. Anything else (documents, exports, other routes) is left to the browser. */
type Route = { view: string; workspace: string | null; team: string | null; entity: string | null };
function routeOf(target: string): Route | null {
  const url = new URL(target, window.location.href);
  if (url.origin !== window.location.origin || url.pathname !== "/") return null;
  const params = url.searchParams;
  return { view: params.has("index") ? "index" : params.get("v") ?? "overview", workspace: params.get("w"), team: params.get("t"), entity: params.get("id") };
}
/** A view change still in flight after this long shows the destination's skeleton; faster responses swap straight in. */
const skeletonDelay = 140;

const Graph = dynamic(() => import("./graph.tsx"), { loading: () => <GraphSkeleton stage="Preparing the map renderer" immediate /> });

function RepositoryGraph({ workspace, version, initialFocus }: { workspace: string; version: number; initialFocus?: string }) {
  const [overview, setOverview] = useState<GraphMapOverview>();
  const [error, setError] = useState("");
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    void request<{ data: GraphMapOverview }>({ action: "graph-read", workspace, query: { kind: "overview" } }, controller.signal)
      .then(result => { if (!controller.signal.aborted) { setOverview(result.data); setError(""); } })
      .catch(failure => { if (!controller.signal.aborted) setError(String(failure.message)); });
    return () => controller.abort();
  }, [workspace, version, attempt]);
  // A newer map version keeps the previous graph on screen until its overview arrives.
  if (error && !overview) return <div className="graph-frame"><div className="graph-canvas graph-pending">
    <Problem title="The architecture map could not load" onRetry={() => { setError(""); setAttempt(value => value + 1); }}>{error}</Problem></div></div>;
  if (!overview) return <GraphSkeleton immediate />;
  return <Graph overview={overview} workspace={workspace} initialFocus={initialFocus} request={request} />;
}

type NavItem = { id: string; label: string; icon: typeof LayoutGrid; repo: boolean; key?: string };
const sections: { heading: string | null; items: NavItem[] }[] = [
  { heading: "Explore", items: [{ id: "overview", label: "Product atlas", icon: BookOpen, repo: true, key: "o" },
    { id: "graph", label: "Graph", icon: Network, repo: true, key: "g" },
    ...kinds.map(id => ({ id, label: kindUi[id].label, icon: kindUi[id].icon, repo: true, key: id[0] }))] },
  { heading: "Investigate", items: [{ id: "impact", label: "Task context", icon: Focus, repo: true, key: "i" },
    { id: "project-context", label: "Project context", icon: BookOpen, repo: true }] },
  { heading: "Review", items: [{ id: "changes", label: "Change review", icon: GitPullRequest, repo: true, key: "c" },
    { id: "coverage", label: "Coverage", icon: FileCheck2, repo: true, key: "v" },
    { id: "understanding", label: "Understanding", icon: Waypoints, repo: true, key: "u" },
  ] },
  { heading: "Connect", items: [
    { id: "github", label: "GitHub", icon: Github, repo: false },
    { id: "linear", label: "Linear", icon: Link2, repo: false },
    { id: "integrations", label: "Agents", icon: Plug2, repo: true, key: "a" },
  ] },
  { heading: "Workspace", items: [
    { id: "members", label: "Members", icon: Users, repo: false },
    { id: "settings", label: "Settings", icon: Settings2, repo: false },
  ] },
];
const navItems = [...sections.flatMap(section => section.items), { id: "account", label: "Account", icon: UserRound, repo: false }];
type Modal = "import" | "create" | "edit" | "archive" | "palette" | "team" | "feedback" | null;
const isKind = (value: string): value is Kind => kinds.some(kind => value === kind);

export interface AppProps {
  indexDefaults: IndexSettings;
  indexPreferences: IndexSettings | null;
  indexHardware: ReturnType<typeof indexHardware> | null;
  indexing: ReturnType<typeof indexActivity>;
  largeAtlas: ReturnType<Store["largeAtlas"]> | null;
  initialTask?: string;
  graph: { version: number; counts: { kind: string; total: number }[] } | null;
  repositoryReview: boolean;
  nativePicker: boolean;
  localStatus: ReturnType<typeof localStatus> | null;
  mode: "local" | "hosted"; signedIn: boolean; user: User | null; teams: Team[]; team: Team | null; repositories: Workspace[];
  data: WorkspaceData | null; missing: boolean; view: string; entityId?: string; invite?: string;
  indexLimits: { files: number; mib: number };
  config: { script: string; database: string }; github: GitHubViewData; interpretations: SemanticClaim[]; work: WorkRecord[];
  analysis: AnalysisStatus | null; asOf: number; remoteMcp: string | null; agentCredentials: RemoteCredential[];
  delegatedConcept: { id: string; actor: string; createdAt: number } | null; knowledgeProtected: boolean; captures: CaptureProposal[]; claimQueue: SemanticClaim[]; curation: CurationItem[]; pendingCounts: ReturnType<typeof pendingReviewCounts> | null; coverage: ReturnType<typeof requirementCoverage> | null; teamDetails: TeamDetails | null;
  usage: ReturnType<typeof usageSummary> | null; signInError: string | null;
  checklist: Completeness | null; maintenance: ReviewDetails | null; milestones: ReturnType<typeof milestones>;
  linear: LinearData | null; feedback: { id: string; kind: string; message: string; context: string; status: string }[];
}

function toggleTheme() {
  const existing = document.documentElement.dataset.theme;
  const dark = existing ? existing === "dark" : !window.matchMedia("(prefers-color-scheme: light)").matches;
  const next = dark ? "light" : "dark";
  document.documentElement.dataset.theme = next;
  try { localStorage.setItem("sema-theme", next); } catch {}
}

/** A confirmation that leaves on its own after five seconds, waits while it is hovered or focused, and fades out rather than vanishing. */
function Toast({ message, onDone }: { message: string; onDone: () => void }) {
  const [leaving, setLeaving] = useState(false);
  const [held, setHeld] = useState(false);
  useEffect(() => {
    if (held || leaving) return;
    const timer = setTimeout(() => setLeaving(true), 5_000);
    return () => clearTimeout(timer);
  }, [held, leaving]);
  return <div className={`toast${leaving ? " leaving" : ""}`} role="status" onAnimationEnd={event => { if (event.animationName === "sema-toast-out") onDone(); }}
    onPointerEnter={() => setHeld(true)} onPointerLeave={() => setHeld(false)} onFocus={() => setHeld(true)} onBlur={() => setHeld(false)}>
    <CircleCheck size={14} /><span>{message}</span>
    <button className="icon-button" aria-label="Dismiss message" onClick={() => setLeaving(true)}><X size={13} /></button>
  </div>;
}

function ThemeButton({ side }: { side?: "left" | "right" | "top" }) {
  return <button className="icon-button" aria-label="Toggle light or dark theme" data-tip="Toggle theme" data-tip-side={side} onClick={toggleTheme}>
    <SunMoon size={15} /></button>;
}

type PaletteItem = { key: string; label: string; type: string; icon: ReactNode; run: () => void; hint?: string };
const knowledgeTypes = new Set(Object.values(kindUi).map(item => item.singular as string));

function Palette({ items: base, data, large, onClose, onGo }: { items: PaletteItem[]; data: WorkspaceData | null; large: boolean; onClose: () => void;
  onGo: (target: string) => void; }) {
  const [query, setQuery] = useState("");
  const [selected, setSelected] = useState(0);
  const [results, setResults] = useState<{ query: string; items: ReturnType<Store["conceptsPage"]>; failed?: boolean } | null>(null);
  const [attempt, setAttempt] = useState(0);
  const needle = query.trim().toLowerCase();
  const workspace = data?.workspace.id;
  useEffect(() => {
    if (!large || !workspace || !needle) return;
    const controller = new AbortController();
    const timer = setTimeout(() => {
      void request<ReturnType<Store["conceptsPage"]>>({ action: "knowledge-find", workspace, query: needle }, controller.signal).then(items => {
        if (!controller.signal.aborted) setResults({ query: needle, items });
      }).catch(() => { if (!controller.signal.aborted) setResults({ query: needle, items: [], failed: true }); });
    }, 160);
    return () => { controller.abort(); clearTimeout(timer); };
  }, [large, needle, workspace, attempt]);
  const found = !needle || !data ? [] : large ? results?.query === needle ? results.items : [] :
    searchKnowledge(data.entities, query).slice(0, 10).map(item => ({ ...item, path: item.sources[0]?.path }));
  const matches: PaletteItem[] = found.map(item => ({
    key: item.id, label: item.name, type: kindUi[item.kind].singular, icon: <KindIcon kind={item.kind} />,
    run: () => { onClose(); onGo(hrefFor(workspace, item.kind, item.id)); },
    hint: item.path ?? undefined,
  }));
  const items = [...matches, ...base.filter(item => !needle || `${item.label} ${item.type}`.toLowerCase().includes(needle))].slice(0, 40);
  return <Dialog title="Search & commands" onClose={onClose} compact>
    <div className="palette-input"><Search size={17} /><input data-autofocus aria-label="Search knowledge and commands" role="combobox"
      aria-expanded="true" aria-controls="palette-results" aria-activedescendant={items[selected] ? `palette-item-${selected}` : undefined}
       value={query} maxLength={200} placeholder="Search entities, paths, pages, or actions…" onChange={event => { setQuery(event.target.value); setSelected(0); }}
      onKeyDown={event => {
        if (event.key === "ArrowUp" || event.key === "ArrowDown") {
          event.preventDefault();
          if (!items.length) return;
          const index = (selected + (event.key === "ArrowUp" ? -1 : 1) + items.length) % items.length;
          setSelected(index);
          document.getElementById(`palette-item-${index}`)?.scrollIntoView({ block: "nearest" });
        } else if (event.key === "Enter" && items[selected]) {
          event.preventDefault();
          items[selected].run();
        }
      }} /></div>
    {large && workspace && needle && results?.query !== needle && <p className="page-meta" role="status">Searching knowledge...</p>}
    {large && results?.query === needle && results.failed && <p className="error message" role="alert">Search could not finish.{" "}
      <button type="button" className="button" onClick={() => { setResults(null); setAttempt(value => value + 1); }}>Retry</button></p>}
    <div className="palette-results" id="palette-results" role="listbox">
      {items.length ? items.map((item, index) => {
        // Knowledge matches share one group; everything else is grouped by what it does.
        const group = (entry: PaletteItem) => knowledgeTypes.has(entry.type) ? "Knowledge" : entry.type;
        const heading = index === 0 || group(items[index - 1]) !== group(item) ? group(item) : null;
        return <Fragment key={`${item.type}:${item.key}`}>
          {heading && <div className="palette-group" role="presentation">{heading}</div>}
          <button id={`palette-item-${index}`} role="option" aria-selected={selected === index} className={selected === index ? "selected" : ""}
            onMouseMove={() => { if (selected !== index) setSelected(index); }} onClick={item.run}>
            {item.icon}<span className="palette-label"><strong>{item.label}</strong>{item.hint && <code>{item.hint}</code>}</span>
            {knowledgeTypes.has(item.type) && <small>{item.type}</small>}<CornerDownLeft size={13} className="palette-enter" />
          </button></Fragment>;
      }) : <p>No results. Try a feature name, file path, or page.</p>}
    </div>
    <div className="palette-footer"><span><kbd>↑</kbd><kbd>↓</kbd> Navigate</span><span><kbd>↵</kbd> Open</span><span><kbd>Esc</kbd> Close</span>
      <span className="palette-tip"><kbd>G</kbd> then a letter jumps between views</span></div>
  </Dialog>;
}

/**
 * First run inside a workspace. Rendered without the sidebar or top bar: there is nothing to navigate yet,
 * so the screen is one decision (where the code comes from) and a picture of what that produces.
 */
function Welcome({ props, busy, onImport, onDemo, onLogout, onTeam }: {
  props: AppProps; busy: boolean; onImport: () => void; onDemo: () => void; onLogout: () => void; onTeam: () => void;
}) {
  const { mode, team, teams, user } = props;
  const others = teams.filter(item => item.id !== team?.id);
  return <div className="onboard">
    <header className="onboard-bar">
      <span className="brand"><Lockup height={18} /></span>
      <div className="onboard-bar-actions">
        {user && <Link className="account-chip" href={hrefFor(undefined, "account", undefined, team?.id)}>
          <span className="avatar small">{user.login.slice(0, 1).toUpperCase()}</span>
          <span>{mode === "local" && user.id === "local-operator" ? "Local operator" : user.login}</span></Link>}
        <ThemeButton side="left" />
        <button className="icon-button" data-tip="Sign out" data-tip-side="left" aria-label="Sign out" onClick={onLogout}><LogOut size={15} /></button>
      </div>
    </header>
    <div className="onboard-body">
      <section className="onboard-main" aria-labelledby="onboard-heading">
        <Logo size={36} className="onboard-mark" />
        <h1 id="onboard-heading">{mode === "local" ? "Open a project" : "Start with a repository"}</h1>
        <p className="onboard-lede">{mode === "local" ? "Open local files or connect GitHub" : "Connect a GitHub repository"}{team ? ` for ${team.name}` : ""}.
          Sembrel maps features, systems and tests to their source without running project code.</p>
        <Link className="onboard-primary" href={hrefFor(undefined, "github", undefined, team?.id)}>
          <span className="onboard-icon"><Github size={18} /></span>
          <span className="onboard-copy"><strong>Connect GitHub</strong>
            <small>Install the GitHub App and choose a repository. Access is read-only, and pushes keep the model current.</small></span>
          <span className="button primary">Connect <ArrowRight size={14} /></span>
        </Link>
        <div className="onboard-secondary">
          {mode === "local" && <button type="button" onClick={onImport}><FolderGit2 size={15} />
            <strong>Open a local project</strong><small>Index a folder, selected source files, or a ZIP archive on this machine.</small></button>}
          <button type="button" disabled={busy} onClick={onDemo}><BookOpen size={15} />
            <strong>Explore the sample</strong><small>A labeled Fieldnotes repository, to look around before connecting code.</small></button>
        </div>
        {props.indexing.length > 0 && <div className="rail-card settings-card">
          <div className="rail-label"><Database size={15} /><h2>Indexing activity</h2></div>
          <ul className="maintenance-list">{props.indexing.slice(0, 5).map(item => <li key={item.id}>
            <Link className="text-button" href={`/?index=${item.id}`}><ProjectIcon project={item.project ?? undefined} />{item.project ? projectName(item.project) : item.name} <ArrowRight size={13} /></Link><small>{item.status}</small></li>)}</ul>
        </div>}
      </section>
      <aside className="onboard-visual" aria-labelledby="onboard-model-heading">
        <h2 id="onboard-model-heading">What Sembrel builds from it</h2>
        <ol className="onboard-chain">{kinds.map(kind => <li key={kind} className={kind}><KindIcon kind={kind} size={16} />
          <span><strong>{kindUi[kind].label}</strong><small>{kindUi[kind].description}</small></span></li>)}</ol>
        <p>Each one is linked to the files it came from and to the others it depends on, so an agent can follow the same trail you do.</p>
      </aside>
    </div>
    <footer className="onboard-footer">
      {others.length > 0 && <span>Switch to {others.map(item => <Link key={item.id} href={hrefFor(undefined, "overview", undefined, item.id)}>{item.name}</Link>)}</span>}
      <button type="button" onClick={onTeam}>Create a workspace</button>
      <Link href={hrefFor(undefined, "members", undefined, team?.id)}>Members</Link>
      <Link href={hrefFor(undefined, "settings", undefined, team?.id)}>Settings</Link>
      <Link href="/docs">Documentation</Link>
    </footer>
  </div>;
}

/** Local sign-in is its own screen: no sidebar, no marketing, one field. */
function AuthScreen({ busy, error, onLogin }: { busy: boolean; error: string; onLogin: (key: string) => void }) {
  return <div className="auth-screen">
    <main className="auth-panel" id="main">
      <Logo size={32} className="auth-mark" />
      <header><h1>Unlock Sembrel</h1><p>This installation runs on your machine. Enter its access key to continue.</p></header>
      <form className="auth-form" onSubmit={event => {
        event.preventDefault();
        onLogin(String(new FormData(event.currentTarget).get("key")));
      }}>
        <label htmlFor="local-key">Access key</label>
        <input id="local-key" name="key" type="password" required autoFocus autoComplete="current-password" placeholder="Paste your access key" />
        <button className="button primary" disabled={busy}><LockKeyhole size={14} /> {busy ? "Unlocking…" : "Unlock"}</button>
      </form>
      <p className="auth-hint">Print the key with <code>npm run sembrel -- key</code> in the Sembrel folder.</p>
      {error && <p className="error message" role="alert">{error}</p>}
    </main>
    <footer className="auth-footer"><Lockup height={14} /><span /><Link href="/docs">Documentation</Link><Link href="/about">About</Link><ThemeButton side="left" /></footer>
  </div>;
}

function IndexPerformance({ workspace, current, hardware, busy, mutate }: {
  workspace: Workspace; current: IndexSettings; hardware: AppProps["indexHardware"]; busy: boolean; mutate: Mutate;
}) {
  const remote = workspace.sourceMode === "remote";
  const [settings, setSettings] = useState(current);
  const [graphics, setGraphics] = useState<{ gpu: string; webgl: boolean } | null>(null);
  const router = useRouter();
  return <section className="rail-card settings-card">
    <div className="rail-label"><Database size={16} /><h2>Indexing performance</h2></div>
    {hardware && !remote && <p>{hardware.parallelism} logical CPUs available · {(hardware.memoryMiB / 1024).toFixed(1)} GiB system memory.
      Sembrel schedules up to {hardware.jobSlots} {hardware.jobSlots === 1 ? "job" : "jobs"} and {hardware.maxWorkers} parser workers and lowers concurrency when memory is tight.</p>}
    <form className="dialog-form" onSubmit={event => {
      event.preventDefault();
      void mutate<{ job?: string; waiting: boolean }>({ action: "index-preferences", workspace: workspace.id, settings: cleanedIndexOptions(settings) },
        result => {
          if (result.job) router.push(`/?index=${result.job}`);
          if (!result.waiting) return "Reindex queued.";
          return remote ? "Settings saved. Indexing will use them when sync resumes." : "An index job is already active.";
        });
    }}>
      <details className="index-options"><summary>Project scope and budgets</summary>
        <IndexOptions value={settings} onChange={setSettings} disabled={busy} remote={remote} />
        <button className="button" disabled={busy}>Apply and reindex</button>
      </details>
    </form>
    {!remote && <details className="index-options"><summary>Browser graphics diagnostics</summary>
      <p>Structural indexing runs in CPU workers. The graph draws batched vector layers that the browser composites on the GPU when it can; a separate WebGL or WebGPU renderer is not enabled. This check reports what this browser exposes and does not change any setting.</p>
      <button type="button" className="button" onClick={async () => {
        const canvas = document.createElement("canvas");
        const gl = canvas.getContext("webgl2");
        gl?.getExtension("WEBGL_lose_context")?.loseContext();
        const gpu = (navigator as Navigator & { gpu?: { requestAdapter(): Promise<{ isFallbackAdapter?: boolean; limits: { maxBufferSize: number } } | null> } }).gpu;
        let capability = "WebGPU is unavailable";
        if (gpu) {
          try {
            const adapter = await gpu.requestAdapter();
            capability = adapter ? `${adapter.isFallbackAdapter ? "WebGPU fallback adapter" : "WebGPU adapter available"} · maximum buffer ${Math.floor(adapter.limits.maxBufferSize / 1048576)} MiB`
              : "WebGPU is exposed but no adapter was returned";
          } catch { capability = "WebGPU adapter request failed"; }
        }
        setGraphics({ gpu: capability, webgl: !!gl });
      }}>Check this browser</button>
      {graphics && <p role="status">{graphics.gpu} · WebGL 2 {graphics.webgl ? "available" : "unavailable"}</p>}
    </details>}
  </section>;
}

function Settings({ props, busy, mutate }: { props: AppProps; busy: boolean; mutate: Mutate }) {
  const { data, team, config, analysis, mode, usage } = props;
  const router = useRouter();
  const [confirm, setConfirm] = useState<"repository" | null>(null);
  const canAdmin = team && ["owner", "admin"].includes(team.role);
  return <>
    <div className="title-block"><h1>Settings</h1>
      <p>Repository, analysis, usage, and data controls.</p></div>
    <div className="settings-grid">
      <div>
        {data && <ProjectAppearanceSettings key={`${data.workspace.id}:${data.workspace.appearanceVersion ?? 0}`} project={data.workspace}
          editable={Boolean(canAdmin)} busy={busy} save={appearance => mutate({
            action: "project-appearance", workspace: data.workspace.id, ...appearance,
          }, () => "Project appearance saved.")} />}
        {data && <section className="rail-card settings-card"><div className="rail-label"><GitBranch size={16} /><h2>Repository</h2></div>
           <p>Index limits: {(props.indexPreferences ?? (data.workspace.sourceMode === "remote" ? props.indexDefaults : props.indexLimits)).files.toLocaleString()} eligible files or {(props.indexPreferences ?? (data.workspace.sourceMode === "remote" ? props.indexDefaults : props.indexLimits)).mib} MiB per snapshot. Each file is limited to 256 KiB.</p>
          <strong>{data.workspace.name}</strong>
          <p className="wrapping-code">{props.github.connection ? `${props.github.connection.fullName} · ${props.github.connection.branch}`
            : data.workspace.demo ? "Sample data, generated from bundled files" : mode === "local" ? data.workspace.repo : "Imported repository"}</p>
          <dl className="facts"><dt>ID</dt><dd><code>{data.workspace.id}</code></dd>
            <dt>Source</dt><dd>{sourceModeLabel[data.workspace.sourceMode ?? "detached"]}</dd>
            <dt>Indexed revision</dt><dd><code>{sourceRevisionLabel(data.workspace, 12) ?? "—"}</code></dd></dl>
           <div className="settings-actions">
            <a className="button" href={`/api/export?repository=${data.workspace.id}`}><Download size={14} /> Export repository</a>
            {mode === "local" && (data.workspace.sourceMode === "live" || data.workspace.sourceMode === "committed") &&
              <button className="button" disabled={busy} onClick={() => void mutate({ action: "reveal-project", workspace: data.workspace.id })}>Reveal project</button>}
            {canAdmin && mode === "local" && data.workspace.sourceMode === "committed" && <button className="button" disabled={busy}
              onClick={() => void mutate({ action: "enable-live", workspace: data.workspace.id }, () => "Switched to live files.")}>Use live files</button>}
            {canAdmin && props.localStatus && <button className="button" disabled={busy} onClick={() => void mutate({
              action: "pause-local", workspace: data.workspace.id, paused: !props.localStatus?.paused,
            }, () => props.localStatus?.paused ? "Automatic indexing resumed." : "Automatic indexing paused.")}>
              {props.localStatus.paused ? "Resume automatic indexing" : "Pause automatic indexing"}</button>}
            {canAdmin && <button className="button danger-quiet" onClick={() => setConfirm("repository")}><Trash2 size={14} /> Delete…</button>}
           </div>
          {props.localStatus && <p role="status">
            {props.localStatus.paused ? "Automatic indexing is paused." : props.localStatus.running ? "Automatic indexing is running."
              : <>Automatic indexing is offline. Launch Sembrel with <code>npm run local</code>.</>}
            {props.localStatus.checkedAt && <> Last check: {new Date(props.localStatus.checkedAt).toISOString().replace("T", " ").slice(0, 19)} UTC.</>}
          </p>}
          {props.localStatus?.error && <p className="error" role="alert">{props.localStatus.error}</p>}
          {props.localStatus?.job && <Link className="text-button" href={`/?index=${props.localStatus.job.id}`}>View active indexing job <ArrowRight size={13} /></Link>}
        </section>}
        {canAdmin && data && (data.workspace.sourceMode === "live" || data.workspace.sourceMode === "committed" ||
          (data.workspace.sourceMode === "remote" && props.github.connection?.state !== "revoked")) && <IndexPerformance key={data.workspace.id} workspace={data.workspace}
          current={props.indexPreferences ?? props.indexDefaults} hardware={props.indexHardware} busy={busy} mutate={mutate} />}
        {mode === "local" && <Intelligence workspace={data?.workspace.id} operator={Boolean(canAdmin)} />}
        {props.indexing.length > 0 && <section className="rail-card settings-card">
          <div className="rail-label"><Database size={15} /><h2>Indexing activity</h2></div>
          <ul className="maintenance-list">{props.indexing.map(item => <li key={item.id}>
            <Link className="text-button" href={`/?index=${item.id}`}><ProjectIcon project={item.project ?? undefined} />{item.project ? projectName(item.project) : item.name} <ArrowRight size={13} /></Link><small>{item.status}</small></li>)}</ul>
        </section>}
        <AnalysisSettings status={analysis} />
        {mode === "local" && <section className="rail-card settings-card"><div className="rail-label"><Database size={16} /><h2>Local storage</h2></div>
          <p>SQLite on this machine. Back it up with <code>npm run sembrel -- backup FILE</code>.</p><code className="wrapping-code">{config.database}</code>
        </section>}
      </div>
       <aside>{usage && <UsagePanel usage={usage} />}
         {canAdmin && <section className="rail-card settings-card"><div className="rail-label"><MessageSquare size={16} /><h2>Workspace feedback</h2></div>
           {!props.feedback.length && <p>No feedback submitted.</p>}
           <ul className="maintenance-list">{props.feedback.map(item => <li key={item.id}><strong>{item.kind}</strong>
             <p>{item.message}</p><small>{item.context} · {item.status}</small>
             {item.status === "open" && <button className="text-button" disabled={busy} onClick={() => void mutate({
               action: "resolve-feedback", team: team.id, id: item.id,
             }, () => "Feedback resolved.")}>Resolve</button>}</li>)}</ul></section>}
        {team && <section className="rail-card settings-card"><div className="rail-label"><Download size={16} /><h2>Workspace data</h2></div>
          <p>Export every repository’s knowledge, revisions, and review history as JSON. Credentials and tokens are never included.</p>
          <a className="button" href={`/api/export?team=${team.id}`}><Download size={14} /> Export workspace</a></section>}
      </aside>
    </div>
    {confirm && data && <Dialog title="Delete this repository?" onClose={() => { if (!busy) setConfirm(null); }}>
      <form className="dialog-form" onSubmit={event => {
        event.preventDefault();
        void mutate({ action: "delete-repository", workspace: data.workspace.id, confirmation: new FormData(event.currentTarget).get("confirmation") },
          () => { setConfirm(null); router.push(hrefFor(undefined, "overview", undefined, team?.id)); return "Repository deleted."; });
      }}><p>This permanently removes its knowledge, revisions, proposals, credentials, and sync history from Sembrel. Source repositories are not modified.</p>
        <label>Type <code>{data.workspace.name}</code> to confirm<input name="confirmation" required data-autofocus /></label>
        <div className="dialog-actions"><button className="button" type="button" onClick={() => setConfirm(null)}>Cancel</button>
          <button className="button destructive" disabled={busy}>Delete repository</button></div></form>
    </Dialog>}
  </>;
}

/** `scope` names one item (a review proposal); the mutation then leaves the rest of the screen usable. */
export type Mutate = <T>(body: Record<string, unknown>, done?: (value: T) => string | void, options?: { scope?: string }) => Promise<boolean>;

export function WorkspaceApp(props: AppProps) {
  const { signedIn, user, teams, team, repositories, view, entityId, github, asOf, mode } = props;
  const data = props.data;
  const router = useRouter();
  const workspace = data?.workspace;
  // Every shell navigation runs in one tracked transition. The optimistic destination exists exactly while it is in
  // flight, so the sidebar, tabs and content can acknowledge a click at once and settle when the view commits.
  const [navigating, startNavigation] = useTransition();
  const [destination, setDestination] = useOptimistic<string | null>(null);
  const navigate = useCallback((target: string) => startNavigation(() => { setDestination(target); router.push(target); }), [router, setDestination]);
  const [observed, setObserved] = useState<{ workspace: string; status: NonNullable<AppProps["localStatus"]> }>();
  const watchStatus = observed?.workspace === workspace?.id ? observed?.status ?? props.localStatus : props.localStatus;
  const kind = isKind(view) ? view : null;
  const active = navItems.find(item => item.id === view) ?? navItems[0];
  const section = sections.find(group => group.items.some(item => item.id === active.id));
  const entity = data?.entities.find(item => item.id === entityId && item.kind === kind);
  const pending = props.pendingCounts?.total ?? 0;
  const [modal, setModal] = useState<Modal>(null);
  const [collapsed, setCollapsed] = useState(false);
  const [mobileOpen, setMobileOpen] = useState(false);
  const [menu, setMenu] = useState<"team" | "repository" | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const show = useCallback((next: Modal) => { setModal(next); setError(""); setNotice(""); }, [setModal, setError, setNotice]);
  const href = useCallback((target: string, id?: string) => {
    return hrefFor(workspace?.id, target, id, team?.id);
  }, [workspace?.id, team?.id]);

  useEffect(() => {
    const id = workspace?.id;
    if (!id || !props.localStatus || mode !== "local") return;
    const controller = new AbortController();
    let published = props.localStatus.snapshot;
    let last = JSON.stringify(props.localStatus);
    let timer = setTimeout(poll, 5000);
    async function poll() {
      if (!document.hidden) {
        try {
          const status = await request<NonNullable<AppProps["localStatus"]>>({ action: "local-status", workspace: id }, controller.signal);
          if (controller.signal.aborted) return;
          const signature = JSON.stringify(status);
          if (signature !== last) { last = signature; setObserved({ workspace: id!, status }); }
          if (status.snapshot !== published) { published = status.snapshot; router.refresh(); }
        } catch { /* The next poll rechecks access and retries. */ }
      }
      if (!controller.signal.aborted) timer = setTimeout(poll, 5000);
    }
    return () => { controller.abort(); clearTimeout(timer); };
  }, [mode, router, props.localStatus, workspace?.id]);

  useEffect(() => {
    let leader = 0;
    function shortcuts(event: KeyboardEvent) {
      const typing = event.target instanceof HTMLElement && (event.target.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(event.target.tagName));
      if (signedIn && (event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k") { event.preventDefault(); show("palette"); return; }
      if (event.key === "Escape") { setMenu(null); setMobileOpen(false); }
      if (typing || event.metaKey || event.ctrlKey || event.altKey || !signedIn || document.querySelector("dialog[open]")) return;
      if (event.key === "/") { event.preventDefault(); show("palette"); return; }
      if (event.key.toLowerCase() === "g" && Date.now() - leader >= 1_200) { leader = Date.now(); return; }
      if (Date.now() - leader < 1_200) {
        const target = navItems.find(item => item.key === event.key.toLowerCase());
        if (target && (!target.repo || workspace)) { event.preventDefault(); navigate(href(target.id)); }
        leader = 0;
      }
    }
    window.addEventListener("keydown", shortcuts);
    return () => window.removeEventListener("keydown", shortcuts);
  }, [show, signedIn, navigate, href, workspace]);

  // Pending navigation: which view and project the person asked for, before the server has answered.
  const pendingRoute = destination ? routeOf(destination) : null;
  const switchingProject = Boolean(pendingRoute && (pendingRoute.workspace ? pendingRoute.workspace !== workspace?.id
    : pendingRoute.team ? pendingRoute.team !== team?.id : false));
  const changingView = Boolean(pendingRoute && pendingRoute.view !== view);
  const [revealed, setRevealed] = useState<string | null>(null);
  useEffect(() => {
    if (!destination || !changingView || switchingProject) return;
    const timer = setTimeout(() => setRevealed(destination), skeletonDelay);
    return () => clearTimeout(timer);
  }, [destination, changingView, switchingProject]);
  // Another project's content never stays on screen under the new project's name: switching replaces it at once.
  const skeleton = pendingRoute && (switchingProject || (changingView && revealed === destination)) ? pendingRoute : null;
  const destinationProject = switchingProject && pendingRoute?.workspace ? repositories.find(item => item.id === pendingRoute.workspace) : undefined;

  const onShellClick = (event: ReactMouseEvent) => {
    if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    const anchor = event.target instanceof Element ? event.target.closest("a[href]") : null;
    if (!(anchor instanceof HTMLAnchorElement) || (anchor.target && anchor.target !== "_self") || anchor.hasAttribute("download")) return;
    const route = routeOf(anchor.href);
    if (!route) return;
    // Links within the current view (the reader trail, concept rows) keep their own history and scroll behaviour.
    const crossing = route.view !== view || (route.workspace ? route.workspace !== workspace?.id : Boolean(route.team && route.team !== team?.id));
    if (!crossing) return;
    event.preventDefault();
    const url = new URL(anchor.href);
    navigate(url.pathname + url.search + url.hash);
  };

  const [scoped, setScoped] = useState<string[]>([]);
  const mutate: Mutate = async (body, done, options) => {
    const scope = options?.scope;
    // A scoped mutation (one review item) blocks only a repeat on that item; everything else blocks other mutations.
    if (scope ? busy || scoped.includes(scope) : busy) return false;
    const settle = markPending();
    if (scope) setScoped(list => [...list, scope]); else setBusy(true);
    setError(""); setNotice("");
    try {
      const value = await request<Parameters<NonNullable<typeof done>>[0]>(body);
      const message = done?.(value);
      if (message) setNotice(message);
      router.refresh();
      return true;
    } catch (error) {
      setError((error as Error).message);
      return false;
    } finally {
      if (scope) setScoped(list => list.filter(item => item !== scope)); else setBusy(false);
      settle();
    }
  };
  const go = (target: string) => { show(null); setMenu(null); setMobileOpen(false); navigate(target); };
  const onImport = () => { setMobileOpen(false); setMenu(null); show("import"); };
  const onCreate = () => show("create");
  const onDemo = () => void mutate<Workspace>({ action: "demo", team: team?.id }, result => { go(hrefFor(result.id)); });
  const onSync = () => void mutate<{ changed?: number; job?: string }>({ action: "sync", workspace: workspace?.id }, result =>
    result.job ? "Index update queued. Your current atlas remains available." : result.changed
      ? `Indexed ${result.changed} changed ${result.changed === 1 ? "file" : "files"}.` : "No eligible files changed.");
  const onReview = (proposal: Proposal, status: "accepted" | "dismissed") => void mutate<Proposal>(
    { action: "review", workspace: workspace?.id, id: proposal.id, editVersion: proposal.editVersion, status }, () => `Proposal ${status}.`, { scope: proposal.id });
  const onLogout = () => void mutate({ action: "logout" }, () => { router.replace("/"); });
  const pageError = !modal ? error : "";
  const needsRepo = active.repo || kind;
  const canWrite = Boolean(team && team.role !== "viewer");

  const paletteItems: PaletteItem[] = [
    ...navItems.filter(item => !item.repo || workspace).map(item => ({ key: item.id, label: item.label, type: "Go to",
      icon: <item.icon size={15} />, run: () => go(href(item.id)) })),
    ...repositories.filter(item => item.id !== workspace?.id).map(item => ({ key: item.id, label: projectName(item), type: "Repository",
      icon: <ProjectIcon project={item} />, run: () => go(hrefFor(item.id)) })),
    ...teams.filter(item => item.id !== team?.id).map(item => ({ key: item.id, label: item.name, type: "Workspace",
      icon: <Users size={15} />, run: () => go(hrefFor(undefined, "overview", undefined, item.id)) })),
    ...(canWrite && workspace ? [{ key: "new", label: "New entity", type: "Action", icon: <Plus size={15} />, run: onCreate }] : []),
    ...(entity && canWrite ? [
      { key: "edit", label: `Edit ${entity.name}`, type: "Action", icon: <Settings2 size={15} />, run: () => show("edit") },
      { key: "focus", label: `Focus ${entity.name} in graph`, type: "Action", icon: <Network size={15} />, run: () => go(hrefFor(workspace?.id, "graph", entity.id)) },
      { key: "impact", label: `Trace impact of ${entity.name}`, type: "Action", icon: <Focus size={15} />, run: () => go(href("impact")) },
    ] : []),
    ...(!github.connection && canWrite && (workspace?.repo || workspace?.sourceMode === "live") ? [{ key: "sync", label: "Check for changes", type: "Action", icon: <GitPullRequest size={15} />, run: () => { show(null); onSync(); } }] : []),
    { key: "connect", label: "Connect a GitHub repository", type: "Action", icon: <Github size={15} />, run: () => go(href("github")) },
    ...(mode === "local" ? [{ key: "import", label: "Open a local project", type: "Action", icon: <FolderGit2 size={15} />, run: onImport }] : []),
    { key: "team", label: "Create a workspace", type: "Action", icon: <Plus size={15} />, run: () => show("team") },
    { key: "docs", label: "Documentation", type: "Help", icon: <BookOpen size={15} />, run: () => go("/docs") },
    { key: "feedback", label: "Send feedback", type: "Help", icon: <MessageSquare size={15} />, run: () => show("feedback") },
    { key: "theme", label: "Toggle light or dark theme", type: "Preferences", icon: <SunMoon size={15} />, run: () => { show(null); toggleTheme(); } },
    { key: "logout", label: "Sign out", type: "Preferences", icon: <LogOut size={15} />, run: () => { show(null); onLogout(); } },
  ];

  const title = entity ? entity.name : view === "account" ? "Account" : signedIn ? (workspace || !active.repo ? active.label : "Get started") : "Local access";
  // The destination the shell acknowledges while a navigation is in flight: its nav item, tabs and title.
  const target = pendingRoute && (changingView || switchingProject) ? navItems.find(item => item.id === pendingRoute.view) ?? null : null;
  const targetSection = target ? sections.find(group => group.items.some(item => item.id === target.id)) : undefined;
  const shownSection = skeleton ? targetSection : section;
  const indexJob = watchStatus?.job ?? props.indexing.find(job => job.workspace === workspace?.id && ["running", "queued", "paused", "failed"].includes(job.status)) ?? null;

  if (!signedIn) return <AuthScreen busy={busy} error={pageError} onLogin={key => void mutate({ action: "login", key })} />;

  // Until a repository exists the shell has nothing to navigate, so onboarding takes the whole window.
  const onboarding = Boolean(team && !repositories.length && needsRepo);
  const shownProject = destinationProject ?? workspace;

  return <div className={`app-shell ${collapsed ? "sidebar-collapsed" : ""} ${mobileOpen ? "mobile-sidebar-open" : ""} ${onboarding ? "focus-mode" : ""}`}
    onClickCapture={onShellClick}>
    <aside className="sidebar" aria-label="Workspace navigation">
      <div className="brand-row"><Link className="brand-mark" href={hrefFor(workspace?.id, undefined, undefined, team?.id)} aria-label="Sembrel home"><Lockup height={14} /></Link>
        {team && <div className="switcher team-switcher">
            <button className="switch-button team" aria-expanded={menu === "team"} aria-haspopup="menu" onClick={() => setMenu(menu === "team" ? null : "team")}>
              <span className="switch-text"><strong>{team.name}</strong></span>
              <ChevronDown size={12} />
            </button>
            {menu === "team" && <div className="switch-menu" role="menu">
              <span>Workspaces</span>
              {teams.map(item => <Link role="menuitem" key={item.id} href={hrefFor(undefined, "overview", undefined, item.id)}
                onClick={() => { setMenu(null); setMobileOpen(false); }} aria-current={item.id === team.id ? "page" : undefined}>
                <span className="avatar small">{item.name.slice(0, 1).toUpperCase()}</span><strong>{item.name}</strong>
                <small>{item.personal ? "personal" : item.role}</small>{item.id === team.id && <Check size={13} />}</Link>)}
              <button role="menuitem" onClick={() => { setMenu(null); show("team"); }}><Plus size={14} /> Create workspace</button>
            </div>}
          </div>}
        <button className="icon-button collapse-button" data-tip="Collapse sidebar" aria-label="Collapse sidebar" onClick={() => setCollapsed(true)}><PanelLeftClose size={15} /></button>
      </div>
      {signedIn && team && <div className="sidebar-content">
          <div className="switcher">
            <button className="switch-button repository" aria-expanded={menu === "repository"} aria-haspopup="menu" onClick={() => setMenu(menu === "repository" ? null : "repository")}>
              <ProjectIcon project={shownProject ?? undefined} watch={!destinationProject} />
              <span className="switch-text"><strong>{shownProject ? projectName(shownProject) : "No repository"}</strong>
                 <small>{destinationProject ? "Opening…" : github.connection ? `${github.connection.branch} · ${github.connection.state}` : workspace ? sourceModeLabel[workspace.sourceMode ?? "detached"] : `${repositories.length} repositories`}</small></span>
              {destinationProject ? <span className="spinner" aria-hidden="true" /> : <ChevronsUpDown size={13} />}
            </button>
            {menu === "repository" && <div className="switch-menu" role="menu">
              <span>Repositories in {team.name}</span>
              {repositories.map(item => <Link role="menuitem" key={item.id} href={hrefFor(item.id)} onClick={() => { setMenu(null); setMobileOpen(false); }}
                aria-current={item.id === workspace?.id ? "page" : undefined}><ProjectIcon project={item} /><strong>{projectName(item)}</strong>
                {item.demo ? <small>sample</small> : null}{item.id === workspace?.id && <Check size={13} />}</Link>)}
               {!repositories.length && <p className="switch-empty">No repositories yet.</p>}
               {props.indexing.filter(job => ["running", "queued", "paused", "failed"].includes(job.status)).map(job =>
                 <Link role="menuitem" key={job.id} href={`/?index=${job.id}`} onClick={() => setMenu(null)}>
                   <ProjectIcon project={repositories.find(item => item.id === job.workspace)} /><strong>{job.project ? projectName(job.project) : job.name}</strong><small>{job.status}</small></Link>)}
              {canWrite && <Link role="menuitem" href={href("github")} onClick={() => setMenu(null)}><Github size={14} /> Connect from GitHub</Link>}
               {mode === "local" && canWrite && <button role="menuitem" onClick={onImport}><FolderGit2 size={14} /> Open local project</button>}
            </div>}
          </div>
        <nav className="navigation" aria-label="Sections">
          {sections.filter(group => workspace || !group.items[0].repo).map(group => {
            const item = group.items[0];
            return <Link key={item.id} href={href(item.id)}
              aria-current={section === group ? "location" : undefined} data-destination={targetSection === group ? "" : undefined}
              onClick={() => { setMobileOpen(false); setNotice(""); setError(""); }}>
              <item.icon size={16} strokeWidth={1.75} /><span>{group.heading === "Connect" ? "Connections" : group.heading === "Workspace" ? "Workspace" : item.label}</span>
              <NavigationPending active={targetSection === group} />
              {item.id === "changes" && pending > 0 ? <small className="count" aria-label={`${pending} pending`}>{pending}</small>
                : item.key && <kbd className="nav-key" aria-hidden="true">G<span>{item.key.toUpperCase()}</span></kbd>}
            </Link>;
          })}
        </nav>
      </div>}
      <div className="sidebar-footer">
        {signedIn && user ? <Link className="account-chip" href={href("account")} aria-current={view === "account" ? "page" : undefined}>
          <span className="avatar small">{user.login.slice(0, 1).toUpperCase()}</span><span>{mode === "local" && user.id === "local-operator" ? "Local operator" : user.login}</span></Link>
          : <span />}
        <div className="sidebar-tools">
          <Link className="icon-button" href="/docs" aria-label="Documentation" data-tip="Documentation" data-tip-side="top"><BookOpen size={15} /></Link>
          <ThemeButton side="top" />
        </div>
      </div>
    </aside>
    <div className="shell-body">
      <header className="topbar">
        {navigating && <div className="route-progress" aria-hidden="true" />}
        <div className="breadcrumb">
          <button className="icon-button expand-button" aria-label="Expand sidebar" data-tip="Expand sidebar" data-tip-side="right" onClick={() => setCollapsed(false)}><PanelLeftOpen size={16} /></button>
          <button className="icon-button mobile-sidebar-button" aria-label="Toggle sidebar" aria-expanded={mobileOpen} onClick={() => setMobileOpen(!mobileOpen)}><PanelLeftOpen size={16} /></button>
          {shownProject && needsRepo ? <span className="breadcrumb-workspace">{projectName(shownProject)}</span> : team && <span className="breadcrumb-workspace">{team.name}</span>}
          <ChevronRight size={12} />
          {skeleton && target ? <strong>{target.label}</strong> : entity ? <><Link href={href(kind ?? "overview")}>{active.label}</Link><ChevronRight size={12} />
            <strong>{entity.name}</strong></> : <strong>{title}</strong>}
        </div>
         <div className="top-actions">
          {navigating && <span role="status" data-navigation-pending><span className="spinner" /><span className="sr-only">Loading view</span></span>}
          {workspace && !switchingProject && <ActivityMenu workspace={workspace.id} team={team?.id} index={indexJob} snapshot={watchStatus?.snapshot ?? null} />}
          {signedIn && <button className="search-trigger" aria-label="Search and commands" aria-keyshortcuts="Control+K Meta+K" onClick={() => show("palette")}>
            <Search size={14} /><span>Search or jump to…</span><kbd className="ctrl-shortcut">Ctrl K</kbd><kbd className="mac-shortcut"><Command size={10} aria-hidden="true" />K</kbd></button>}
          {signedIn && workspace && canWrite && <button className="icon-button" data-tip="New entity" aria-label="New entity" onClick={onCreate}><Plus size={16} /></button>}
          {signedIn && team && <button className="icon-button" data-tip="Send feedback" data-tip-side="left" aria-label="Send feedback" onClick={() => show("feedback")}><MessageSquare size={15} /></button>}
        </div>
      </header>
      <main className="main" id="main" aria-busy={navigating || undefined}
        data-view={skeleton ? (isKind(skeleton.view) ? (skeleton.entity ? "entity" : "kind") : skeleton.view) : kind ? (entity ? "entity" : "kind") : active.id}>
        {!onboarding && shownSection && shownSection.items.length > 1 && <nav className="lens-nav" aria-label={`${shownSection.heading} views`}>
          {shownSection.items.filter(item => workspace || !item.repo).map(item => <Link key={item.id} href={href(item.id, ["overview", "graph"].includes(item.id) ? entityId : undefined)}
            aria-current={(skeleton ? skeleton.view : view) === item.id ? "page" : undefined} data-destination={target?.id === item.id && !skeleton ? "" : undefined}>
            {isKind(item.id) && <KindIcon kind={item.id} size={13}/>}
            {item.id === "overview" ? "Reader" : item.id === "changes" ? "Inbox" : item.label}<NavigationPending active={target?.id === item.id} />
             {isKind(item.id) && data && !skeleton && !switchingProject && <span className="lens-count">{props.largeAtlas
              ? props.largeAtlas.counts.find(entry => entry.kind === item.id)?.total ?? 0
              : props.graph ? props.graph.counts.find(entry => entry.kind === item.id)?.total ?? 0
                : data.entities.filter(entry => entry.kind === item.id).length}</span>}</Link>)}
        </nav>}
        {pageError && signedIn && <div className="error message" role="alert"><CircleAlert size={14} /><span>{pageError}</span></div>}
        {notice && !modal && <Toast key={notice} message={notice} onDone={() => setNotice("")} />}
        {skeleton ? <ViewSkeleton view={skeleton.view} entity={Boolean(skeleton.entity)} immediate route /> : <>
        {signedIn && props.invite && <section className="invite-banner" aria-label="Invitation">
          <Users size={16} /><div><strong>You’ve been invited to a workspace.</strong><p>Accepting adds you with the role chosen by its administrator.</p></div>
          <button className="button primary" disabled={busy} onClick={() => void mutate<Team>({ action: "accept-invitation", token: props.invite },
            result => { go(hrefFor(undefined, "overview", undefined, result.id)); return `Joined ${result.name}.`; })}>Accept invitation</button>
        </section>}
        {team && !repositories.length && needsRepo && <Welcome props={props} busy={busy} onImport={onImport} onDemo={onDemo}
          onLogout={onLogout} onTeam={() => show("team")} />}
        {signedIn && props.missing && needsRepo && <Empty title="Repository not found"><p>It may have been deleted, or you may not have access.</p>
          <Link className="text-button" href={hrefFor(undefined, "overview", undefined, team?.id)}>Back to {team?.name} <ArrowRight size={13} /></Link></Empty>}
         {signedIn && view === "github" && <GitHubView settings={github} workspace={workspace} team={team} />}
         {signedIn && view === "linear" && team && props.linear && <LinearView key={`${team.id}:${workspace?.id ?? ""}`}
           team={team} data={data} linear={props.linear} request={request} github={github.connection?.fullName} />}
        {signedIn && view === "account" && user && <Account user={user} teams={teams} mode={mode} busy={busy} mutate={mutate} onLogout={onLogout} />}
        {signedIn && view === "members" && team && props.teamDetails && <Members team={team} user={user!} details={props.teamDetails} mode={mode}
          busy={busy} mutate={mutate} asOf={asOf} />}
        {signedIn && view === "settings" && <Settings props={{ ...props, localStatus: watchStatus }} busy={busy} mutate={mutate} />}
           {data && active.id === "overview" && (props.largeAtlas
             ? <LargeAtlas workspace={data.workspace} data={props.largeAtlas} busy={busy} canWrite={canWrite} onSync={onSync} />
             : <Atlas key={workspace?.id} data={data} focus={entityId} remote={github.connection} jobs={github.jobs} busy={busy}
               request={request} canWrite={canWrite} onSync={onSync} onCreate={onCreate} />)}
        {workspace && props.graph && active.id === "graph" && <RepositoryGraph key={`${workspace.id}:${entityId ?? ""}`}
          workspace={workspace.id} version={props.graph.version} initialFocus={entityId} />}
          {workspace && active.id === "impact" && <Impact key={`${workspace.id}:${entityId ?? ""}`} initialTask={props.initialTask} workspace={workspace} request={request} repositories={repositories} />}
        {workspace && active.id === "project-context" && <ProjectContext key={workspace.id} workspace={workspace.id} canWrite={canWrite} canAdmin={team?.role === "owner" || team?.role === "admin"} />}
        {data && active.id === "coverage" && <>
          <CoverageView key={data.workspace.id} workspace={data.workspace.id} revision={asOf} />
          <KnowledgeCoverage key={data.workspace.id} workspace={data.workspace.id} />
        </>}
        {data && active.id === "understanding" && <CodeUnderstanding key={data.workspace.id} workspace={data.workspace.id} canAdmin={team?.role === "owner" || team?.role === "admin"} />}
         {workspace && active.id === "integrations" && <Integrations key={workspace.id} workspace={workspace} config={props.config} request={request}
           remoteUrl={props.remoteMcp} credentials={props.agentCredentials} asOf={asOf} mode={mode} role={team?.role ?? "viewer"}
           firstContext={Boolean(props.milestones["agent.first_context"])} />}
         {data && active.id === "changes" && <Changes key={data.workspace.id} data={data} remote={github.connection} jobs={github.jobs} busy={busy}
           captures={props.captures} claimQueue={props.claimQueue} curation={props.curation} pendingCounts={props.pendingCounts} canWrite={canWrite} canAdmin={team?.role === "owner" || team?.role === "admin"} onSync={onSync} onReview={onReview} request={request} asOf={asOf}
           mutate={mutate} maintenance={props.maintenance && <Maintenance workspace={data.workspace.id} revision={asOf} details={props.maintenance}
             canWrite={canWrite} busy={busy} error={error} mutate={mutate} />}
          onSchedule={(id, defer) => void mutate({ action: "schedule-proposal", workspace: workspace?.id, id, defer },
            () => defer ? "Deferred for 24 hours." : "Returned to inbox.", { scope: id })} />}
        {data && kind && (entityId && !entity ? <Empty title="Entity not found"><Link className="text-button" href={href(kind)}>Browse {kindUi[kind].label.toLowerCase()} <ArrowUpRight size={13} /></Link></Empty>
           : <Explorer key={`${data.workspace.id}:${kind}:${entityId ?? ""}`} data={data} kind={kind} entity={entity} busy={busy} request={request}
             canWrite={canWrite} interpretations={props.interpretations} analysis={props.analysis} work={props.work}
             checklist={props.checklist} mutate={mutate} error={error} knowledgeProtected={props.knowledgeProtected} delegatedActor={props.delegatedConcept?.actor}
             onProtection={team?.role === "owner" || team?.role === "admin" ? item => void mutate({
               action: "protect-concept", workspace: data.workspace.id, id: item.id, enabled: !props.knowledgeProtected,
             }, () => props.knowledgeProtected ? "Agent protection removed." : "Concept protected from delegated changes.") : undefined}
             onArchive={() => show("archive")}
            coverage={entity && props.coverage ? props.coverage.requirements.find(item => item.id === entity.id) ?? null : null}
            onAnalyze={item => void mutate<{ cached: boolean; claims: SemanticClaim[] }>({ action: "semantic", workspace: data.workspace.id, id: item.id },
              result => result.cached ? "This revision already has an analysis result." : result.claims.length ? "Interpretations are ready for review." : "The provider found no supported interpretations.")}
            onInterpretationReview={(item, claim, status) => void mutate({ action: "semantic-review", workspace: data.workspace.id, id: item.id, claim, status },
              () => `Interpretation ${status}.`)}
             onCreate={onCreate} onEdit={() => show("edit")} onVerify={item => void mutate(
               { action: "verify", workspace: data.workspace.id, id: item.id, version: item.version }, () => item.kind === "requirement" ? "Requirement intent approved." : "Entity verified.")}
            onLink={(item, target, label, remove) => mutate({ action: "link", workspace: data.workspace.id, id: item.id, target, label, remove },
              () => remove ? "Relationship removed." : "Relationship added.")} />)}
        </>}
      </main>
    </div>
      {modal === "palette" && <Palette items={paletteItems} data={data} large={Boolean(props.largeAtlas || props.graph || props.repositoryReview || (data && !data.entities.length))} onClose={() => show(null)} onGo={navigate} />}
     {modal === "feedback" && team && <Dialog title="Send feedback" onClose={() => { if (!busy) show(null); }}>
       <form className="dialog-form" onSubmit={event => {
         event.preventDefault();
         const fields = new FormData(event.currentTarget);
         void mutate({ action: "feedback", team: team.id, workspace: workspace?.id, target: entity?.id, view,
           kind: fields.get("kind"), message: fields.get("message") },
         () => { show(null); return "Feedback sent to your workspace administrators."; });
       }}><p>Your workspace administrators can read this report. Describe what you expected to happen and what happened instead.</p>
         <label>Category<select name="kind" defaultValue={entity ? "incorrect-knowledge" : view === "impact" ? "retrieval" : "bug"}>
           <option value="incorrect-knowledge">Incorrect knowledge</option><option value="retrieval">Missing or irrelevant context</option>
           <option value="confusing">Confusing interaction</option><option value="bug">Bug</option><option value="other">Other</option>
         </select></label>
         <label>What happened?<textarea name="message" required minLength={8} maxLength={2000} rows={4} data-autofocus /></label>
         {error && <p className="error" role="alert">{error}</p>}
         <div className="dialog-actions"><button className="button primary" disabled={busy}>Send report</button></div>
       </form>
     </Dialog>}
     {modal === "archive" && data && entity && <Dialog title="Archive this entity?" onClose={() => { if (!busy) show(null); }}>
       <div className="dialog-form"><p><strong>{entity.name}</strong> will be hidden from search, graph, and agent context. You can restore it from Changes.</p>
         {error && <p className="error" role="alert">{error}</p>}
         <div className="dialog-actions"><button className="button primary" disabled={busy} onClick={() => void mutate({
           action: "archive", workspace: data.workspace.id, id: entity.id,
         }, () => { go(href(entity.kind)); return "Entity archived."; })}>Archive entity</button></div></div>
     </Dialog>}
    {modal === "team" && <Dialog title="Create a workspace" onClose={() => show(null)}>
      <form className="dialog-form" onSubmit={event => {
        event.preventDefault();
        void mutate<Team>({ action: "create-team", name: new FormData(event.currentTarget).get("name") },
          result => { go(hrefFor(undefined, "overview", undefined, result.id)); return `Created ${result.name}.`; });
      }}><p>Workspaces group repositories and the people who curate them. You become the owner.</p>
        <label>Name<input name="name" required maxLength={80} data-autofocus placeholder="e.g. Platform team" /></label>
        {error && <p role="alert" className="error">{error}</p>}
        <div className="dialog-actions"><button className="button" type="button" onClick={() => show(null)}>Cancel</button>
          <button className="button primary" disabled={busy}>Create workspace</button></div>
      </form>
    </Dialog>}
    {modal === "import" && team && <LocalOpen team={team.id} native={props.nativePicker} request={request} defaults={props.indexDefaults}
      onClose={() => show(null)} onIndex={id => go(`/?index=${id}`)} onOpen={id => { go(hrefFor(id)); router.refresh(); }} />}
    {(modal === "create" || modal === "edit") && data && <Dialog title={modal === "edit" ? "Edit entity" : "New knowledge entity"} onClose={() => show(null)}>
      {error && <p role="alert" className="error dialog-error">{error}</p>}
      <EntityForm entity={modal === "edit" ? entity : undefined} defaultKind={kind ?? "feature"} entities={props.repositoryReview ? [] : data.entities} workspace={data.workspace.id} busy={busy}
        onSubmit={fields => void mutate<Entity>({ action: modal, workspace: data.workspace.id, id: entity?.id, fields }, result => {
          go(hrefFor(data.workspace.id, result.kind, result.id)); return modal === "edit" ? "Revision saved." : "Entity created.";
        })} />
    </Dialog>}
  </div>;
}
