"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import type { knowledgeHistory } from "../core/knowledge-operations.ts";
import type { EnrichmentRun } from "../core/enrichment.ts";
import type { pendingReviewCounts } from "../core/review-records.ts";
import type { Request } from "./evidence.tsx";
import { Dialog, hrefFor } from "./ui.tsx";

type History = ReturnType<typeof knowledgeHistory>;
type Status = { runs: EnrichmentRun[]; pending: ReturnType<typeof pendingReviewCounts>; recentVerification: number };
const undoable = new Set(["create", "update", "restore-revision", "link", "archive"]);

export function KnowledgeActivity({ workspace, request, canUndo, compact = false }: {
  workspace: string; request: Request; canUndo?: boolean; compact?: boolean;
}) {
  const [history, setHistory] = useState<History>([]);
  const [status, setStatus] = useState<Status | null>(null);
  const [filters, setFilters] = useState<Record<string, string | number>>({});
  const [detail, setDetail] = useState<History[number] | null>(null);
  const [undo, setUndo] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const scope = { workspace };
  useEffect(() => {
    const controller = new AbortController();
    const failed = (failure: Error) => { if (!controller.signal.aborted) setError(failure.message); };
    void request<History>({ action: "delegated-history", workspace, ...filters }, controller.signal).then(setHistory, failed);
    if (compact) void request<Status>({ action: "delegated-status", workspace }, controller.signal).then(setStatus, failed);
    return () => controller.abort();
  }, [workspace, request, filters, compact]);

  async function open(id: string) {
    setError(""); setNotice(""); setBusy(true);
    try {
      const [entry] = await request<History>({ action: "delegated-history", workspace, id });
      setDetail(entry ?? null);
    } catch (failure) { setError((failure as Error).message); }
    finally { setBusy(false); }
  }

  return <section className={compact ? "delegated-overview" : "delegated-history"}>
    <h3>{compact ? "Repository activity" : "Delegated knowledge changes"}</h3>
    {status && <p className="section-meta">{status.pending.total} pending reviews · {status.recentVerification} verification records in the last 7 days
      {status.runs[0] && <> · {status.runs[0].status === "open" ? "Open enrichment" : "Last enrichment"}{status.runs[0].focus && ` · ${status.runs[0].focus}`}</>}</p>}
    {!compact && <form className="delegated-filters" onSubmit={event => {
      event.preventDefault();
      const fields = new FormData(event.currentTarget);
      const date = String(fields.get("date") ?? "");
      const values: Record<string, string | number> = Object.fromEntries(["client", "session", "run", "operation"].flatMap(key => {
        const value = String(fields.get(key) ?? "").trim();
        return value ? [[key, value]] : [];
      }));
      if (date) values.since = new Date(date).getTime();
      setFilters(values);
    }}>
      <label>Agent adapter<input name="client" placeholder="opencode" maxLength={100} /></label>
      <label>Session ID<input name="session" maxLength={100} /></label>
      <label>Enrichment run ID<input name="run" maxLength={100} /></label>
      <label>Operation<select name="operation"><option value="">All</option>{["create","update","link","archive","restore-revision","merge","resolve-proposal","accept-evidence"].map(item =>
        <option key={item}>{item}</option>)}</select></label>
      <label>Since<input name="date" type="date" /></label>
      <button className="button">Filter history</button>
    </form>}
    {error && !detail && <p role="alert" className="error">{error}</p>}
    {history.length ? <ul className="delegated-entries">{(compact ? history.slice(0,3) : history).map(entry => <li key={entry.id}>
      <button className="text-button" disabled={busy} onClick={() => void open(String(entry.id))}>{entry.reason}</button>
      <small>{entry.client} · {entry.changes.length} {entry.changes.length === 1 ? "change" : "changes"} · {new Date(Number(entry.createdAt)).toLocaleString()}</small>
    </li>)}</ul> : <p className="section-meta">No delegated knowledge changes in this view.</p>}
    {!compact && <div className="action-row">
      {Number(filters.offset ?? 0) > 0 && <button className="button" onClick={() => setFilters({ ...filters, offset: Number(filters.offset) - 12 })}>Previous</button>}
      {history.length === 12 && <button className="button" onClick={() => setFilters({ ...filters, offset: Number(filters.offset ?? 0) + 12 })}>Next</button>}
    </div>}
    {compact && <Link className="text-button" href={hrefFor(workspace, "changes")}>Open change review</Link>}
    {detail && <Dialog title="Delegated knowledge receipt" wide onClose={() => { if (!busy) { setDetail(null); setUndo(null); } }}>
      <div className="dialog-form delegated-receipt">
        <p>{detail.reason}</p>
        <p className="section-meta">{detail.actor} · Authorized by {detail.grantedBy} · {new Date(Number(detail.createdAt)).toLocaleString()}</p>
        {detail.session && <p>Session <code>{detail.session}</code></p>}{detail.run && <p>Enrichment run <code>{detail.run}</code></p>}
        {detail.detail?.map((change, ordinal) => {
          const reverted = detail.undone.find(item => item.ordinal === ordinal);
          return <details className="review-details" key={ordinal}><summary>{change.operation} · {change.after?.name ?? change.before?.name ?? "Proposal decision"}</summary>
            <div className="diff-block"><div><small>Before</small><pre>{change.before ? JSON.stringify(change.before,null,2) : "None"}</pre></div>
              <div><small>Applied</small><pre>{change.after ? JSON.stringify(change.after,null,2) : "None"}</pre></div></div>
            {change.detail !== undefined && <details><summary>Operation details</summary><pre>{JSON.stringify(change.detail,null,2)}</pre></details>}
            {reverted ? <p>Reversed by {reverted.actor} in revision {reverted.revision}. {reverted.reason}</p>
              : canUndo && undoable.has(change.operation) && <button className="button" onClick={() => setUndo(ordinal)}>Undo this change</button>}
          </details>;
        })}
        {undo !== null && <form className="proposal-edit" onSubmit={async event => {
          event.preventDefault(); setError(""); setNotice(""); setBusy(true);
          const form = new FormData(event.currentTarget);
          try {
            await request({ action: "undo-delegated", ...scope, id: detail.id, ordinal: undo, reason: String(form.get("reason")) });
            setUndo(null); await open(String(detail.id)); setNotice("Change reversed in a new revision.");
          } catch (failure) { setError((failure as Error).message); }
          finally { setBusy(false); }
        }}>
          <label>Reason for undo<input name="reason" required minLength={8} maxLength={500} /></label>
          <div className="action-row"><button type="button" className="button" disabled={busy} onClick={() => setUndo(null)}>Cancel undo</button>
            <button className="button primary" disabled={busy}>Confirm undo</button></div>
        </form>}
        {notice && <p role="status">{notice}</p>}{error && <p role="alert" className="error">{error}</p>}
      </div>
    </Dialog>}
  </section>;
}
