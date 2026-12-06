"use client";

import Link from "next/link";
import { useCallback, useState } from "react";
import { useRouter } from "next/navigation";
import { ArrowUpRight, CircleAlert, CircleCheck, Clock3, GitCommitHorizontal, Link2, ScanLine } from "lucide-react";
import type { CaptureProposal } from "../core/capture.ts";
import { concernLabels, evidenceOnly, possibleDiscrepancy, sourceRevisionLabel } from "../core/model.ts";
import type { Proposal, WorkspaceData } from "../core/model.ts";
import type { Connection, JobSummary } from "../core/github/repositories.ts";
import { EvidenceDialog, useEvidence } from "./evidence.tsx";
import type { Request } from "./evidence.tsx";
import { dateLabel, Empty, hrefFor, KindIcon } from "./ui.tsx";
import type { ReactNode } from "react";
import type { bulkReview } from "../core/lifecycle.ts";
import type { CurationItem } from "../core/curation.ts";
import type { SemanticClaim } from "../core/semantic.ts";
import type { pendingReviewCounts } from "../core/review-records.ts";
import { KnowledgeActivity } from "./knowledge-activity.tsx";
import { ProposalCuration, ReviewComparison } from "./proposal-curation.tsx";
import type { Mutate } from "./workspace.tsx";
import { Problem } from "./loading-ui.tsx";
import { describeFailure } from "./interaction-rules.ts";
import type { Failure } from "./interaction-rules.ts";
import { useLeaveGuard } from "./navigation.tsx";

/** A failed action on one review item, shown beside it. `retry` repeats the same request when that is safe. */
type ItemFailure = Failure & { title: string; again?: () => void };

export function Changes({ data, remote, jobs, busy, onSync, request, asOf, captures, claimQueue, curation, pendingCounts, canWrite, canAdmin, mutate, maintenance }: {
  data: WorkspaceData; remote: Connection | null; jobs: JobSummary[]; busy: boolean; onSync: () => void;
  captures: CaptureProposal[]; claimQueue: SemanticClaim[]; curation: CurationItem[]; canWrite: boolean; canAdmin: boolean;
  pendingCounts: ReturnType<typeof pendingReviewCounts> | null;
  request: Request; asOf: number;
  mutate: Mutate; maintenance?: ReactNode;
}) {
  const { workspace, entities, proposals, syncs, relationships } = data;
  const [tab, setTab] = useState<"Inbox" | "Deferred" | "History">("Inbox");
  const [dirty, setDirty] = useState<string[]>([]);
  const markDirty = useCallback((id: string, active: boolean) => {
    setDirty(previous => active ? (previous.includes(id) ? previous : [...previous, id]) : previous.filter(value => value !== id));
  }, []);
  useLeaveGuard(dirty.length > 0, "Leave Change review and discard unsaved edits?");
  const router = useRouter();
  const [selected, setSelected] = useState<string[]>([]);
  // Failures that belong to one item stay beside it; items not on screen are listed above the queue.
  const [failures, setFailures] = useState<Record<string, ItemFailure>>({});
  const clear = (ids: string[]) => setFailures(previous => {
    if (!ids.some(id => id in previous)) return previous;
    const next = { ...previous };
    for (const id of ids) delete next[id];
    return next;
  });
  /** Runs one item's action; a failure keeps the item, its draft and its controls, and is reported beside it. */
  function act<T>(id: string, title: string, body: Record<string, unknown>, done: (value: T) => string | void) {
    void mutate<T>(body, value => { clear([id]); return done(value); }, {
      scope: id,
      onError: error => setFailures(previous => ({ ...previous, [id]: { ...describeFailure(error), title, again: () => act(id, title, body, done) } })),
    });
  }
  const review = (proposal: Proposal, status: "accepted" | "dismissed") => act<Proposal>(proposal.id,
    status === "accepted" ? "This update was not accepted" : "This update was not dismissed",
    { action: "review", workspace: workspace.id, id: proposal.id, editVersion: proposal.editVersion, status }, () => `Proposal ${status}.`);
  const schedule = (id: string, defer: boolean) => act(id, defer ? "This update was not deferred" : "This update was not returned to the inbox",
    { action: "schedule-proposal", workspace: workspace.id, id, defer }, () => defer ? "Deferred for 24 hours." : "Returned to inbox.");
  const failure = (id: string) => {
    const item = failures[id];
    return item && <Problem compact title={item.title} onRetry={item.retry ? item.again : undefined} retryLabel="Try again" actions={<>
      {item.refresh && <button type="button" className="button" onClick={() => { clear([id]); router.refresh(); }}>Refresh inbox</button>}
      <button type="button" className="text-button" onClick={() => clear([id])}>Dismiss message</button></>}>
      {item.message}</Problem>;
  };
  const evidence = useEvidence(request);
  const pending = proposals.filter(proposal => proposal.status === "pending" && (!proposal.deferredUntil || proposal.deferredUntil <= asOf));
  const deferred = proposals.filter(proposal => proposal.status === "pending" && (proposal.deferredUntil ?? 0) > asOf);
  const reviewed = proposals.filter(proposal => proposal.status !== "pending");
  const reviewItems = new Map(curation.map(item => [item.kind + ":" + item.id, item]));
  const editor = (kind: CurationItem["kind"], id: string, editVersion?: number, disabled?: boolean) => {
    const item = reviewItems.get(kind + ":" + id);
    return item && <ProposalCuration item={item} entities={entities} workspace={workspace.id} canWrite={canWrite}
      request={request} onDirty={markDirty} editVersion={editVersion} disabled={disabled} />;
  };
  const history = (kind: CurationItem["kind"], id: string) => {
    const item = reviewItems.get(kind + ":" + id);
    return item?.record && <ReviewComparison item={item} record={item.record} entities={entities} workspace={workspace.id} request={request} />;
  };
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
        <span className="proposal-origin">{evidenceOnly(proposal, entity) ? "Evidence only" : proposal.origin}</span></div>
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
      {proposal.origin === "agent" && editor("update", proposal.id, proposal.editVersion, stale)}
      {failure(proposal.id)}
      <footer><span>{stale ? "Based on an older revision" : tab === "Deferred" && proposal.deferredUntil
        ? `Until ${dateLabel(new Date(proposal.deferredUntil).toISOString())}` : dateLabel(proposal.createdAt)}</span>
         {canWrite && <div className="action-row">
          {proposal.origin === "repository" && select(proposal.id, entity.name)}
          <button className="button" disabled={busy || dirty.includes("update:" + proposal.id)} onClick={() => schedule(proposal.id, tab !== "Deferred")}><Clock3 size={14} />{tab === "Deferred" ? "Return" : "Defer"}</button>
          {proposal.origin === "repository" && <>
            <button className="button" disabled={busy} onClick={() => review(proposal, "dismissed")}>Dismiss</button>
            <button className="button primary" disabled={busy} onClick={() => review(proposal, "accepted")}><CircleCheck size={15} /> Accept update</button>
          </>}</div>}</footer>
    </article>;
  }
  function renderCapture(item: CaptureProposal) {
    const payload = item.payload as Record<string, unknown>;
    const entityPayload = captureEntity(item);
    const duplicate = reviewItems.get("capture:" + item.id)?.duplicate;
    const link = item.type === "link" ? payload as { from: string; to: string; label: string; rationale: string } : null;
    return <article className="proposal capture" key={item.id}>
      <div className="proposal-heading"><span className="capture-title">{entityPayload ? <KindIcon kind={entityPayload.kind} /> : <Link2 size={14} />}
        <strong>{entityPayload ? `New ${entityPayload.kind}: ${entityPayload.name}` : `${lookup.get(link!.from)?.name} ${link!.label} ${lookup.get(link!.to)?.name}`}</strong></span>
        <span className="proposal-origin" title="Submitted through MCP">{item.actor}</span></div>
       <p>{entityPayload?.rationale ?? link?.rationale}</p>
       {entityPayload?.category && <p className="section-meta">{concernLabels[entityPayload.category]}</p>}
       {duplicate && <div className="discrepancy"><CircleAlert size={14} /><span>Possible duplicate: {duplicate.type === "entity" && lookup.has(duplicate.id)
         ? <Link href={hrefFor(workspace.id, lookup.get(duplicate.id)?.kind, duplicate.id)}>{duplicate.name}</Link> : duplicate.name}</span></div>}
      {entityPayload && <>
        {entityPayload.description && <div className="proposal-field"><strong>Description</strong><div className="capture-text">{entityPayload.description}</div></div>}
        {entityPayload.expected && <div className="proposal-field"><strong>{entityPayload.kind === "decision" ? "Decision" : "Expected behavior"}</strong><div className="capture-text">{entityPayload.expected}</div></div>}
        {(entityPayload.links.length > 0 || entityPayload.parentId) && <div className="proposal-impact">
          {entityPayload.parentId && <span>under {lookup.get(entityPayload.parentId)?.name}</span>}
          {entityPayload.links.map(edge => <span key={edge.target}>{edge.label} {lookup.get(edge.target)?.name}</span>)}</div>}
      </>}
      {editor("capture", item.id)}
      {failure(item.id)}
      <footer><span>{dateLabel(new Date(item.createdAt).toISOString())} ? New concepts start unverified</span></footer>
    </article>;
  }
   const agentQueue = captures.filter(item => item.status === "pending");
   const agentGroups = new Map<string | null, CaptureProposal[]>();
   for (const item of agentQueue) {
     const group = agentGroups.get(item.runId);
     if (group) group.push(item); else agentGroups.set(item.runId, [item]);
   }
   const selectedProposals = pending.filter(item => selected.includes(item.id));
   const queuedClaims = claimQueue.filter(claim => claim.state === "pending");
   const reviewedClaims = claimQueue.filter(claim => claim.state !== "pending");
   const evidenceUpdates = pending.filter(proposal => {
     const entity = lookup.get(proposal.entityId);
     return entity && evidenceOnly(proposal, entity);
   });
   const count = selectedProposals.length;
   /** Bulk reviews apply each item in its own transaction: applied items stay applied and each failure stays with its item. */
   function reportBulk(failed: { id: string; error: string }[], title: string) {
     setFailures(previous => {
       const next = { ...previous };
       for (const item of failed) next[item.id] = { message: item.error, retry: false, refresh: true, title };
       return next;
     });
   }
   const shown = new Set([...pending, ...deferred].map(item => item.id).concat(agentQueue.map(item => item.id)));
   const elsewhere = Object.entries(failures).filter(([id]) => !shown.has(id));
   const evidenceBulk = () => {
     if (!window.confirm(`Accept ${Math.min(200, evidenceUpdates.length)} evidence-only updates? Each will be checked again before it is applied.`)) return;
     void mutate<ReturnType<typeof bulkReview>>({ action: "accept-evidence-updates", workspace: workspace.id,
       items: evidenceUpdates.slice(0, 200).map(({ id, editVersion }) => ({ id, editVersion })) }, result => {
         reportBulk(result.failed, "This evidence update was not accepted");
         return `${result.applied} evidence updates accepted${result.failed.length ? ` · ${result.failed.length} need attention` : ""}.`;
       });
   };
   function decide(accept: boolean) {
     if (!count) return;
     void mutate<ReturnType<typeof bulkReview>>({ action: "bulk-review", workspace: workspace.id, fields: {
       proposals: selectedProposals.map(({ id, editVersion }) => ({ id, editVersion })), accept,
     } }, result => {
       setSelected(result.failed.map(item => item.id));
       reportBulk(result.failed, accept ? "This update was not accepted" : "This update was not dismissed");
       return `${result.applied} ${accept ? "accepted" : "dismissed"}${result.failed.length ? ` · ${result.failed.length} need attention` : ""}.`;
     });
   }
  return <>
    <div className="title-block with-action"><div>
      <h1>Changes</h1><p>Review implementation changes and proposed edits before they become knowledge.</p></div>
      {remote ? <Link className="button" href={hrefFor(workspace.id, "github")}><ScanLine size={15} /> Sync activity</Link>
        : workspace.repo && canWrite && <button className="button primary" disabled={busy} onClick={onSync}><ScanLine size={15} />{busy ? "Checking…" : "Check for changes"}</button>}</div>
    <div className="changes-grid"><section><div className="section-heading"><div><h2>Review inbox</h2><p>{pendingCounts?.repository ?? 0} repository · {pendingCounts?.agent ?? 0} agent{pendingCounts?.provider ? ` · ${pendingCounts.provider} provider` : ""}</p></div><span className="section-meta">{pendingCounts?.total ?? 0} pending</span></div>
      <div className="filters review-tabs" aria-label="Review queue">{(["Inbox", "Deferred", "History"] as const).map(label =>
        <button key={label} aria-label={label} aria-pressed={label === tab} onClick={() => { if (label === tab || (dirty.length && !window.confirm("Discard unsaved edits and change tabs?"))) return; setDirty([]); setTab(label); }}>
          {label} <span aria-hidden="true">{label === "Inbox" ? (pendingCounts?.total ?? 0) - (pendingCounts?.deferred ?? 0) : label === "Deferred" ? pendingCounts?.deferred ?? 0
            : reviewed.length + reviewedClaims.length + captures.filter(item => item.status !== "pending").length}</span></button>)}</div>
       {tab === "Inbox" && canWrite && evidenceUpdates.length > 0 && <div className="list-toolbar"><span>Source references changed. Observed behavior is unchanged.</span>
         <button className="button" disabled={busy} onClick={evidenceBulk}>Accept {Math.min(200, evidenceUpdates.length)} evidence-only updates</button></div>}
       {tab === "Inbox" && count > 0 && <div className="list-toolbar"><span>{count} selected</span><div className="action-row">
         <button className="button" disabled={busy} onClick={() => decide(false)}>Dismiss selected</button>
         <button className="button primary" disabled={busy} onClick={() => decide(true)}>Accept selected</button>
       </div></div>}
       {tab === "Inbox" && elsewhere.length > 0 && <Problem compact title={`${elsewhere.length} ${elsewhere.length === 1 ? "item needs" : "items need"} attention`}
         actions={<button type="button" className="text-button" onClick={() => clear(elsewhere.map(([id]) => id))}>Dismiss messages</button>}>
         <ul>{elsewhere.map(([id, item]) => <li key={id}>{item.message}</li>)}</ul></Problem>}
       {tab === "Inbox" && [...agentGroups].map(([run, items]) => <div key={run ?? "ungrouped"} className="proposal-list capture-list">
         <h3 className="queue-heading">{run ? `Enrichment run ${run.slice(0, 8)}` : "New knowledge"} · {items.length}</h3>{items.map(renderCapture)}</div>)}
      {tab === "Inbox" && queuedClaims.length > 0 && <div className="proposal-list capture-list"><h3 className="queue-heading">Interpretations · {queuedClaims.length}</h3>
        {queuedClaims.map(claim => <article className="proposal" key={claim.id}>
          <div className="proposal-heading"><strong>{lookup.get(claim.entityId)?.name ?? "Interpretation"}</strong><span className="proposal-origin">{claim.category}</span></div>
          <p>{claim.claim}</p>{claim.actor && <p className="section-meta">{claim.actor}</p>}
          {editor("interpretation", claim.id)}</article>)}</div>}
      {tab === "Inbox" && (pending.length ? <div className="proposal-list">{agentQueue.length > 0 && <h3 className="queue-heading">Updates to existing knowledge · {pending.length}</h3>}
        {pending.map(renderProposal)}</div>
        : !agentQueue.length && !queuedClaims.length && <Empty title="You’re caught up">New proposals appear here when a source changes or an agent suggests knowledge.</Empty>)}
      {tab === "Deferred" && (deferred.length ? <div className="proposal-list">{deferred.map(renderProposal)}</div>
        : <Empty title="Nothing deferred">Deferred proposals return to the inbox after 24 hours.</Empty>)}
       {tab === "History" && <KnowledgeActivity workspace={workspace.id} request={request} canUndo={canAdmin} />}
       {tab === "History" && (reviewed.length || reviewedClaims.length || captures.some(item => item.status !== "pending") ? <section><div className="section-heading"><div><h2>Review history</h2><p>Previously reviewed or replaced proposals.</p></div></div>
        <div className="proposal-list">{reviewed.map(proposal => <article className="proposal" key={proposal.id}>
          <div className="proposal-heading"><strong>{lookup.get(proposal.entityId)?.name}</strong><span className="proposal-origin">{proposal.status}</span></div>
          <p>{proposal.summary}</p>{history("update", proposal.id)}</article>)}
          {captures.filter(item => item.status !== "pending").map(item => <article className="proposal" key={item.id}>
            <div className="proposal-heading"><strong>{item.summary}</strong><span className="proposal-origin">{item.status}</span></div>
            <p>{item.actor}</p>{history("capture", item.id)}</article>)}
          {reviewedClaims.map(claim => <article className="proposal" key={claim.id}>
            <div className="proposal-heading"><strong>{lookup.get(claim.entityId)?.name ?? "Interpretation"}</strong><span className="proposal-origin">{claim.state}</span></div>
            <p>{claim.claim}</p>{history("interpretation", claim.id)}</article>)}</div>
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
