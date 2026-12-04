"use client";

import { CircleDot, Sparkles } from "lucide-react";
import Link from "next/link";
import { sourceRevisionLabel } from "../core/model.ts";
import type { Entity } from "../core/model.ts";
import type { SemanticClaim, semanticStatus } from "../core/semantic.ts";
import { dateLabel } from "./ui.tsx";

export type AnalysisStatus = ReturnType<typeof semanticStatus>;
const dollars = (micros: number) => `$${(micros / 1_000_000).toFixed(6).replace(/0+$/, "").replace(/\.$/, ".00")}`;

export function AnalysisSettings({ status }: { status: AnalysisStatus | null }) {
  return <section className="rail-card settings-card"><div className="rail-label"><Sparkles size={17} /><h2>Semantic analysis</h2></div>
    <p>{status?.provider ? <><strong>{status.provider} · {status.model}</strong><br />
      Today: {dollars(status.spentMicros)} reserved or billed against {dollars(status.dailyMicros)} across this installation.</>
      : "No provider configured. Coding agents can still propose source-backed interpretations through MCP."}</p>
    {status?.provider && !status.eligible && <p>Provider analysis is restricted to active public GitHub connections. Agents can enrich local or private workspaces.</p>}
    {status?.recent.length ? <div className="semantic-usage">{status.recent.map((run, index) =>
      <div key={`${run.createdAt}:${index}`}><span>{dateLabel(String(run.createdAt))}</span>
        <span>{String(run.state)} · {dollars(Number(run.costMicros))}</span>
        <small>{run.inputTokens === null ? "Maximum reservation" : `${run.inputTokens} input · ${run.outputTokens} output tokens`}</small></div>)}</div> : null}
    <Link href="/docs#semantic" className="text-button">Configure a provider</Link>
  </section>;
}

export function Interpretations({ items, status, entity, busy, onAnalyze, onReview }: {
  items: SemanticClaim[]; status: AnalysisStatus | null; entity: Entity; busy: boolean;
  onAnalyze: () => void; onReview: (id: string, state: "accepted" | "dismissed") => void;
}) {
  const enabled = Boolean(status?.provider && status.eligible && entity.sources[0]?.commit);
  const shown = items.filter(item => item.state !== "dismissed");
  return <section className="detail-section interpretation">
    <div className="interpretation-heading"><h2><Sparkles size={16} /> Interpretations</h2>
      {enabled && <button className="button" disabled={busy} onClick={onAnalyze}>{busy ? "Working…" : "Analyze observation"}</button>}</div>
    {enabled && <p className="muted">Sends only this indexed observation to {status?.provider}; results require review.</p>}
    {!shown.length && <p className="muted">No interpretations yet. An agent can suggest one by citing this entity’s indexed evidence.</p>}
    {shown.map(item => <article className="semantic-claim" key={item.id}>
      <div className="semantic-meta"><CircleDot size={13} /><strong>{item.category}</strong><span>{item.confidence} confidence</span>
        <span>{item.stale ? "Stale" : item.state === "accepted" ? "Reviewed inference" : "Pending review"}</span></div>
      <p>{item.claim}</p>
      {item.evidence && <blockquote>{item.evidence}</blockquote>}
      <small>{item.origin === "agent" ? "Coding agent" : item.model} · <code>{item.source.path}:{item.source.line}</code> · {sourceRevisionLabel(item.source) ?? "sample"}</small>
      {item.state === "pending" && <div className="action-row">
        <button className="button" disabled={busy} onClick={() => onReview(item.id, "dismissed")}>Dismiss</button>
        <button className="button" disabled={busy || item.stale} onClick={() => onReview(item.id, "accepted")}>Accept inference</button>
      </div>}
    </article>)}
  </section>;
}
