import Link from "next/link";
import { Archive, Bot, ClipboardCopy, GitMerge } from "lucide-react";
import { useState } from "react";
import type { EnrichmentRun } from "../core/enrichment.ts";
import type { Conflict, DuplicatePair } from "../core/lifecycle.ts";
import type { Entity } from "../core/model.ts";
import { Dialog, hrefFor } from "./ui.tsx";
import { useViewDetails, ViewDetailsStatus } from "./view-details.tsx";
import type { Mutate } from "./workspace.tsx";

export interface ReviewDetails {
  runs: EnrichmentRun[]; analyze: boolean; archived: Entity[];
  mergeTargets: Pick<Entity, "id" | "name">[];
}
type MaintenanceFindings = { duplicates: DuplicatePair[]; conflicts: Conflict[]; entities: Pick<Entity, "id" | "kind" | "expected">[] };

export function Maintenance({ details, workspace, revision, canWrite, busy, error, mutate }: {
  details: ReviewDetails; workspace: string; revision: number; canWrite: boolean; busy: boolean; error: string; mutate: Mutate;
}) {
  const [merge, setMerge] = useState<DuplicatePair | null>(null);
  const [copyStatus, setCopyStatus] = useState("");
  const report = useViewDetails<MaintenanceFindings>(workspace, "maintenance", revision, details.analyze);
  const findings = details.analyze ? report.result : undefined;
  const { duplicates, conflicts, entities } = findings ?? { duplicates: [], conflicts: [], entities: [] };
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
        {open && <button className="button" disabled={busy} onClick={() => void mutate({ action: "close-enrichment", workspace }, () => "Enrichment closed.")}>Close run</button>}
      </div>}
      <p role="status">{copyStatus}</p>
      <Link className="text-button" href={hrefFor(workspace, "integrations")}>Agent setup</Link>
    </section>
    <section className="rail-card">
      <div className="rail-label"><GitMerge size={16} /><h2>Knowledge maintenance</h2></div>
      {details.analyze && <ViewDetailsStatus report={report} label="Checking for likely duplicates and conflicts…" />}
      {(!details.analyze || report.result) && !duplicates.length && !conflicts.length && <p>No likely duplicates or conflicts found.</p>}
      {duplicates.length > 0 && <details open><summary>Possible duplicates ({duplicates.length})</summary>
        <ul className="maintenance-list">{duplicates.map(pair => <li key={`${pair.keep.id}:${pair.other.id}`}>
          <Link href={hrefFor(workspace, pair.keep.kind, pair.keep.id)}>{pair.keep.name}</Link>{" · "}
          <Link href={hrefFor(workspace, pair.other.kind, pair.other.id)}>{pair.other.name}</Link>
          <small>{pair.reason}</small>
          {canWrite && <button className="text-button" onClick={() => setMerge(pair)}>Review merge…</button>}
        </li>)}</ul></details>}
      {conflicts.length > 0 && <details><summary>Possible conflicts ({conflicts.length})</summary>
        <ul className="maintenance-list">{conflicts.map(pair => <li key={`${pair.a.id}:${pair.b.id}`}>
          {[pair.a, pair.b].map(item => <Link key={item.id} className="chip" href={hrefFor(workspace, entities.find(entity => entity.id === item.id)?.kind, item.id)}>{item.name}</Link>)}
          <small>{pair.reason}</small></li>)}</ul></details>}
      <details><summary><Archive size={13} /> Archive ({details.archived.length})</summary>
        {!details.archived.length && <p>No archived entities.</p>}
        <ul className="maintenance-list">{details.archived.map(item => <li key={item.id}><strong>{item.name}</strong>
          {item.mergedInto ? <small>Merged into {details.mergeTargets.find(entity => entity.id === item.mergedInto)?.name ?? "an archived entity"}</small>
            : canWrite && <button className="text-button" disabled={busy} onClick={() => void mutate({
              action: "archive", workspace, id: item.id, restore: true,
            }, () => "Entity restored.")}>Restore</button>}
        </li>)}</ul>
      </details>
    </section>
    {merge && <Dialog title="Merge knowledge" onClose={() => { if (!busy) setMerge(null); }}>
      <div className="dialog-form">
        <p>Keep <strong>{merge.keep.name}</strong> and archive <strong>{merge.other.name}</strong>. References move to the kept entity. Its existing wording takes precedence.</p>
        <div className="diff-block">{[merge.keep, merge.other].map(item => <div key={item.id}><small>{item.name}</small>
          {entities.find(entity => entity.id === item.id)?.expected || "No intended behavior documented."}</div>)}</div>
        {error && <p className="error" role="alert">{error}</p>}
        <div className="dialog-actions"><button className="button primary" disabled={busy} onClick={() => void mutate({
          action: "merge", workspace, keep: merge.keep.id, other: merge.other.id,
        }, () => { setMerge(null); return "Knowledge merged."; })}>Confirm merge</button></div>
      </div>
    </Dialog>}
  </>;
}
