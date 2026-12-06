"use client";

import Link from "next/link";
import { CircleAlert, FlaskConical, GitFork, Network, Search, Terminal } from "lucide-react";
import { useMemo, useState } from "react";
import type { Entity, Workspace } from "../core/model.ts";
import type { changeImpact } from "../core/change-impact.ts";
import type { ContextItem, workspaceTaskContext } from "../core/task-context.ts";
import type { Request } from "./evidence.tsx";
import { Empty, hrefFor, KindIcon } from "./ui.tsx";
import { Bone, Refreshing, Skeleton } from "./loading-ui.tsx";

const budgets = [800, 1_800, 4_000];

type TaskResponse = ReturnType<typeof workspaceTaskContext> & { references: Pick<Entity, "id" | "name" | "kind">[] };

export function Impact({ workspace, request, repositories, initialTask }: { workspace: Workspace; request: Request; repositories: Workspace[]; initialTask?: string }) {
  const [result, setResult] = useState<TaskResponse | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [budget, setBudget] = useState(1_800);
  const [showJson, setShowJson] = useState(false);
  const [explain, setExplain] = useState(false);
  const [change, setChange] = useState<ReturnType<typeof changeImpact> | null>(null);
  const [tracing, setTracing] = useState(false);
  const [traceError, setTraceError] = useState("");
  const byId = useMemo(() => new Map(result?.references.map(entity => [entity.id, entity])), [result]);
  const link = (id: string) => { const entity = byId.get(id); return entity ? hrefFor(workspace.id, entity.kind, entity.id) : "#"; };
  const item = (entry: ContextItem & { coverage?: { status: string; tests: number } }) => <article key={entry.id} className="impact-item">
    <div className="impact-heading"><Link href={hrefFor(workspace.id, entry.type, entry.id)}><KindIcon kind={entry.type} /><strong>{entry.name}</strong></Link>
      <span className={`basis ${entry.basis}`}>{entry.basis}</span></div>
    <div className="impact-why">{entry.why?.map(reason => <span key={reason}>{reason}</span>)}
      {entry.freshness !== "current" && <span className="impact-review">{entry.freshness}</span>}
      {entry.coverage && <span>{entry.coverage.status} · {entry.coverage.tests} tests</span>}</div>
    {entry.expected && <p><strong>Expected</strong> {entry.expected}</p>}
    {entry.observed && <p><strong>Observed</strong> {entry.observed}</p>}
    {entry.sources.length > 0 && <div className="impact-sources">{entry.sources.map(source => <code key={source}>{source}</code>)}</div>}
  </article>;
  return <>
    <div className="title-block">
      <h1>Task context</h1><p>Trace a change through product intent, implementation and tests. Agents retrieve the same brief with <code>get_task_context</code>.</p></div>
    <form className="impact-form" onSubmit={async event => {
      event.preventDefault();
      const fields = new FormData(event.currentTarget);
      const task = fields.get("task");
      const sibling = fields.get("sibling") || undefined;
      setBusy(true); setError("");
      try { setResult(await request({ action: "task", workspace: workspace.id, sibling, task, budget, explain })); }
      catch (error) { setError((error as Error).message); }
      finally { setBusy(false); }
    }}>
      <label htmlFor="impact-task">What are you changing?</label>
      <div><input id="impact-task" name="task" defaultValue={initialTask} minLength={3} maxLength={1000} required placeholder="Describe the change you’re considering…" />
        <button className="button primary" disabled={busy}>{busy ? <span className="spinner" /> : <Search size={14} />}{busy ? "Retrieving…" : "Retrieve context"}</button></div>
      <details className="retrieval-settings"><summary>Retrieval options · {budget.toLocaleString()} tokens</summary><div className="impact-options"><span>Context budget</span><div className="filters" aria-label="Token budget">{budgets.map(value =>
        <button type="button" key={value} aria-pressed={value === budget} onClick={() => setBudget(value)}>{value.toLocaleString()} tokens</button>)}</div>
        <span className="muted"><Terminal size={12} /> <code>sembrel task “…” --budget {budget}</code></span></div>
      <div className="impact-options">
        <label className="inline-check"><input type="checkbox" checked={explain} onChange={event => setExplain(event.target.checked)} /> Explain matches</label>
        {repositories.some(repo => repo.id !== workspace.id && !repo.demo) && <label>Also search <select name="sibling">
          <option value="">This repository only</option>{repositories.filter(repo => repo.id !== workspace.id && !repo.demo).map(repo =>
            <option key={repo.id} value={repo.id}>{repo.name}</option>)}</select></label>}
      </div></details>
    </form>
    <details className="retrieval-settings">
      <summary>Trace a file or concept</summary>
      <form className="impact-form" onSubmit={async event => {
        event.preventDefault();
        const fields = new FormData(event.currentTarget);
        setTracing(true); setTraceError(""); setChange(null);
        try {
          setChange(await request({ action: "change-impact", workspace: workspace.id, value: fields.get("reference"), type: fields.get("type") }));
        } catch (failure) { setTraceError((failure as Error).message); }
        finally { setTracing(false); }
      }}>
        <label htmlFor="impact-reference">Repository path or concept</label>
        <div><select name="type" aria-label="Reference type"><option value="path">File path</option><option value="entity">Concept ID or name</option></select>
          <input id="impact-reference" name="reference" required maxLength={2048} />
          <button className="button" disabled={tracing}>{tracing ? "Tracing…" : "Trace impact"}</button></div>
      </form>
      {traceError && <p className="error message" role="alert">{traceError}</p>}
      {change && <div className="impact-results" aria-live="polite">
        <p className="footnote">{change.note}</p>
        {change.mapped.length > 0 && <section><h2>Mapped impact</h2>
          {change.mapped.map(entry => <p key={entry.id} className="impact-line">
            <Link href={hrefFor(workspace.id, entry.kind, entry.id)}>{entry.name}</Link>
            <small> · {entry.distance ? `${entry.distance} ${entry.distance === 1 ? "hop" : "hops"}` : "Selected"}{entry.staleEvidence ? " · stale evidence" : ""}</small>
            {entry.sources[0] && <> · <code>{entry.sources[0].path}:{entry.sources[0].line}</code></>}
          </p>)}
          {change.totals.mapped > change.mapped.length && <p className="footnote">Showing {change.mapped.length} of {change.totals.mapped} mapped concepts.</p>}
        </section>}
        {change.requirements.length > 0 && <section><h2>Requirements and tests to review</h2>
          {change.requirements.map(entry => <article key={entry.id} className="impact-item">
            <Link href={hrefFor(workspace.id, "requirement", entry.id)}>{entry.name}</Link>
            <small> · {entry.approved ? "approved" : "unapproved"} · {entry.verification}
              {entry.signal === "potential-drift" ? " · possible drift" : entry.signal === "stale-evidence" ? " · stale evidence" : ""}</small>
            {entry.details.length > 0 && <p>{entry.details.join(" · ")}</p>}
            {entry.tests.map(test => <p key={test.id}><code>{test.path}</code> · {test.basis}</p>)}
          </article>)}
        </section>}
        {change.decisions.length > 0 && <section><h2>Related decisions</h2>
          {change.decisions.map(entry => <p key={entry.id}><Link href={hrefFor(workspace.id, "decision", entry.id)}>{entry.name}</Link></p>)}
        </section>}
      </div>}
    </details>
    {error && <p className="error message" role="alert">{error}</p>}
    {busy && !result && <Skeleton label="Retrieving task context" className="impact-loading">
      <Bone h={11} w="88%" /><Bone h={10} w="72%" /><Bone h={10} w="48%" /><Bone h={10} w="64%" /></Skeleton>}
    {result && !result.entities.length && !result.requirements.length && !result.decisions.length && !result.related && <Empty title="No relevant knowledge found">{result.notes[0]}</Empty>}
    {busy && result && <Refreshing active label="Retrieving context for the updated task. The previous result stays below." />}
    {result && (result.entities.length > 0 || result.requirements.length > 0 || result.decisions.length > 0 || result.related) && <div className="impact-results" aria-live="polite"
      aria-busy={busy} data-refreshing={busy}>
      <div className="impact-summary"><span>{result.budget.used.toLocaleString()} / {result.budget.tokens.toLocaleString()} tokens</span>
        {!result.budget.complete && <span className="impact-review">{result.omitted.length} items omitted — available via expand_context</span>}
        <span>Revision <code>{result.workspace.revision?.slice(0, 10) ?? "sample"}</code></span>
        <span>{result.retrieval.mode}{result.retrieval.backend ? ` · ${result.retrieval.backend}` : ""}</span>
        <button className="text-button" onClick={() => setShowJson(!showJson)}>{showJson ? "Hide" : "Show"} raw response</button></div>
      {showJson && <pre className="raw-json">{JSON.stringify(result, null, 1)}</pre>}
      {result.discrepancies.length > 0 && <section><h2><CircleAlert size={15} /> Discrepancies</h2>
        {result.discrepancies.map((entry, index) => <div key={index} className="impact-alert"><Link href={link(entry.entity)}>{entry.name}</Link><p>{entry.reported}</p><small>{entry.status}</small></div>)}</section>}
      {result.requirements.length > 0 && <section><h2>Requirements</h2>{result.requirements.map(item)}</section>}
      {result.entities.length > 0 && <section><h2>Features and systems</h2>{result.entities.map(item)}</section>}
      {result.decisions.length > 0 && <section><h2>Decisions</h2>{result.decisions.map(item)}</section>}
      {result.constraints.length > 0 && <section><h2>Reviewed constraints</h2>{result.constraints.map((entry, index) =>
        <p key={index} className="impact-line"><Link href={link(entry.entity)}>{byId.get(entry.entity)?.name}</Link> — {entry.text} <small>{entry.category} · {entry.confidence}</small></p>)}</section>}
      <div className="impact-columns">
        {result.tests.length > 0 && <section><h2><FlaskConical size={15} /> Associated tests</h2>{result.tests.map(entry =>
          <p key={entry.entity} className="impact-line"><code>{entry.path}</code> <small>{entry.basis} · covers {entry.covers.map(id => byId.get(id)?.name).filter(Boolean).join(", ")}</small></p>)}</section>}
        {result.impact.length > 0 && <section><h2><GitFork size={15} /> Downstream dependents</h2>{result.impact.map(entry =>
          <p key={entry.id} className="impact-line"><Link href={link(entry.id)}>{entry.name}</Link> <small>{entry.via} {byId.get(entry.dependsOn)?.name}</small></p>)}</section>}
       </div>
      {result.related && <section><h2>Also in {result.related.repository.name}</h2>
        {[...result.related.requirements, ...result.related.decisions, ...result.related.entities].map(item =>
          <p className="impact-line" key={item.id}><Link href={hrefFor(result.related!.repository.id, item.type, item.id)}>{item.name}</Link> · {item.expected || item.observed || item.basis}</p>)}</section>}
      {result.files.length > 0 && <section><h2>Files</h2><div className="impact-sources">{result.files.map(file =>
        <code key={file.path} title={file.role}>{file.path}:{file.line}</code>)}</div></section>}
      <p className="footnote">{result.notes.join(" ")}</p>
      {result.entities[0] && <Link href={hrefFor(workspace.id, "graph", result.entities[0].id)} className="text-button"><Network size={13} /> Explore the top match in the graph</Link>}
    </div>}
  </>;
}
