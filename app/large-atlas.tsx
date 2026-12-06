"use client";

import Link from "next/link";
import { ArrowLeft, ArrowRight, Network, ScanLine, Search } from "lucide-react";
import type { Workspace } from "../core/model.ts";
import { sourceModeLabel } from "../core/model.ts";
import type { Store } from "../core/store.ts";
import { dateLabel, hrefFor, KindIcon, kindUi } from "./ui.tsx";
import { useNavigate } from "./navigation.tsx";

export function LargeAtlas({ workspace, data, onSync, busy, canWrite }: {
  workspace: Workspace; data: ReturnType<Store["largeAtlas"]>; onSync: () => void; busy: boolean; canWrite: boolean;
}) {
  const navigate = useNavigate();
  const total = data.counts.reduce((sum, item) => sum + item.total, 0);
  const href = (query: string, page = 0) => {
    const params = new URLSearchParams({ w: workspace.id });
    if (query) params.set("q", query);
    if (page) params.set("p", String(page));
    return `/?${params.toString()}`;
  };
  return <section className="atlas-reader large-atlas" aria-label="Product atlas">
    <article className="atlas-page">
      <header className="concept-head"><h1>{workspace.name}</h1>
        <p className="concept-lead">{sourceModeLabel[workspace.sourceMode ?? "detached"]} · {data.files.toLocaleString()} files · {total.toLocaleString()} concepts</p>
        <div className="concept-actions">
          <Link className="button primary" href={hrefFor(workspace.id, "integrations")}>Connect an agent</Link>
          <Link className="button" href={hrefFor(workspace.id, "graph")}><Network size={14} /> Graph</Link>
          {canWrite && workspace.sourceMode === "live" && <button className="button" onClick={onSync} disabled={busy}><ScanLine size={14} /> Check for changes</button>}
        </div>
      </header>
      <section className="connections" aria-label="Project concepts">
        <div className="block-head"><h2>Find a concept</h2></div>
        <form key={data.query} className="large-atlas-search" role="search" onSubmit={event => {
          event.preventDefault(); navigate(href(String(new FormData(event.currentTarget).get("q")).trim()));
        }}>
          <input name="q" aria-label="Search all project concepts" defaultValue={data.query} placeholder="Search concepts, behavior, and file paths" maxLength={200} />
          <button className="button" type="submit"><Search size={14} /> Search</button>
        </form>
        {data.results.map(item => <Link key={item.id} className="structure-row" href={hrefFor(workspace.id, "overview", item.id)}>
          <KindIcon kind={item.kind} size={14} /><span>{item.name}</span><small>{item.path ?? kindUi[item.kind].singular}</small></Link>)}
        {!data.results.length && <p className="block-empty">No concepts match this page.</p>}
        <nav className="large-atlas-pages" aria-label="Concept pages">
          {data.page > 0 && <Link className="button" href={href(data.query, data.page - 1)}><ArrowLeft size={14} /> Previous</Link>}
          <span className="muted">Page {data.page + 1}</span>
          {data.more && <Link className="button" href={href(data.query, data.page + 1)}>Next <ArrowRight size={14} /></Link>}
        </nav>
      </section>
      <aside className="atlas-context"><section><h2 className="inspector-head">Project knowledge</h2><dl className="record-facts">
        <dt>Approved requirements</dt><dd>{data.approved.toLocaleString()}</dd>
        <dt>Decisions</dt><dd>{(data.counts.find(item => item.kind === "decision")?.total ?? 0).toLocaleString()}</dd>
        <dt>Last published</dt><dd>{workspace.syncedAt ? dateLabel(workspace.syncedAt) : "—"}</dd>
      </dl>{data.pending > 0 && <Link className="text-button" href={hrefFor(workspace.id, "changes")}>{data.pending.toLocaleString()} to review <ArrowRight size={13} /></Link>}</section></aside>
    </article>
  </section>;
}
