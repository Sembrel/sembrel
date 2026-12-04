import Link from "next/link";
import { Archive, Bot, ClipboardCopy, GitMerge } from "lucide-react";
import { useState } from "react";
import type { EnrichmentRun } from "../core/enrichment.ts";
import type { Conflict, DuplicatePair } from "../core/lifecycle.ts";
import type { Entity, WorkspaceData } from "../core/model.ts";
import { Dialog, hrefFor } from "./ui.tsx";
import type { Mutate } from "./workspace.tsx";

export interface ReviewDetails {
  runs: EnrichmentRun[]; duplicates: DuplicatePair[]; conflicts: Conflict[]; archived: Entity[];
}

export function Maintenance({ details, data, canWrite, busy, error, mutate }: {
  details: ReviewDetails; data: WorkspaceData; canWrite: boolean; busy: boolean; error: string; mutate: Mutate;
}) {
  const [merge, setMerge] = useState<DuplicatePair | null>(null);
  const [copyStatus, setCopyStatus] = useState("");
  const { workspace } = data;
  const open = details.runs.find(run => run.status === "open");
  return <>
    <section className="rail-card">
      <div className="rail-label"><Bot size={16} /><h2>Agent enrichment</h2></div>
      <p>{open ? `${open.counts.pending} pending · ${open.counts.accepted} accepted · ${open.counts.duplicates} possible duplicates` :
        "Ask a coding agent to map journeys, contracts, and rules to source evidence."}</p>
      {open?.focus && <p>{open.focus}</p>}
      {canWrite && <div className="action-row">
        <button className="button" onClick={async () => {
          try {
            await navigator.clipboard.writeText("Use this repository’s Sembrel MCP connection. Call start_enrichment and follow its brief. Inspect the committed code, cite indexed paths and lines, and submit precise reviewable proposals. Summarize any gaps with record_work.");
            setCopyStatus("Prompt copied.");
          } catch { setCopyStatus("Clipboard unavailable. Ask your agent to call start_enrichment."); }
        }}><ClipboardCopy size={13} /> Copy agent prompt</button>
        {open && <button className="button" disabled={busy} onClick={() => void mutate({ action: "close-enrichment", workspace: workspace.id }, () => "Enrichment closed.")}>Close run</button>}
      </div>}
      <p role="status">{copyStatus}</p>
      <Link className="text-button" href={hrefFor(workspace.id, "integrations")}>Agent setup</Link>
    </section>
    <section className="rail-card">
      <div className="rail-label"><GitMerge size={16} /><h2>Knowledge maintenance</h2></div>
      {!details.duplicates.length && !details.conflicts.length && <p>No likely duplicates or conflicts found.</p>}
      {details.duplicates.length > 0 && <details open><summary>Possible duplicates ({details.duplicates.length})</summary>
        <ul className="maintenance-list">{details.duplicates.map(pair => <li key={`${pair.keep.id}:${pair.other.id}`}>
          <Link href={hrefFor(workspace.id, pair.keep.kind, pair.keep.id)}>{pair.keep.name}</Link>{" · "}
          <Link href={hrefFor(workspace.id, pair.other.kind, pair.other.id)}>{pair.other.name}</Link>
          <small>{pair.reason}</small>
          {canWrite && <button className="text-button" onClick={() => setMerge(pair)}>Review merge…</button>}
        </li>)}</ul></details>}
      {details.conflicts.length > 0 && <details><summary>Possible conflicts ({details.conflicts.length})</summary>
        <ul className="maintenance-list">{details.conflicts.map(pair => <li key={`${pair.a.id}:${pair.b.id}`}>
          {[pair.a, pair.b].map(item => <Link key={item.id} className="chip" href={hrefFor(workspace.id, data.entities.find(entity => entity.id === item.id)?.kind, item.id)}>{item.name}</Link>)}
          <small>{pair.reason}</small></li>)}</ul></details>}
      <details><summary><Archive size={13} /> Archive ({details.archived.length})</summary>
        {!details.archived.length && <p>No archived entities.</p>}
        <ul className="maintenance-list">{details.archived.map(item => <li key={item.id}><strong>{item.name}</strong>
          {item.mergedInto ? <small>Merged into {data.entities.find(entity => entity.id === item.mergedInto)?.name ?? "an archived entity"}</small>
            : canWrite && <button className="text-button" disabled={busy} onClick={() => void mutate({
              action: "archive", workspace: workspace.id, id: item.id, restore: true,
            }, () => "Entity restored.")}>Restore</button>}
        </li>)}</ul>
      </details>
    </section>
    {merge && <Dialog title="Merge knowledge" onClose={() => { if (!busy) setMerge(null); }}>
      <div className="dialog-form">
        <p>Keep <strong>{merge.keep.name}</strong> and archive <strong>{merge.other.name}</strong>. References move to the kept entity. Its existing wording takes precedence.</p>
        <div className="diff-block">{[merge.keep, merge.other].map(item => <div key={item.id}><small>{item.name}</small>
          {data.entities.find(entity => entity.id === item.id)?.expected || "No intended behavior documented."}</div>)}</div>
        {error && <p className="error" role="alert">{error}</p>}
        <div className="dialog-actions"><button className="button primary" disabled={busy} onClick={() => void mutate({
          action: "merge", workspace: workspace.id, keep: merge.keep.id, other: merge.other.id,
        }, () => { setMerge(null); return "Knowledge merged."; })}>Confirm merge</button></div>
      </div>
    </Dialog>}
  </>;
}
