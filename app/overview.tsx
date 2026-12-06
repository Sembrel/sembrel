"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import type { CSSProperties, FocusEvent, KeyboardEvent as ReactKeyboardEvent, PointerEvent as ReactPointerEvent } from "react";
import { ArrowLeft, ArrowRight, ArrowUpRight, ChevronRight, CircleAlert, CircleCheck, CircleDashed, CornerDownRight, CornerUpLeft, FileCode2,
  GitCommitHorizontal, Network, Plus, ScanLine, Search, Sparkles } from "lucide-react";
import type { Connection, JobSummary } from "../core/github/repositories.ts";
import { concernLabels, kinds, sourceModeLabel, sourceRevisionLabel } from "../core/model.ts";
import type { Entity, Kind, Relationship, WorkspaceData } from "../core/model.ts";
import { CopyButton, dateLabel, Empty, hrefFor, KindIcon, kindUi, Status } from "./ui.tsx";
import { EvidenceDialog, useEvidence, type Request } from "./evidence.tsx";
import { useNavigate } from "./navigation.tsx";

const indexKey = "sema-atlas-index";
const indexLimits = { min: 208, max: 420, initial: 268 };

/* ---------- Exploration trail ----------
 * The concepts read in this tab, per repository, with a position for back and forward. It lives outside React
 * so it survives switching to the graph and back. Arriving at the entry just before or after the current one
 * moves along the trail instead of branching, which keeps it in step with the browser's own back and forward. */
type Trail = { ids: string[]; index: number };
const noTrail: Trail = { ids: [], index: -1 };
const trails = new Map<string, Trail>();
const jumps = new Map<string, number>();
const listeners = new Set<() => void>();
const subscribe = (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; };

function visit(workspace: string, id: string) {
  const trail = trails.get(workspace) ?? noTrail;
  const jump = jumps.get(workspace);
  jumps.delete(workspace);
  if (trail.ids[trail.index] === id) return;
  let next: Trail;
  if (jump !== undefined && trail.ids[jump] === id) next = { ...trail, index: jump };
  else if (trail.ids[trail.index - 1] === id) next = { ...trail, index: trail.index - 1 };
  else if (trail.ids[trail.index + 1] === id) next = { ...trail, index: trail.index + 1 };
  else { const ids = [...trail.ids.slice(0, trail.index + 1), id].slice(-60); next = { ids, index: ids.length - 1 }; }
  trails.set(workspace, next);
  listeners.forEach(listener => listener());
}

function useTrail(workspace: string, id?: string) {
  const trail = useSyncExternalStore(subscribe, () => trails.get(workspace) ?? noTrail, () => noTrail);
  useEffect(() => { if (id) visit(workspace, id); }, [workspace, id]);
  return trail;
}

/** Explorer rows for one kind: alphabetical, nested under a parent of the same kind when the parent is visible. */
function treeRows(items: Entity[]) {
  const ids = new Set(items.map(item => item.id));
  const children = new Map<string, Entity[]>();
  for (const item of items) if (item.parentId && ids.has(item.parentId)) (children.get(item.parentId) ?? children.set(item.parentId, []).get(item.parentId)!).push(item);
  const rows: { item: Entity; depth: number }[] = [];
  const descending = (a: Entity, b: Entity) => b.name.localeCompare(a.name);
  const stack = items.filter(item => !item.parentId || !ids.has(item.parentId)).sort(descending).map(item => ({ item, depth: 0 }));
  while (stack.length) {
    const { item, depth } = stack.pop()!;
    rows.push({ item, depth });
    for (const child of (children.get(item.id) ?? []).sort(descending)) stack.push({ item: child, depth: Math.min(depth + 1, 6) });
  }
  return rows;
}

/** Opens a relationship preview below its row, or above it when the row sits near the bottom of the reader. */
function placePreview(event: ReactPointerEvent<HTMLAnchorElement> | FocusEvent<HTMLAnchorElement>) {
  const row = event.currentTarget;
  const limit = row.closest(".atlas-reader")?.getBoundingClientRect().bottom ?? window.innerHeight;
  row.dataset.flip = row.getBoundingClientRect().bottom + 172 > limit ? "up" : "down";
}

function Relation({ edge, other, outgoing, href, repeat, sameOrigin, previous, degree }: {
  edge: Relationship; other: Entity; outgoing: boolean; href: string; repeat: boolean; sameOrigin: boolean; previous: boolean; degree: number;
}) {
  const summary = other.description || other.observed || other.expected;
  const source = other.sources[0];
  const verb = <span className="relation-verb">{edge.label}{!outgoing && <span> this</span>}</span>;
  return <Link scroll={false} data-scroll="preserve" className={`relation ${outgoing ? "out" : "in"}${repeat ? " repeat" : ""}${sameOrigin ? " same-origin" : ""}${previous ? " is-previous" : ""}`} href={href}
    onPointerEnter={placePreview} onFocus={placePreview}>
    <span className="relation-tick" aria-hidden="true" />
    {outgoing && verb}
    <span className="relation-target"><KindIcon kind={other.kind} size={14} /><strong>{other.name}</strong>
      {!outgoing && verb}
      {previous && <span className="relation-previous"><CornerUpLeft size={11} aria-hidden="true" />Previous</span>}</span>
    <span className="relation-origin"><i className={`origin ${edge.origin}`} aria-hidden="true" />{edge.origin === "manual" ? "Authored" : "Observed"}</span>
    <ChevronRight size={14} className="relation-go" aria-hidden="true" />
    <span className="relation-preview" aria-hidden="true">
      <span className="preview-kicker"><KindIcon kind={other.kind} size={12} />{kindUi[other.kind].singular}<Status value={other.verification} /></span>
      <strong>{other.name}</strong>
      {summary && <span className="preview-text">{summary}</span>}
      <span className="preview-foot"><span>{degree} {degree === 1 ? "connection" : "connections"}</span>
        {source && <code>{source.path.split("/").at(-1)}:{source.line}</code>}</span>
    </span>
  </Link>;
}

export function Atlas({ data, focus, remote, jobs, busy, canWrite, onSync, onCreate, request }: {
  data: WorkspaceData; focus?: string; remote: Connection | null; jobs: JobSummary[];
  busy: boolean; canWrite: boolean; onSync: () => void; onCreate: () => void; request: Request;
}) {
  const { entities, relationships, workspace, proposals } = data;
  const [filter, setFilter] = useState("");
  const [closed, setClosed] = useState<Set<Kind>>(new Set());
  const [limits, setLimits] = useState<Partial<Record<Kind, number>>>({});
  const router = useRouter();
  const navigate = useNavigate();
  const evidence = useEvidence(request);
  const shell = useRef<HTMLElement>(null);
  const reader = useRef<HTMLDivElement>(null);
  const byId = useMemo(() => new Map(entities.map(item => [item.id, item])), [entities]);
  const degree = useMemo(() => {
    const counts = new Map<string, number>();
    for (const edge of relationships) for (const id of new Set([edge.from, edge.to])) counts.set(id, (counts.get(id) ?? 0) + 1);
    return counts;
  }, [relationships]);
  const pendingIds = useMemo(() => new Set(proposals.filter(item => item.status === "pending").map(item => item.entityId)), [proposals]);
  const current = byId.get(focus ?? "") ?? (workspace.demo ? entities.find(item => item.kind === "requirement" && item.verification === "verified" && degree.has(item.id))
    ?? entities.find(item => item.kind === "feature" && degree.has(item.id)) ?? entities[0] : undefined);
  const featured = !current ? entities.toSorted((a, b) => Number(a.extracted) - Number(b.extracted) ||
    (degree.get(b.id) ?? 0) - (degree.get(a.id) ?? 0)).slice(0, 8) : [];
  const trail = useTrail(workspace.id, current?.id);
  const needle = filter.trim().toLowerCase();
  const visible = needle ? entities.filter(item => `${item.name} ${item.kind} ${item.sources[0]?.path ?? ""}`.toLowerCase().includes(needle)) : entities;
  const job = !workspace.commit && jobs.find(item => ["queued", "running"].includes(item.status));
  const href = (view: string, id?: string) => hrefFor(workspace.id, view, id);
  const back = trail.ids[trail.index - 1], forward = trail.ids[trail.index + 1];
  const previous = back && byId.has(back) ? back : undefined;
  const next = forward && byId.has(forward) ? forward : undefined;

  function travel(index: number) {
    const id = trail.ids[index];
    if (!id || !byId.has(id)) return;
    jumps.set(workspace.id, index);
    navigate(href("overview", id), { scroll: false });
  }

  useEffect(() => {
    if (!job) return;
    const timer = setInterval(() => { if (!document.hidden) router.refresh(); }, 4000);
    return () => clearInterval(timer);
  }, [job, router]);
  // The explorer width is a layout preference: applied to the DOM directly so it never causes a re-render.
  useEffect(() => {
    const saved = Number(localStorage.getItem(indexKey));
    if (saved >= indexLimits.min && saved <= indexLimits.max) shell.current?.style.setProperty("--index-width", `${saved}px`);
  }, []);
  // A new concept starts at the top of the reader, and the index scrolls just enough to keep it in view.
  useEffect(() => {
    reader.current?.scrollTo({ top: 0 });
    shell.current?.querySelector(".atlas-item[aria-current]")?.scrollIntoView({ block: "nearest" });
  }, [current?.id]);
  // [ and ] walk the trail, like back and forward in an editor.
  useEffect(() => {
    function keys(event: KeyboardEvent) {
      const typing = event.target instanceof HTMLElement && (event.target.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(event.target.tagName));
      if (typing || event.metaKey || event.ctrlKey || event.altKey || document.querySelector("dialog[open]")) return;
      if (event.key === "[" && previous) { event.preventDefault(); travel(trail.index - 1); }
      if (event.key === "]" && next) { event.preventDefault(); travel(trail.index + 1); }
    }
    window.addEventListener("keydown", keys);
    return () => window.removeEventListener("keydown", keys);
  });

  function resize(width: number) {
    const value = Math.round(Math.min(indexLimits.max, Math.max(indexLimits.min, width)));
    shell.current?.style.setProperty("--index-width", `${value}px`);
    try { localStorage.setItem(indexKey, String(value)); } catch {}
    return value;
  }
  function drag(event: ReactPointerEvent<HTMLDivElement>) {
    const start = event.clientX;
    const width = shell.current?.querySelector<HTMLElement>(".atlas-index")?.offsetWidth ?? indexLimits.initial;
    const handle = event.currentTarget;
    handle.setPointerCapture(event.pointerId);
    const move = (pointer: PointerEvent) => { handle.setAttribute("aria-valuenow", String(resize(width + pointer.clientX - start))); };
    const stop = () => { handle.removeEventListener("pointermove", move); handle.removeEventListener("pointerup", stop); shell.current?.classList.remove("resizing"); };
    shell.current?.classList.add("resizing");
    handle.addEventListener("pointermove", move);
    handle.addEventListener("pointerup", stop);
  }
  /** Arrow keys walk a list like a file tree; Home and End jump to its ends. Collapsed groups are skipped. */
  function walk(selector: string) {
    return (event: ReactKeyboardEvent<HTMLElement>) => {
      if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) return;
      const stops = Array.from(event.currentTarget.querySelectorAll<HTMLElement>(selector)).filter(stop => !stop.closest("[inert]"));
      const index = stops.indexOf(document.activeElement as HTMLElement);
      const target = event.key === "Home" ? 0 : event.key === "End" ? stops.length - 1
        : Math.min(stops.length - 1, Math.max(0, index + (event.key === "ArrowDown" ? 1 : -1)));
      event.preventDefault();
      stops[target]?.focus();
    };
  }

  const edges = current ? relationships.filter(edge => edge.from === current.id || edge.to === current.id) : [];
  const order = (a: Relationship, b: Relationship, side: "from" | "to") => a.label.localeCompare(b.label)
    || (byId.get(a[side])?.name ?? "").localeCompare(byId.get(b[side])?.name ?? "");
  const outgoing = edges.filter(edge => edge.from === current?.id && byId.has(edge.to)).toSorted((a, b) => order(a, b, "to"));
  const incoming = edges.filter(edge => edge.to === current?.id && edge.from !== current?.id && byId.has(edge.from)).toSorted((a, b) => order(a, b, "from"));
  const parent = current?.parentId ? byId.get(current.parentId) : undefined;
  const children = current ? entities.filter(item => item.parentId === current.id) : [];
  const approved = current?.kind === "requirement" && current.verification === "verified";
  const crumbs = trail.ids.map((id, index) => ({ id, index })).slice(Math.max(0, trail.index - 3), Math.max(0, trail.index)).filter(item => byId.has(item.id));
  const intent = approved ? { tone: "ok", label: "Approved by a person", icon: CircleCheck }
    : current?.expected ? { tone: "warn", label: "Not yet approved", icon: CircleAlert } : { tone: "none", label: "Not documented", icon: CircleDashed };
  const observed = current?.sources.length ? { tone: "none", label: `${current.sources.length} source ${current.sources.length === 1 ? "reference" : "references"}`, icon: FileCode2 }
    : { tone: "warn", label: "No source evidence", icon: CircleAlert };

  return <section className="atlas" ref={shell} aria-label="Product atlas">
    <h1 className="sr-only">Product atlas</h1>
    <aside className="atlas-index" aria-label="Concepts">
      <div className="atlas-index-head">
        <label className="atlas-filter"><Search size={14} /><input aria-label="Filter concepts" placeholder="Filter concepts" value={filter}
          onChange={event => setFilter(event.target.value)} onKeyDown={event => {
            if (event.key === "Escape" && filter) { event.stopPropagation(); setFilter(""); }
            if (event.key === "ArrowDown") { event.preventDefault(); shell.current?.querySelector<HTMLElement>(".atlas-collapse:not([inert]) .atlas-item")?.focus(); }
          }} /></label>
        {canWrite && <button className="icon-button" data-tip="New entity" aria-label="New entity" onClick={onCreate}><Plus size={15} /></button>}
      </div>
      {job && <p className="atlas-job" role="status"><span className="spinner" /> {job.stage}</p>}
      {!workspace.commit && !job && jobs[0]?.status === "failed" && <p className="atlas-job error" role="alert">{jobs[0].error ?? "Initial analysis failed."}</p>}
      <nav className="atlas-tree" aria-label="Concept index" onKeyDown={walk(".atlas-group, .atlas-item")}>
        {kinds.map(kind => {
          const items = visible.filter(item => item.kind === kind);
          if (!items.length) return null;
            const open = !closed.has(kind) || Boolean(needle);
            const limit = limits[kind] ?? 120;
            const rows = treeRows(items);
            const listed = rows.slice(0, limit);
            const selected = rows.findIndex(row => row.item.id === current?.id);
            if (selected >= limit) listed.push(rows[selected]);
          return <section key={kind} className="atlas-section">
            <button className="atlas-group" aria-expanded={open} onClick={() => setClosed(previousSet => {
              const nextSet = new Set(previousSet); if (nextSet.has(kind)) nextSet.delete(kind); else nextSet.add(kind); return nextSet;
            })}><ChevronRight size={12} className="atlas-caret" />{kindUi[kind].label}<span>{items.length}</span></button>
            <div className="atlas-collapse" data-open={open} inert={!open}><ul>{listed.map(({ item, depth }) =>
              <li key={item.id} style={{ "--depth": depth } as CSSProperties}>
                <Link scroll={false} data-scroll="preserve" className="atlas-item" href={href("overview", item.id)} aria-current={item.id === current?.id ? "page" : undefined}>
                  <KindIcon kind={item.kind} size={14} /><span>{item.name}</span>
                  {pendingIds.has(item.id) && <i className="atlas-attention" title="Update awaiting review" />}
                </Link></li>)}
              {rows.length > listed.length && <li><button className="text-button" onClick={() => setLimits(previous => ({ ...previous, [kind]: limit + 120 }))}>Show more ({rows.length - listed.length} remaining)</button></li>}
            </ul></div>
          </section>;
        })}
        {!visible.length && <p className="atlas-none">{needle ? "No concepts match." : "Nothing indexed yet."}</p>}
      </nav>
      <footer className="atlas-source">
        <span className="atlas-source-name">{remote?.fullName ?? sourceModeLabel[workspace.sourceMode ?? "detached"]}
          {sourceRevisionLabel(workspace, 7) && <code>{sourceRevisionLabel(workspace, 7)}</code>}</span>
        {remote ? <Link className="icon-button" href={href("github")} aria-label="Sync activity" data-tip="Sync activity" data-tip-side="top"><ScanLine size={14} /></Link>
          : (workspace.repo || workspace.sourceMode === "live") && canWrite ? <button className="icon-button" disabled={busy} onClick={onSync} aria-label="Check for changes" data-tip="Check for changes" data-tip-side="top">
            {busy ? <span className="spinner" /> : <ScanLine size={14} />}</button> : null}
      </footer>
    </aside>
    <div className="atlas-splitter" role="separator" aria-orientation="vertical" aria-label="Resize concept index" tabIndex={0}
      aria-valuemin={indexLimits.min} aria-valuemax={indexLimits.max} onPointerDown={drag}
      onDoubleClick={() => resize(indexLimits.initial)}
      onKeyDown={event => {
        if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
        event.preventDefault();
        const width = shell.current?.querySelector<HTMLElement>(".atlas-index")?.offsetWidth ?? indexLimits.initial;
        event.currentTarget.setAttribute("aria-valuenow", String(resize(width + (event.key === "ArrowRight" ? 16 : -16))));
      }} />
    <div className="atlas-reader" ref={reader}>
      {current && <div className="reader-bar">
        <div className="reader-nav">
          <button className="icon-button" disabled={!previous} onClick={() => travel(trail.index - 1)} aria-keyshortcuts="["
            aria-label={previous ? `Back to ${byId.get(previous)!.name}` : "Back"} data-tip={previous ? `Back to ${byId.get(previous)!.name}  [` : "Back"} data-tip-side="right">
            <ArrowLeft size={15} /></button>
          <button className="icon-button" disabled={!next} onClick={() => travel(trail.index + 1)} aria-keyshortcuts="]"
            aria-label={next ? `Forward to ${byId.get(next)!.name}` : "Forward"} data-tip={next ? `Forward to ${byId.get(next)!.name}  ]` : "Forward"} data-tip-side="right">
            <ArrowRight size={15} /></button>
        </div>
        <ol className="reader-trail" aria-label="Recently explored">
          {!workspace.demo && <li><Link scroll={false} data-scroll="preserve" className="reader-crumb" href={href("overview")}><span>Project</span></Link><ChevronRight size={12} /></li>}
          {crumbs.map(({ id, index }) => <li key={`${id}:${index}`}><button className="reader-crumb" onClick={() => travel(index)}>
            <KindIcon kind={byId.get(id)!.kind} size={12} /><span>{byId.get(id)!.name}</span></button><ChevronRight size={12} aria-hidden="true" /></li>)}
          <li className="reader-current" aria-current="page"><KindIcon kind={current.kind} size={12} /><span>{current.name}</span></li>
        </ol>
        <label className="atlas-picker"><span className="sr-only">Open concept</span>
          <select value={current.id} onChange={event => navigate(href("overview", event.target.value), { scroll: false })}>
            {kinds.map(kind => <optgroup key={kind} label={kindUi[kind].label}>{entities.filter(item => item.kind === kind).map(item =>
              <option key={item.id} value={item.id}>{item.name}</option>)}</optgroup>)}</select></label>
      </div>}
      {current ? <article className="atlas-page" key={current.id} aria-labelledby="concept-title">
          <header className="concept-head">
            <div className="concept-kicker"><KindIcon kind={current.kind} size={14} /><span>{kindUi[current.kind].singular}</span>
              {current.category && <><i aria-hidden="true">·</i><span>{concernLabels[current.category]}</span></>}
              {parent && <><i aria-hidden="true">·</i><Link scroll={false} data-scroll="preserve" href={href("overview", parent.id)}>in {parent.name}</Link></>}</div>
            <h2 id="concept-title">{current.name}</h2>
            {current.description && <p className="concept-lead">{current.description}</p>}
            <div className="concept-actions">
              <Link className="button primary" href={href("impact", current.id)}><Sparkles size={14} /> Retrieve task context</Link>
              <Link className="button" href={href("graph", current.id)}><Network size={14} /> Graph</Link>
              <Link className="button" href={href(current.kind, current.id)}>Full record <ArrowUpRight size={13} /></Link>
              <span className="concept-state"><Status value={current.verification} label={approved ? "Intent approved" : undefined} />
                {pendingIds.has(current.id) && <Link className="concept-pending" href={href("changes")}>Update awaiting review</Link>}</span>
            </div>
          </header>

          <section className="compare" aria-label="Intent and implementation">
            <div className={`compare-side intended ${current.expected ? "" : "empty"}`}>
              <h3>Intended<span className={`compare-state ${intent.tone}`}><intent.icon size={12} aria-hidden="true" />{intent.label}</span></h3>
              {current.expected ? <p>{current.expected}</p> : <p>No intended behavior recorded yet.{" "}
                <Link className="text-button" href={href(current.kind, current.id)}>{canWrite ? "Document what must stay true" : "Open the full record"}</Link></p>}
            </div>
            <div className={`compare-side observed ${current.observed ? "" : "empty"}`}>
              <h3>Observed<span className={`compare-state ${observed.tone}`}><observed.icon size={12} aria-hidden="true" />{observed.label}</span></h3>
              <p>{current.observed || "Nothing observed in the indexed snapshot."}</p>
              {current.sources.length > 0 && <button className="compare-source" onClick={() => void evidence.open(current.sources[0].path, workspace.id, current.id, 0)}>
                <FileCode2 size={13} /><code>{current.sources[0].path}<span>:{current.sources[0].line}</span></code></button>}
            </div>
          </section>

          <section className="connections" aria-labelledby="connections-heading" onKeyDown={walk(".relation")}>
            <div className="block-head"><h3 id="connections-heading">Connections</h3><span>{outgoing.length + incoming.length}</span></div>
            {outgoing.length + incoming.length === 0 ? <p className="block-empty">No relationships recorded. Links observed in source and links people author appear here.</p> : <>
              {outgoing.length > 0 && <div className="relation-group out"><h4><KindIcon kind={current.kind} size={13} />From this {kindUi[current.kind].singular.toLowerCase()}<span>{outgoing.length}</span></h4>
                {outgoing.map((edge, index) => <Relation key={`${edge.to}:${edge.label}:${edge.origin}`} edge={edge} other={byId.get(edge.to)!} outgoing
                  href={href("overview", edge.to)} repeat={index > 0 && outgoing[index - 1].label === edge.label} sameOrigin={index > 0 && outgoing[index - 1].origin === edge.origin} previous={edge.to === previous}
                  degree={degree.get(edge.to) ?? 0} />)}</div>}
              {incoming.length > 0 && <div className="relation-group in"><h4><KindIcon kind={current.kind} size={13} />Pointing here<span>{incoming.length}</span></h4>
                {incoming.map((edge, index) => <Relation key={`${edge.from}:${edge.label}:${edge.origin}`} edge={edge} other={byId.get(edge.from)!} outgoing={false}
                  href={href("overview", edge.from)} repeat={index > 0 && incoming[index - 1].label === edge.label} sameOrigin={index > 0 && incoming[index - 1].origin === edge.origin} previous={edge.from === previous}
                  degree={degree.get(edge.from) ?? 0} />)}</div>}
            </>}
          </section>

        <aside className="atlas-context" aria-label="Evidence and structure">
          <section><h3 className="inspector-head">Source<span>{current.sources.length}</span></h3>
            {current.sources.length ? current.sources.map((source, index) => <button className="source-ref" key={`${source.path}:${index}`}
              onClick={() => void evidence.open(source.path, workspace.id, current.id, index)}>
              <code><span className="source-dir">{source.path.includes("/") ? source.path.slice(0, source.path.lastIndexOf("/") + 1) : ""}</span>{source.path.split("/").at(-1)}<span>:{source.line}</span></code>
               <small><GitCommitHorizontal size={12} />{sourceRevisionLabel(source, 7) ?? "sample"}</small>
              <FileCode2 size={13} className="source-open" aria-hidden="true" /></button>)
              : <p className="block-empty">No linked files.</p>}
          </section>
          {(parent || children.length > 0) && <section><h3 className="inspector-head">Structure</h3>
            {parent && <Link scroll={false} data-scroll="preserve" className="structure-row" href={href("overview", parent.id)}><KindIcon kind={parent.kind} size={14} /><span>{parent.name}</span><small>Parent</small></Link>}
            {children.map(child => <Link scroll={false} data-scroll="preserve" key={child.id} className="structure-row child" href={href("overview", child.id)}>
              <CornerDownRight size={13} className="structure-branch" /><KindIcon kind={child.kind} size={14} /><span>{child.name}</span></Link>)}
          </section>}
          <section><h3 className="inspector-head">Record</h3>
            <dl className="record-facts">
              <dt>Revision</dt><dd>{current.version}</dd>
              <dt>Updated</dt><dd>{dateLabel(current.updatedAt).slice(0, 10)}</dd>
              <dt>Origin</dt><dd>{current.extracted ? "Extracted from source" : "Written in Sembrel"}</dd>
              <dt>ID</dt><dd className="record-id"><code title={current.id}>{current.id.slice(0, 8)}</code>
                <CopyButton value={current.id} label="Copy stable ID" copied="ID copied" iconOnly className="icon-button" side="left" /></dd>
            </dl>
          </section>
        </aside>
      </article> : entities.length ? <article className="atlas-page">
        <header className="concept-head"><h2 id="project-title">{workspace.name}</h2>
          <p className="concept-lead">{sourceModeLabel[workspace.sourceMode ?? "detached"]} · {data.syncs[0]?.indexed ?? 0} indexed files · {entities.length} concepts</p>
          <div className="concept-actions">
            <Link className="button primary" href={href("integrations")}><Sparkles size={14} /> Connect a coding agent</Link>
            <Link className="button" href={href("graph")}><Network size={14} /> Graph</Link>
            {pendingIds.size > 0 && <Link className="button" href={href("changes")}>{pendingIds.size} {pendingIds.size === 1 ? "update" : "updates"} to review</Link>}
          </div>
        </header>
        <section className="connections">
          <div className="block-head"><h3>Start exploring</h3></div>
          <p className="block-empty">{entities.some(item => !item.extracted)
            ? "Explore recorded intent and the implementation it connects to."
            : "Sembrel has indexed the structure. Product capabilities and rules have not been documented yet."}</p>
          {featured.map(item => <Link key={item.id} className="structure-row" scroll={false} data-scroll="preserve" href={href("overview", item.id)}>
            <KindIcon kind={item.kind} size={14} /><span>{item.name}</span><small>{kindUi[item.kind].singular}</small></Link>)}
        </section>
        <aside className="atlas-context"><section><h3 className="inspector-head">Project knowledge</h3><dl className="record-facts">
          <dt>Approved requirements</dt><dd>{entities.filter(item => item.kind === "requirement" && item.verification === "verified").length}</dd>
          <dt>Decisions</dt><dd>{entities.filter(item => item.kind === "decision").length}</dd>
          <dt>Last indexed</dt><dd>{workspace.syncedAt ? dateLabel(workspace.syncedAt) : "—"}</dd>
        </dl></section></aside>
      </article> : <div className="atlas-page"><Empty title={job ? "Indexing the first snapshot" : "No concepts yet"}>
        {job ? "Concepts appear here as soon as analysis finishes." : canWrite ? <>Index a repository or <button className="text-button" onClick={onCreate}>add the first entity</button>.</> : "Nothing has been indexed for this repository."}
      </Empty></div>}
    </div>
    {evidence.evidence && <EvidenceDialog evidence={evidence.evidence} onClose={evidence.close} />}
  </section>;
}
