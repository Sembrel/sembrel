"use client";

import Link from "next/link";
import { useState } from "react";
import { ArrowUpRight, CircleAlert, CircleCheck, CircleDot, Clock3, GitCommitHorizontal, Link2, ScanLine } from "lucide-react";
import type { CaptureProposal } from "../core/capture.ts";
import { concernLabels, possibleDiscrepancy, sourceRevisionLabel } from "../core/model.ts";
import type { Proposal, WorkspaceData } from "../core/model.ts";
import type { Connection, JobSummary } from "../core/github/repositories.ts";
import { EvidenceDialog, useEvidence } from "./evidence.tsx";
import type { Request } from "./evidence.tsx";
import { dateLabel, Empty, hrefFor, KindIcon } from "./ui.tsx";
import type { ReactNode } from "react";
import type { bulkReview } from "../core/lifecycle.ts";
import type { Mutate } from "./workspace.tsx";

export function Changes({ data, remote, jobs, busy, onSync, onReview, onSchedule, onEdit, request, asOf, captures, canWrite, onCapture, mutate, maintenance }: {
  data: WorkspaceData; remote: Connection | null; jobs: JobSummary[]; busy: boolean; onSync: () => void;
  captures: CaptureProposal[]; canWrite: boolean; onCapture: (id: string, accept: boolean) => void;
  onReview: (proposal: Proposal, status: "accepted" | "dismissed") => void;
  onSchedule: (id: string, defer: boolean) => void;
  onEdit: (proposal: Proposal, patch: Pick<Proposal["patch"], "description" | "expected">) => Promise<boolean>;
  request: Request; asOf: number;
  mutate: Mutate; maintenance?: ReactNode;
}) {
  const { workspace, entities, proposals, syncs, relationships } = data;
  const [tab, setTab] = useState<"Inbox" | "Deferred" | "History">("Inbox");
  const [editing, setEditing] = useState<string | null>(null);
  const [selected, setSelected] = useState<string[]>([]);
  const [bulkErrors, setBulkErrors] = useState<string[]>([]);
  const evidence = useEvidence(request);
  const pending = proposals.filter(proposal => proposal.status === "pending" && (!proposal.deferredUntil || proposal.deferredUntil <= asOf));
  const deferred = proposals.filter(proposal => proposal.status === "pending" && (proposal.deferredUntil ?? 0) > asOf);
  const reviewed = proposals.filter(proposal => proposal.status !== "pending");
  const lookup = new Map(entities.map(entity => [entity.id, entity]));
  const captureEntity = (item: CaptureProposal) => item.type === "entity" && "kind" in item.payload ? item.payload : null;
  const select = (id: string, title: string) => canWrite && tab === "Inbox" &&
    <label className="inline-check"><input type="checkbox" checked={selected.includes(id)} onChange={event => {
      const checked = event.target.checked;
      setSelected(previous => checked ? [...previous, id] : previous.filter(value => value !== id));
    }} /> Select <span className="sr-only">{title}</span></label>;
  const values = [
    { key: "description", label: "Description" }, { key: "expected", label: "Expected behavior" },
    { key: "observed", label: "Observed implementation" },
  ] as const;
  function renderProposal(proposal: Proposal) {
    const entity = lookup.get(proposal.entityId);
    if (!entity) return null;
    const stale = proposal.origin === "agent" && proposal.baseVersion !== entity.version;
    const discrepancy = possibleDiscrepancy(proposal, entity);
    const affected = [...new Set(relationships.filter(edge => edge.to === entity.id).map(edge => edge.from))]
      .map(id => lookup.get(id)).filter(item => item !== undefined).slice(0, 5);
    const requirements = entities.filter(item => item.kind === "requirement" && item.verification === "verified" &&
      (item.parentId === entity.id || relationships.some(edge => edge.origin === "manual" &&
        ((edge.to === entity.id && edge.from === item.id) || (edge.from === entity.id && edge.to === item.id)))));
    const conflicts = requirements.flatMap(requirement => {
      const warning = possibleDiscrepancy(proposal, entity, requirement.expected);
      return warning ? [{ requirement, warning }] : [];
    });
    const commit = proposal.patch.revision ?? proposal.patch.sources?.[0]?.commit;
    const pull = commit ? jobs.find(job => job.commit === commit && job.pull)?.pull : undefined;
    return <article className="proposal" key={proposal.id}>
      <div className="proposal-heading"><Link href={hrefFor(workspace.id, entity.kind, entity.id)}><KindIcon kind={entity.kind} />{entity.name}</Link>
        <span className="proposal-origin">{proposal.origin}</span></div>
      <p>{proposal.summary}</p>
      {discrepancy && <div className="discrepancy"><CircleAlert size={14} />{discrepancy}</div>}
      {conflicts.map(({ requirement, warning }) => <div className="discrepancy linked-discrepancy" key={requirement.id}>
        <CircleAlert size={14} /><div>{warning} <Link className="text-button" href={hrefFor(workspace.id, requirement.kind, requirement.id)}>{requirement.name}</Link></div></div>)}
      {affected.length > 0 && <div className="proposal-impact"><strong>Mapped dependents</strong>{affected.map(item =>
        <Link className="text-button" key={item.id} href={hrefFor(workspace.id, item.kind, item.id)}>{item.name}</Link>)}</div>}
      {commit && <div className="action-row">
        {remote ? <a className="text-button" href={`https://github.com/${remote.fullName}/commit/${commit}`} target="_blank" rel="noreferrer">
          <GitCommitHorizontal size={14} /> {commit.slice(0, 10)} <ArrowUpRight size={12} /></a>
          : <span className="section-meta"><GitCommitHorizontal size={14} /> {commit.slice(0, 10)}</span>}
        {pull && remote && <a className="text-button" href={`https://github.com/${remote.fullName}/pull/${pull}`} target="_blank" rel="noreferrer">
          Triggered by PR #{pull} <ArrowUpRight size={12} /></a>}
      </div>}
      {values.map(({ key, label }) => proposal.patch[key] !== undefined && <div className="proposal-field" key={key}>
        <strong>{label}</strong><div className="diff-block">
          <div><small>Current</small>{entity[key] || "Not documented"}</div>
          <div><small>Proposed</small>{proposal.patch[key] || "Not documented"}</div>
        </div>
      </div>)}
      {proposal.patch.sources !== undefined && <div className="proposal-field"><strong>Source evidence</strong><div className="diff-block">
        {[entity.sources, proposal.patch.sources].map((sources, index) => <div key={index}><small>{index ? "Proposed" : "Current"}</small>
          {sources.length ? sources.map((source, sourceIndex) => <button key={`${source.path}:${source.line}`} className="text-button diff-source"
            aria-label={`Open ${index ? "proposed" : "current"} evidence: ${source.path}`}
            onClick={() => void evidence.open(source.path, workspace.id, entity.id, sourceIndex, index ? proposal.id : undefined)}>
            <code>{source.path}:{source.line} · {source.blob.slice(0, 8)}</code><ArrowUpRight size={12} /></button>) : "None"}</div>)}
      </div></div>}
      {editing === proposal.id && <form className="proposal-edit" onSubmit={async event => {
        event.preventDefault();
        const values = new FormData(event.currentTarget);
        const patch = { description: values.has("description") ? String(values.get("description")) : undefined,
          expected: values.has("expected") ? String(values.get("expected")) : undefined };
        if (await onEdit(proposal, patch)) setEditing(null);
      }}>
        {proposal.patch.description !== undefined && <label>Description<textarea name="description" defaultValue={proposal.patch.description} rows={3} maxLength={8000} /></label>}
        {proposal.patch.expected !== undefined && <label>Expected behavior<textarea name="expected" defaultValue={proposal.patch.expected} rows={3} maxLength={8000} /></label>}
        <div className="action-row"><button className="button" type="button" onClick={() => setEditing(null)}>Cancel</button>
          <button className="button primary" disabled={busy}>Save proposal</button></div>
      </form>}
      <footer><span>{stale ? "Based on an older revision" : tab === "Deferred" && proposal.deferredUntil
        ? `Until ${dateLabel(new Date(proposal.deferredUntil).toISOString())}` : dateLabel(proposal.createdAt)}</span>
         {canWrite && <div className="action-row">
           {select(proposal.id, entity.name)}
          <button className="button" disabled={busy} onClick={() => onSchedule(proposal.id, tab !== "Deferred")}><Clock3 size={14} />{tab === "Deferred" ? "Return" : "Defer"}</button>
          {proposal.origin === "agent" && !stale && editing !== proposal.id && <button className="button" disabled={busy} onClick={() => setEditing(proposal.id)}>Edit proposal</button>}
          <button className="button" disabled={busy} onClick={() => onReview(proposal, "dismissed")}>Dismiss</button>
          <button className="button primary" disabled={busy || stale || editing === proposal.id} onClick={() => onReview(proposal, "accepted")}><CircleCheck size={15} /> Accept update</button></div>}</footer>
    </article>;
  }
  function renderCapture(item: CaptureProposal) {
    const payload = item.payload as Record<string, unknown>;
     const entityPayload = captureEntity(item);
    const link = item.type === "link" ? payload as { from: string; to: string; label: string; rationale: string } : null;
    return <article className="proposal capture" key={item.id}>
      <div className="proposal-heading"><span className="capture-title">{entityPayload ? <KindIcon kind={entityPayload.kind} /> : <Link2 size={14} />}
        <strong>{entityPayload ? `New ${entityPayload.kind}: ${entityPayload.name}` : `${lookup.get(link!.from)?.name} ${link!.label} ${lookup.get(link!.to)?.name}`}</strong></span>
        <span className="proposal-origin" title="Submitted through MCP">{item.actor}</span></div>
       <p>{entityPayload?.rationale ?? link?.rationale}</p>
       {entityPayload?.category && <p className="section-meta">{concernLabels[entityPayload.category]}</p>}
       {item.duplicateOf && <div className="discrepancy"><CircleAlert size={14} /><span>Possible duplicate: {item.duplicateOf.type === "entity" && lookup.has(item.duplicateOf.id)
         ? <Link href={hrefFor(workspace.id, lookup.get(item.duplicateOf.id)?.kind, item.duplicateOf.id)}>{item.duplicateOf.name}</Link> : item.duplicateOf.name}</span></div>}
      {entityPayload && <>
        {entityPayload.description && <div className="proposal-field"><strong>Description</strong><div className="capture-text">{entityPayload.description}</div></div>}
        {entityPayload.expected && <div className="proposal-field"><strong>{entityPayload.kind === "decision" ? "Decision" : "Expected behavior"}</strong><div className="capture-text">{entityPayload.expected}</div></div>}
        {(entityPayload.sources.length > 0 || entityPayload.links.length > 0 || entityPayload.parentId) && <div className="proposal-impact">
          {entityPayload.sources.map(source => <code key={source.path}>{source.path}:{source.line}</code>)}
          {entityPayload.parentId && <span>under {lookup.get(entityPayload.parentId)?.name}</span>}
          {entityPayload.links.map(edge => <span key={edge.target}>{edge.label} {lookup.get(edge.target)?.name}</span>)}</div>}
      </>}
      <footer><span>{dateLabel(new Date(item.createdAt).toISOString())} · becomes unverified knowledge when accepted</span>
         {canWrite && <div className="action-row">{select(item.id, item.summary)}<button className="button" disabled={busy} onClick={() => onCapture(item.id, false)}>Dismiss</button>
          <button className="button primary" disabled={busy} onClick={() => onCapture(item.id, true)}><CircleCheck size={15} /> Accept</button></div>}</footer>
    </article>;
  }
   const agentQueue = captures.filter(item => item.status === "pending");
   const agentGroups = new Map<string | null, CaptureProposal[]>();
   for (const item of agentQueue) {
     const group = agentGroups.get(item.runId);
     if (group) group.push(item); else agentGroups.set(item.runId, [item]);
   }
   const selectedProposals = pending.filter(item => selected.includes(item.id));
   const selectedCaptures = agentQueue.filter(item => selected.includes(item.id));
   const count = selectedProposals.length + selectedCaptures.length;
   function decide(accept: boolean) {
     if (!count || (accept && selectedCaptures.some(item => item.duplicateOf))) return;
     void mutate<ReturnType<typeof bulkReview>>({ action: "bulk-review", workspace: workspace.id, fields: {
       proposals: selectedProposals.map(({ id, editVersion }) => ({ id, editVersion })), captures: selectedCaptures.map(({ id }) => id), accept,
     } }, result => {
       setSelected(result.failed.map(item => item.id));
       setBulkErrors(result.failed.map(item => item.error));
       return `${result.applied} ${accept ? "accepted" : "dismissed"}${result.failed.length ? ` · ${result.failed.length} need attention` : ""}.`;
     });
   }
  return <>
    <div className="title-block with-action"><div>
      <h1>Changes</h1><p>Review implementation changes and proposed edits before they become knowledge.</p></div>
      {remote ? <Link className="button" href={hrefFor(workspace.id, "github")}><ScanLine size={15} /> Sync activity</Link>
        : workspace.repo && canWrite && <button className="button primary" disabled={busy} onClick={onSync}><ScanLine size={15} />{busy ? "Checking…" : "Check for changes"}</button>}</div>
    <div className="changes-grid"><section><div className="section-heading"><div><h2>Review inbox</h2><p>Repository evidence and suggestions from agents.</p></div><span className="section-meta">{pending.length + agentQueue.length} pending</span></div>
      <div className="filters review-tabs" aria-label="Review queue">{(["Inbox", "Deferred", "History"] as const).map(label =>
        <button key={label} aria-label={label} aria-pressed={label === tab} onClick={() => { setEditing(null); setTab(label); }}>
          {label} <span aria-hidden="true">{label === "Inbox" ? pending.length + agentQueue.length : label === "Deferred" ? deferred.length
            : reviewed.length + captures.filter(item => item.status !== "pending").length}</span></button>)}</div>
       {tab === "Inbox" && count > 0 && <div className="list-toolbar"><span>{count} selected</span><div className="action-row">
         <button className="button" disabled={busy} onClick={() => decide(false)}>Dismiss selected</button>
         <button className="button primary" disabled={busy || selectedCaptures.some(item => item.duplicateOf)} onClick={() => decide(true)}>Accept selected</button>
       </div>{selectedCaptures.some(item => item.duplicateOf) && <small>Review possible duplicates individually before accepting.</small>}</div>}
       {tab === "Inbox" && bulkErrors.length > 0 && <ul className="error message" role="alert">{bulkErrors.map((error, index) => <li key={index}>{error}</li>)}</ul>}
       {tab === "Inbox" && [...agentGroups].map(([run, items]) => <div key={run ?? "ungrouped"} className="proposal-list capture-list">
         <h3 className="queue-heading">{run ? `Enrichment run ${run.slice(0, 8)}` : "New knowledge"} · {items.length}</h3>{items.map(renderCapture)}</div>)}
      {tab === "Inbox" && (pending.length ? <div className="proposal-list">{agentQueue.length > 0 && <h3 className="queue-heading">Updates to existing knowledge · {pending.length}</h3>}
        {pending.map(renderProposal)}</div>
        : !agentQueue.length && <Empty title="You’re caught up">New proposals appear here when a source changes or an agent suggests knowledge.</Empty>)}
      {tab === "Deferred" && (deferred.length ? <div className="proposal-list">{deferred.map(renderProposal)}</div>
        : <Empty title="Nothing deferred">Deferred proposals return to the inbox after 24 hours.</Empty>)}
       {tab === "History" && (reviewed.length || captures.some(item => item.status !== "pending") ? <section><div className="section-heading"><div><h2>Review history</h2><p>Previously reviewed or replaced proposals.</p></div></div>
        <div className="outlined review-history">{reviewed.map(proposal => <div key={proposal.id}><CircleDot size={15} />
           <span><strong>{lookup.get(proposal.entityId)?.name}</strong><small>{proposal.summary}</small></span><span className="proposal-origin">{proposal.status}</span></div>)}
           {captures.filter(item => item.status !== "pending").map(item => <div key={item.id}><CircleDot size={15} />
             <span><strong>{item.summary}</strong><small>{item.actor}</small></span><span className="proposal-origin">{item.status}</span></div>)}</div>
      </section> : <Empty title="No review history">Reviewed proposals will appear here.</Empty>)}
     </section><aside className="changes-rail">{maintenance}<div className="rail-card sync-history"><div className="rail-label"><GitCommitHorizontal size={16} /><h2>Indexed snapshots</h2></div>
      {!syncs.length && <p>{workspace.demo ? "The sample workspace has no connected Git repository." : "No snapshot has been indexed."}</p>}
       {syncs.map(run => <div className="sync-row" key={`${run.createdAt}:${run.snapshot ?? run.commit}`}>
         <code>{sourceRevisionLabel(run)}</code><span>{run.changed} changed · {run.indexed} indexed</span><small>{dateLabel(run.createdAt)}</small>
      </div>)}
     </div></aside></div>
    {evidence.evidence && <EvidenceDialog evidence={evidence.evidence} onClose={evidence.close} />}
  </>;
}
