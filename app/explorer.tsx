"use client";

import Link from "next/link";
import { ArrowDownRight, ArrowLeft, ArrowRight, ArrowUpRight, Bot, Braces, Check, ChevronDown, ChevronRight, FileCheck2, FileCode2,
  GitCommitHorizontal, GitFork, History, Pencil, Plus, Search, ShieldCheck, X } from "lucide-react";
import { useEffect, useState } from "react";
import type { WorkRecord } from "../core/capture.ts";
import type { RequirementCoverage } from "../core/coverage.ts";
import { statusUi } from "./coverage.tsx";
import { concernLabels, concerns, searchKnowledge, sourceRevisionLabel } from "../core/model.ts";
import type { Completeness } from "../core/lifecycle.ts";
import type { Entity, Kind, Relationship, WorkspaceData } from "../core/model.ts";
import { EvidenceDialog, useEvidence } from "./evidence.tsx";
import type { Request } from "./evidence.tsx";
import { dateLabel, Empty, hrefFor, KindIcon, kindUi, Status } from "./ui.tsx";
import { Interpretations } from "./semantics.tsx";
import type { AnalysisStatus } from "./semantics.tsx";
import type { SemanticClaim } from "../core/semantic.ts";
import { Verification } from "./verification.tsx";
import { request as workspaceRequest } from "./request.ts";
import type { Mutate } from "./workspace.tsx";

type ParentOption = Pick<Entity, "id" | "kind" | "name">;

function ParentEntityPicker({ workspace }: { workspace: string }) {
  const [query, setQuery] = useState("");
  const [selected, setSelected] = useState<ParentOption>();
  const [results, setResults] = useState<{ query: string; items: ParentOption[]; failed?: boolean }>();
  const needle = query.trim();
  useEffect(() => {
    if (!needle) return;
    const controller = new AbortController();
    const timer = setTimeout(() => {
      void workspaceRequest<ParentOption[]>({ action: "knowledge-find", workspace, query: needle }, controller.signal)
        .then(items => { if (!controller.signal.aborted) setResults({ query: needle, items }); })
        .catch(() => { if (!controller.signal.aborted) setResults({ query: needle, items: [], failed: true }); });
    }, 160);
    return () => { controller.abort(); clearTimeout(timer); };
  }, [workspace, needle]);

  const matches = results?.query === needle ? results.items : [];
  const options = selected && !matches.some(item => item.id === selected.id) ? [selected, ...matches] : matches;
  return <>
    <label>Find a parent entity<input value={query} onChange={event => setQuery(event.target.value)} maxLength={200} /></label>
    {needle && results?.query !== needle && <p className="page-meta" role="status">Searching knowledge...</p>}
    {needle && results?.query === needle && (results.failed
      ? <p role="alert" className="error">Parent search failed. Change the search to try again.</p>
      : !matches.length && <p className="page-meta">No matching parent entities.</p>)}
    <label>Parent entity<select name="parent" value={selected?.id ?? ""} onChange={event => {
      setSelected(options.find(item => item.id === event.target.value));
    }}>
      <option value="">No parent</option>{options.map(item =>
        <option key={item.id} value={item.id}>{kindUi[item.kind].singular} {item.name}</option>)}
    </select></label>
  </>;
}

export function EntityForm({ entity, defaultKind, entities, workspace, busy, onSubmit }: {
  entity?: Entity; defaultKind: Kind; entities: Entity[]; workspace?: string; busy: boolean;
  onSubmit: (fields: Record<string, unknown>) => void;
}) {
  return <form className="dialog-form" onSubmit={event => {
    event.preventDefault();
    const values = new FormData(event.currentTarget);
    onSubmit({ name: values.get("name"), description: values.get("description"), expected: values.get("expected"),
       parentId: values.get("parent") || null, category: values.get("category") || null,
       ...(entity ? { version: entity.version } : { kind: values.get("kind") }) });
  }}>
    {!entity && <label>Entity type<select name="kind" defaultValue={defaultKind}>{Object.entries(kindUi).map(([kind, ui]) =>
      <option key={kind} value={kind}>{ui.singular}</option>)}</select></label>}
    <label>Name<input name="name" required maxLength={120} defaultValue={entity?.name} placeholder="e.g. Session expiration" data-autofocus /></label>
    <label>Concern<select name="category" defaultValue={entity?.category ?? ""}><option value="">Uncategorized</option>
      {concerns.map(concern => <option key={concern} value={concern}>{concernLabels[concern]}</option>)}</select></label>
    <label>Description<textarea name="description" maxLength={8000} rows={3} defaultValue={entity?.description} placeholder="What is it, and why does it matter?" /></label>
    <label>Expected behavior<textarea name="expected" maxLength={8000} rows={3} defaultValue={entity?.expected} placeholder="Document the intent, rules, or rationale." /></label>
    {workspace && !entity && !entities.length ? <ParentEntityPicker workspace={workspace} /> : <label>Parent entity<select name="parent" defaultValue={entity?.parentId ?? ""}>
      <option value="">No parent</option>{entities.filter(item => item.id !== entity?.id).map(item =>
        <option key={item.id} value={item.id}>{kindUi[item.kind].singular} · {item.name}</option>)}</select></label>}
    <div className="dialog-actions"><button className="button primary" type="submit" disabled={busy}>{busy ? "Saving…" : entity ? "Save revision" : "Create entity"}</button></div>
  </form>;
}

export function Explorer({ data, kind, entity, busy, onCreate, onEdit, onVerify, onLink, request, interpretations, analysis, onAnalyze,
  onInterpretationReview, canWrite, work, coverage, checklist, mutate, error, onArchive, knowledgeProtected, onProtection, delegatedActor }: {
  data: WorkspaceData; kind: Kind; entity?: Entity; busy: boolean; onCreate: () => void; onEdit: () => void;
  canWrite: boolean; work: WorkRecord[]; coverage: RequirementCoverage | null;
  checklist: Completeness | null; mutate: Mutate; error: string; onArchive: () => void;
  delegatedActor?: string; knowledgeProtected: boolean; onProtection?: (entity: Entity) => void;
  onVerify: (entity: Entity) => void; onLink: (entity: Entity, target: string, label: string, remove: boolean) => Promise<boolean>;
  request: Request;
  interpretations: SemanticClaim[]; analysis: AnalysisStatus | null;
  onAnalyze: (entity: Entity) => void;
  onInterpretationReview: (entity: Entity, claim: string, status: "accepted" | "dismissed") => void;
}) {
  const [filter, setFilter] = useState("");
  const [rowLimit, setRowLimit] = useState(150);
  const [category, setCategory] = useState("");
  const [verification, setVerification] = useState<"all" | "verified" | "needs review" | "stale">("all");
  const [order, setOrder] = useState<"relevance" | "updated" | "name">("relevance");
  const evidence = useEvidence(request);
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set());
  const { workspace, entities, relationships, revisions, proposals } = data;
  const ui = kindUi[kind];
  const staleIds = new Set(proposals.filter(item => item.origin === "repository" && item.status === "pending").map(item => item.entityId));
  const matching = searchKnowledge(entities.filter(item => item.kind === kind && (!category || item.category === category) &&
    (verification === "all" || (verification === "stale" && staleIds.has(item.id)) ||
      (verification === "verified" && item.verification === "verified" && !staleIds.has(item.id)) ||
      (verification === "needs review" && item.verification !== "verified"))), filter);
  if (order === "updated") matching.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt) || a.name.localeCompare(b.name));
  if (order === "name") matching.sort((a, b) => a.name.localeCompare(b.name));
  const ids = new Set(matching.map(item => item.id));
  const children = new Map<string, Entity[]>();
  const byId = new Map(entities.map(item => [item.id, item]));
  for (const item of matching) {
    if (item.parentId && ids.has(item.parentId)) children.set(item.parentId, [...(children.get(item.parentId) ?? []), item]);
  }
  const edges = entity ? relationships.filter(edge => edge.from === entity.id || edge.to === entity.id) : [];
  const pending = entity ? proposals.filter(item => item.entityId === entity.id && item.status === "pending").length : 0;
  const rows: { item: Entity; depth: number }[] = [];
  const roots = matching.filter(item => !item.parentId || !ids.has(item.parentId));
  const stack = roots.toReversed().map(item => ({ item, depth: 0 }));
  while (stack.length) {
    const { item, depth } = stack.pop()!;
    rows.push({ item, depth });
    if (!collapsed.has(item.id)) {
      for (const child of (children.get(item.id) ?? []).toReversed()) stack.push({ item: child, depth: depth + 1 });
    }
  }
  function relationLabel(edge: Relationship) {
    return edge.from === entity?.id ? `→ ${edge.label}` : `← ${edge.label}`;
  }
  if (!entity) return <>
    <div className="title-block with-action"><div>
      <h1>{ui.label}</h1><p>{ui.description}.</p></div>{canWrite && <button className="button primary" onClick={onCreate}><Plus size={15} /> New {ui.singular.toLowerCase()}</button>}</div>
    <div className="list-toolbar"><label className="filter-input"><Search size={15} /><input aria-label={`Filter ${ui.label.toLowerCase()}`} value={filter}
      onChange={event => setFilter(event.target.value)} placeholder={`Filter ${ui.label.toLowerCase()}…`} /></label>
       <div className="list-controls"><select aria-label="Concern" value={category} onChange={event => setCategory(event.target.value)}>
         <option value="">All concerns</option>{concerns.map(concern => <option key={concern} value={concern}>{concernLabels[concern]}</option>)}</select>
         <select aria-label="Filter by verification" value={verification} onChange={event => setVerification(event.target.value as typeof verification)}>
        <option value="all">All statuses</option><option value="verified">Verified</option><option value="needs review">Needs verification</option><option value="stale">Stale source</option></select>
        <select aria-label="Sort entities" value={order} onChange={event => setOrder(event.target.value as typeof order)}>
          <option value="relevance">Relevance</option><option value="updated">Recently updated</option><option value="name">Name</option></select>
        <span>{matching.length} {matching.length === 1 ? "entity" : "entities"}</span></div></div>
    {!matching.length ? <Empty title={filter || verification !== "all" ? "No matching entities" : `No ${ui.label.toLowerCase()} yet`}>
      {filter || verification !== "all" ? "Try a different search or verification filter." : <>Add the first {ui.singular.toLowerCase()} to document what you know.</>}
    </Empty> : <div className="outlined explorer-list">
      {rows.slice(0, rowLimit).map(({ item, depth }) => <div className="explorer-row" key={item.id} style={{ paddingInlineStart: 12 + Math.min(depth, 12) * 16 }}>
        {children.has(item.id) ? <button className="icon-button tree-toggle" aria-label={`${collapsed.has(item.id) ? "Expand" : "Collapse"} ${item.name}`}
          aria-expanded={!collapsed.has(item.id)} onClick={() => setCollapsed(previous => {
            const next = new Set(previous); if (next.has(item.id)) next.delete(item.id); else next.add(item.id); return next;
          })}>{collapsed.has(item.id) ? <ChevronRight size={15} /> : <ChevronDown size={15} />}</button> : <span className="tree-spacer" />}
        <Link href={hrefFor(workspace.id, kind, item.id)}><KindIcon kind={kind} /><span className="entity-list-name">{item.name}</span>
          <span className="entity-list-summary">{item.description || item.observed || "No description"}</span>
           {staleIds.has(item.id) ? <span className="status unverified">Stale source</span> : <Status value={item.verification}
             label={kind === "requirement" && item.verification === "verified" ? "Intent approved" : undefined} />}<ArrowRight size={15} className="row-arrow" /></Link>
      </div>)}
      {rows.length > rowLimit && <button className="button" onClick={() => setRowLimit(rowLimit + 150)}>Show more ({rows.length - rowLimit} remaining)</button>}
    </div>}
  </>;

  const parent = entity.parentId ? byId.get(entity.parentId) : undefined;
  const descendants = entities.filter(item => item.parentId === entity.id);
  return <>
    <div className="detail-top">
      <Link className="text-button back-link" href={hrefFor(workspace.id, "overview", entity.id)}><ChevronRight size={14} className="back-chevron" /> Return to atlas</Link>
      <div className="title-block with-action detail-title"><div><div className="eyebrow"><KindIcon kind={kind} size={14} /> {ui.singular}</div>
         <h1>{entity.name}</h1><div className="detail-meta"><Status value={entity.verification}
           label={kind === "requirement" && entity.verification === "verified" ? "Intent approved" : undefined} />
           {entity.category && <span>{concernLabels[entity.category]}</span>}
           {knowledgeProtected && <span>Protected from agents</span>}
           {delegatedActor && <span>Delegated revision · {delegatedActor}</span>}
          {staleIds.has(entity.id) && <span className="status unverified">Stale source · update pending</span>}<span>Revision {entity.version}</span>
          {parent && <Link href={hrefFor(workspace.id, parent.kind, parent.id)}><GitFork size={13} />{parent.name}</Link>}</div></div>
        {canWrite && <div className="action-row">
           {onProtection && <button className="button" disabled={busy} onClick={() => onProtection(entity)}>{knowledgeProtected ? "Remove agent protection" : "Protect from agents"}</button>}
           <button className="button" onClick={onEdit}><Pencil size={14} /> Edit</button>
           {entity.verification !== "verified" && <button className="button primary" disabled={busy} onClick={() => onVerify(entity)}><ShieldCheck size={15} /> {kind === "requirement" ? "Approve intent" : "Verify"}</button>}</div>}
      </div>
    </div>
    <div className="detail-grid">
      <div className="detail-main">
        {pending > 0 && <Link className="inline-note" href={hrefFor(workspace.id, "changes")}>
          <span className="signal" /> {pending} {pending === 1 ? "proposal awaits" : "proposals await"} review <ArrowDownRight size={15} />
        </Link>}
        <section className="detail-section"><h2>Description</h2><p className={!entity.description ? "muted" : ""}>{entity.description || "No description has been written."}</p></section>
        <section className="detail-section"><h2><ShieldCheck size={16} /> Expected behavior</h2>
          <p className={!entity.expected ? "muted" : ""}>{entity.expected || "No intended behavior documented. Edit this entity to add it."}</p></section>
         <section className="detail-section"><h2><Braces size={17} /> Observed implementation</h2>
           <p className={!entity.observed ? "muted" : ""}>{entity.observed || "There is no indexed observation for this entity."}</p></section>
         {coverage && <Verification coverage={coverage} workspace={workspace.id} canWrite={canWrite} busy={busy} mutate={mutate} error={error} />}
        <Interpretations items={interpretations} status={analysis} entity={entity} busy={busy}
          onAnalyze={() => onAnalyze(entity)} onReview={(claim, status) => onInterpretationReview(entity, claim, status)} />
        {work.length > 0 && <section className="detail-section"><h2><Bot size={16} /> Recent work</h2>
          <p className="section-note">Reported by agents and people through <code>record_work</code>. Attributed history, not verified knowledge.</p>
          <div className="outlined work-list">{work.map(item => <div key={item.id}>
            <strong>{item.summary}</strong><p>{item.reason}</p>
            <small>{item.actor} · {dateLabel(new Date(item.createdAt).toISOString())}{item.revision ? ` · ${item.revision.slice(0, 10)}` : ""}
              {item.paths.length ? ` · ${item.paths.slice(0, 3).join(", ")}` : ""}</small></div>)}</div></section>}
        {descendants.length > 0 && <section className="detail-section"><h2>Child entities</h2><div className="outlined">
          {descendants.map(child => <Link className="recent-row" href={hrefFor(workspace.id, child.kind, child.id)} key={child.id}>
            <KindIcon kind={child.kind} /><strong>{child.name}</strong><ArrowUpRight size={14} className="row-arrow" /></Link>)}
        </div></section>}
        <section className="detail-section"><h2><History size={16} /> Revision history</h2>
           <div className="outlined revision-list">{revisions.map((revision, index) => <details key={revision.version}>
            <summary><span>v{revision.version}</span><strong>{revision.reason}</strong><time>{dateLabel(revision.createdAt)}</time><ChevronDown size={14} /></summary>
            <div className="revision-body"><Status value={revision.snapshot.verification} />
              <div><b>Description:</b> {revision.snapshot.description || "—"}</div>
               <div><b>Expected:</b> {revision.snapshot.expected || "—"}</div><div><b>Observed:</b> {revision.snapshot.observed || "—"}</div>
               {revisions[index + 1] && <div className="diff-block">
                 {(["description", "expected", "observed"] as const).filter(field => revision.snapshot[field] !== revisions[index + 1].snapshot[field]).map(field =>
                   <div key={field}><small>{field} · previous revision</small>{revisions[index + 1].snapshot[field] || "—"}</div>)}
               </div>}
               {revision.snapshot.sources.map((source, index) => <button type="button" className="text-button" key={`${source.path}:${index}`}
                 onClick={() => void evidence.open(source.path, workspace.id, entity.id, index, undefined, revision.version)}>
                 <code>{source.path}:{source.line} · {sourceRevisionLabel(source) ?? "sample"}</code></button>)}
            </div>
          </details>)}</div>
        </section>
      </div>
       <aside className="detail-rail">
         {checklist && <section className="rail-card"><div className="rail-label"><Check size={16} /><h2>Knowledge checklist</h2></div>
           <ul className="knowledge-checklist">{checklist.checks.map(check => <li key={check.label}>
             <span aria-label={check.done ? "Complete" : "Missing"}>{check.done ? "✓" : "○"}</span> {check.label}{check.detail && <small>{check.detail}</small>}
           </li>)}</ul>
         </section>}
        {coverage && <section className="rail-card"><div className="rail-label"><FileCheck2 size={16} /><h2>Coverage</h2></div>
          <span className={`coverage-status ${statusUi[coverage.status].className}`}>{statusUi[coverage.status].label}</span>
          <dl className="facts"><dt>Implementation</dt><dd>{coverage.implementation.length || "none linked"}</dd>
            <dt>Tests</dt><dd>{coverage.tests.length ? coverage.tests.map(test => `${test.path.split("/").at(-1)}${test.basis === "imports" ? " (imports)" : ""}`).join(", ") : "none associated"}</dd></dl>
          {coverage.signals.map(signal => <p key={signal} className="signal-text">{signal}</p>)}
          <p className="footnote">Linked evidence, not proof the behavior is correct.</p>
        </section>}
        <section className="rail-card"><div className="rail-label"><FileCode2 size={16} /><h2>Source evidence</h2></div>
          {entity.sources.length === 0 && <p>No linked source evidence.</p>}
          {entity.sources.map((source, index) => <button key={`${source.path}:${source.line}`} className="source-button"
            onClick={() => void evidence.open(source.path, workspace.id, entity.id, index)}><code>{source.path}:{source.line}</code><ArrowUpRight size={13} />
             <span><GitCommitHorizontal size={13} />{sourceRevisionLabel(source) ?? "sample file"}</span></button>)}
        </section>
        <section className="rail-card"><div className="rail-label"><GitFork size={16} /><h2>Relationships</h2></div>
          {edges.length === 0 && <p>No connected entities.</p>}
          {edges.map(edge => {
            const other = byId.get(edge.from === entity.id ? edge.to : edge.from);
            return other && <div className="edge-row" key={JSON.stringify(edge)}><Link href={hrefFor(workspace.id, other.kind, other.id)}><KindIcon kind={other.kind} size={14} />
              <span><strong>{other.name}</strong><small className={`edge-dir ${edge.from === entity.id ? "out" : "in"}`}>
                {edge.from === entity.id ? <ArrowRight size={11} aria-hidden="true" /> : <ArrowLeft size={11} aria-hidden="true" />}
                {relationLabel(edge)} · {edge.origin === "manual" ? "authored" : "observed"}</small></span></Link>
              {canWrite && edge.from === entity.id && edge.origin === "manual" && <button className="icon-button" disabled={busy}
                aria-label={`Remove ${edge.label} relationship to ${other.name}`} onClick={() => void onLink(entity, edge.to, edge.label, true)}><X size={14} /></button>}</div>;
          })}
          {canWrite && entities.length > 1 && <details className="relation-form"><summary><Plus size={14} /> Add relationship</summary>
            <form onSubmit={async event => {
              event.preventDefault();
              const form = event.currentTarget;
              const values = new FormData(form);
              if (await onLink(entity, String(values.get("target")), String(values.get("label")), false)) form.reset();
            }}><label>Related entity<select name="target" required defaultValue=""><option value="" disabled>Select an entity</option>
              {entities.filter(item => item.id !== entity.id).map(item => <option key={item.id} value={item.id}>{item.name} · {kindUi[item.kind].singular}</option>)}</select></label>
              <label>Relationship<input name="label" maxLength={60} defaultValue="depends on" required /></label>
              <button className="button" disabled={busy}><Check size={14} /> Save link</button>
            </form>
          </details>}
        </section>
         <div className="entity-id"><span>Stable ID</span><code>{entity.id}</code></div>
         {canWrite && <button className="text-button" onClick={onArchive}>Archive entity…</button>}
      </aside>
    </div>
    {evidence.evidence && <EvidenceDialog evidence={evidence.evidence} onClose={evidence.close} />}
  </>;
}
