"use client";

import Link from "next/link";
import { useEffect, useId, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { beginAction } from "./pending.ts";
import type { CurationItem } from "../core/curation.ts";
import { claimCategories, concernLabels, concerns, confidenceLabels, kinds, sourceRevisionLabel } from "../core/model.ts";
import type { Entity, Source } from "../core/model.ts";
import type { ReviewRecord, ReviewValues } from "../core/review-records.ts";
import { EvidenceDialog, useEvidence } from "./evidence.tsx";
import type { Request } from "./evidence.tsx";
import { dateLabel, hrefFor } from "./ui.tsx";

const labels: Record<string, string> = {
  name: "Title or name", kind: "Knowledge type", description: "Description", expected: "Expected behavior",
  observed: "Observed implementation", category: "Concern classification", parentId: "Parent concept",
  sources: "Supporting source references", links: "Related concepts", associate: "Associate with existing concept",
  rationale: "Rationale", from: "Source concept", to: "Target concept", label: "Relationship label", claim: "Interpretation",
  confidence: "Confidence", excerpt: "Submitted excerpt",
};
const multiline: Record<string, number> = { description: 2000, expected: 4000, observed: 8000, rationale: 1000,
  sources: 36_000, links: 3000, claim: 450 };
const conceptSelect = new Set(["parentId", "associate", "from", "to"]);

function fieldLabel(key: string, item: CurationItem, values: ReviewValues) {
  if (key === "expected" && values.kind === "decision") return "Architectural decision";
  if (key === "expected" && values.kind === "requirement") return "Requirement statement";
  if (key === "category" && item.type === "interpretation") return "Interpretation category";
  if (key === "rationale" && values.kind === "decision") return "Decision rationale";
  return labels[key] ?? key;
}

function SourceList({ sources, open }: { sources: Source[]; open: (path: string, index: number) => void }) {
  return sources.length ? <ul className="review-source-list">{sources.map((source, index) =>
    <li key={index}><button type="button" className="text-button" onClick={() => open(source.path, index)}><code>{source.path}:{source.line}</code></button><small>{source.blob.slice(0, 12)} · {sourceRevisionLabel(source) ?? "Sample"}</small></li>)}</ul>
    : <p className="muted">No source references.</p>;
}

export function ReviewComparison({ item, entities, workspace, record, request }: {
  item: CurationItem; entities: Entity[]; workspace: string; record: ReviewRecord; request: Request;
}) {
  const evidence = useEvidence(request);
  const originalSource = (path: string, index: number) => void evidence.openProposal(path, workspace, item.id, item.kind, index, false);
  const reviewedSource = (path: string, index: number) => void evidence.openProposal(path, workspace, item.id, item.kind, index, true);
  const names = new Map(entities.map(entity => [entity.id, entity.name]));
  const target = entities.find(entity => entity.id === record.resultId);
  const original = record.original;
  const keys = Object.keys(original);
  const changed = keys.filter(key => original[key] !== record.reviewed[key] ||
    (key === "sources" && JSON.stringify(record.originalSources) !== JSON.stringify(record.sources)));
  const show = (key: string, value: string) => conceptSelect.has(key) ? names.get(value) ?? value : key === "category"
    ? concernLabels[value as keyof typeof concernLabels] ?? value : value;
  return <details className="review-details">
    <summary>Compare original and {record.outcome ? "reviewed version" : "saved draft"}</summary>
    <p className="muted">{record.outcome ? (record.outcome === "accepted" ? "Accepted" : "Dismissed") : "Draft saved"} by {record.reviewer} · {record.delegated ? "Delegated agent review" : "Human review"} · {dateLabel(new Date(record.updatedAt).toISOString())}
      {item.actor && <> · Submitted by {item.actor}</>}{item.runId && <> · Enrichment run <code>{item.runId.slice(0, 8)}</code></>}</p>
    {target && <Link className="text-button" href={hrefFor(workspace, target.kind, target.id)}>Open reviewed concept · {target.name}</Link>}
    {!changed.length && <p className="muted">No fields changed.</p>}
    {(changed.length ? changed : keys.filter(key => original[key])).map(key => <div className="proposal-field" key={key}>
      <strong>{fieldLabel(key, item, record.reviewed)}</strong>
      <div className="diff-block">
        <div><small>Original proposal</small>{key === "sources" ? <SourceList sources={record.originalSources} open={originalSource} /> : show(key, original[key]) || "Empty"}</div>
        <div><small>{record.outcome ? "Reviewed version" : "Saved draft"}</small>{key === "sources" ? <SourceList sources={record.sources} open={reviewedSource} /> : show(key, record.reviewed[key]) || "Empty"}</div>
      </div>
    </div>)}
    {changed.length > 0 && <details className="review-details"><summary>Full original submission</summary>
      <dl className="review-original">{keys.filter(key => original[key]).map(key => <div key={key}>
        <dt>{fieldLabel(key, item, original)}</dt>
        <dd>{key === "sources" ? <SourceList sources={record.originalSources} open={originalSource} /> : show(key, original[key])}</dd>
      </div>)}</dl>
    </details>}
    {evidence.evidence && <EvidenceDialog evidence={evidence.evidence} onClose={evidence.close} />}
  </details>;
}

export function ProposalCuration({ item, entities, workspace, canWrite, disabled, editVersion, request, onDirty }: {
  item: CurationItem; entities: Entity[]; workspace: string; canWrite: boolean; disabled?: boolean; editVersion?: number;
  request: Request; onDirty: (id: string, dirty: boolean) => void;
}) {
  const router = useRouter();
  const evidence = useEvidence(request);
  const fieldId = useId();
  const editButton = useRef<HTMLButtonElement>(null);
  const [editing, setEditing] = useState<{ version: number; editVersion?: number; lease: string; values: ReviewValues; dirty: boolean } | null>(null);
  const [saved, setSaved] = useState<ReviewRecord | null>(null);
  const [refresh, setRefresh] = useState(false);
  const [resetSources, setResetSources] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const record = saved && saved.version > (item.record?.version ?? 0) ? saved : item.record;
  const values = editing?.values ?? record?.reviewed ?? item.initialValues ?? item.values;
  const id = item.kind + ":" + item.id;
  function change(key: string, value: string) {
    setEditing(previous => previous ? { ...previous, values: { ...previous.values, [key]: value }, dirty: true } : null);
    onDirty(id, true);
  }
  const lease = editing?.lease;
  useEffect(() => {
    if (!lease) return;
    const body = { action: "lease-review", workspace, id: item.id, kind: item.kind, lease };
    const timer = setInterval(() => { void request(body).catch(failure => setError((failure as Error).message)); }, 240_000);
    return () => { clearInterval(timer); void request({ ...body, release: true }).catch(() => {}); };
  }, [lease, item.id, item.kind, workspace, request]);

  function stopEditing() {
    onDirty(id, false); setEditing(null); setRefresh(false); setResetSources(false);
    requestAnimationFrame(() => editButton.current?.focus());
  }
  async function decide(operation: "save" | "accept" | "dismiss") {
    if (operation === "dismiss" && editing?.dirty && !window.confirm("Dismiss this proposal and discard unsaved edits?")) return;
    // The control that started the decision shows it is working; the others wait without losing their place.
    const settle = beginAction();
    setPending(true); setError(""); setNotice("");
    try {
      const result = await request<ReviewRecord>({ action: "curate-proposal", workspace, fields: {
        id: item.id, kind: item.kind, version: editing?.version ?? record?.version ?? 0,
        editVersion: editing?.editVersion ?? editVersion, operation, values, refreshEvidence: refresh, resetSources,
      } });
      setSaved(result);
      stopEditing();
      setNotice(operation === "save" ? "Draft saved." : operation === "accept" ? "Proposal accepted." : "Proposal dismissed.");
      router.refresh();
    } catch (failure) { setError((failure as Error).message); }
    finally { setPending(false); settle(); }
  }
  const firstField = Object.keys(values).find(key => key !== "kind" || item.type === "entity");
  function control(key: string) {
    const id = fieldId + key;
    const name = fieldLabel(key, item, values);
    const options = key === "kind" ? kinds.map(value => [value, value])
      : key === "category" ? item.type === "interpretation" ? claimCategories.map(value => [value, value])
        : [["", "None"], ...concerns.map(value => [value, concernLabels[value]])]
      : key === "confidence" ? confidenceLabels.map(value => [value, value])
      : conceptSelect.has(key) ? [["", key === "associate" ? "Create a new concept" : "None"], ...entities.filter(entity => !entity.archivedAt)
          .map(entity => [entity.id, entity.name + " · " + entity.kind])] : null;
    const textLimit = item.type === "update" && (key === "description" || key === "expected") ? 8000 : multiline[key];
    const help = key === "expected" ? "Use this field for intended behavior or a decision. Put source-backed implementation details in Observed implementation."
      : key === "sources" ? "Use an indexed path and line per row, such as src/example.ts:12."
      : key === "links" ? "Use one relationship per row in the form label | concept name or ID."
      : key === "associate" ? "Attach reviewed citations and relationships to the selected concept. The reviewed wording stays in History."
      : null;
    const common = { id, disabled: pending, value: values[key], onChange: (event: React.ChangeEvent<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>) => change(key, event.target.value),
      "aria-describedby": help ? id + "-help" : undefined };
    return <div className="review-control" key={key}>
      <label htmlFor={id}>{name}</label>
      {options ? <select {...common}>{options.map(([value, title]) => <option key={value} value={value}>{title}</option>)}</select>
        : textLimit ? <textarea {...common} rows={key === "description" || key === "expected" || key === "observed" ? 4 : 2} maxLength={textLimit} />
          : <input {...common} maxLength={key === "name" ? 120 : 60} />}
      {help && <small id={id + "-help"}>{help}</small>}
    </div>;
  }
  return <div className="curation">
    {item.staleEvidence && !record?.outcome && <p className="discrepancy">Cited evidence has changed. Inspect the current source, then refresh or replace the citations before accepting.</p>}
    {item.sources.length > 0 && !record?.outcome && <details className="review-details"><summary>Original source evidence</summary><SourceList sources={item.sources} open={(path, index) => void evidence.openProposal(path, workspace, item.id, item.kind, index, false)} /></details>}
    {record && <ReviewComparison item={item} entities={entities} workspace={workspace} record={record} request={request} />}
    {notice && <p role="status">{notice}</p>}
    {error && <p className="error" role="alert">{error}</p>}
    {canWrite && !record?.outcome && (editing ? <form className="proposal-edit" onSubmit={event => { event.preventDefault(); void decide("save"); }}>
      {Object.keys(values).filter(key => key !== "excerpt" && (key !== "kind" || item.type === "entity")).map(control)}
      {"sources" in values && <label className="inline-check"><input type="checkbox" checked={refresh} onChange={event => {
        setRefresh(event.target.checked); setEditing(previous => previous && { ...previous, dirty: true }); onDirty(id, true);
      }} /> Refresh citations to the current indexed source</label>}
      <div className="action-row">
        <button type="button" className="button" disabled={pending} onClick={() => {
          if (editing.dirty && !window.confirm("Replace unsaved edits with the original proposal?")) return;
          setEditing({ ...editing, values: { ...item.values }, dirty: true }); setRefresh(false); setResetSources(true); onDirty(id, true);
        }}>Reset to original proposal</button>
        <button type="button" className="button" disabled={pending} onClick={() => {
          if (editing.dirty && !window.confirm("Discard unsaved edits?")) return;
          setError(""); stopEditing();
        }}>Cancel</button>
        <button className="button" disabled={pending}>Save draft</button>
        <button type="button" className="button" disabled={pending} onClick={() => void decide("dismiss")}>Dismiss</button>
        <button type="button" className="button primary" disabled={pending || disabled} onClick={() => void decide("accept")}>Accept with edits</button>
      </div>
    </form> : <div className="action-row curation-actions">
      <button className="button" ref={editButton} disabled={pending} onClick={async () => {
        setError(""); setNotice(""); setPending(true);
        const settle = beginAction();
        try {
          const lease = await request<string>({ action: "lease-review", workspace, id: item.id, kind: item.kind });
          setEditing({ version: record?.version ?? 0, editVersion, lease, values: { ...values }, dirty: false });
          requestAnimationFrame(() => document.getElementById(fieldId + firstField)?.focus());
        } catch (failure) { setError((failure as Error).message); }
        finally { setPending(false); settle(); }
      }}>{record ? "Edit draft" : "Edit"}</button>
      <button className="button" disabled={pending} onClick={() => void decide("dismiss")}>Dismiss</button>
      <button className="button primary" disabled={pending || disabled || item.staleEvidence} onClick={() => void decide("accept")}>
        {record ? "Accept with edits" : "Accept"}</button>
    </div>)}
    {evidence.evidence && <EvidenceDialog evidence={evidence.evidence} onClose={evidence.close} />}
  </div>;
}
