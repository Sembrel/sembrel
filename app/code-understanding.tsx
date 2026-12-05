"use client";

import { useEffect, useState } from "react";
import type { ReactNode } from "react";
import { request } from "./request.ts";

type Evidence = { path: string; line: number };
type Claim = { claim: string; inference: string; evidence: Evidence[] };
type Overview = {
  analysis: { files: { indexed: number; supportedLanguage: number; analysed: number; pending: number }; symbols: number };
  entryPoints: { type: string; total: number; examples: string[] }[];
  subsystems: { key: string; summary: string }[]; subsystemsTotal: number;
  features: { id: string; name: string; entryPoints: string[]; writes: string[]; authorization: string; groupedBecause: string }[];
  persistence: { table: string; firstWrite: Evidence }[];
  patterns: { pattern: string; observation: string; inference: string; exceptions: number }[];
  candidateInvariants: { statement: string; level: string; exceptions: number }[];
  uncertainty: { unresolvedCalls: number; ambiguousCalls: number; pendingFiles: number; limitations: string[] };
  purpose: string; notice: string; incomplete?: string;
};
type Subsystem = {
  claims: Claim[]; dependsOn: { subsystem: string; links: number }[]; dependents: { subsystem: string; links: number }[];
  tests: { test: string; path: string; line: number }[]; uncertainty: { notes: string[] };
};
type Step = { depth: number; kind: string; symbol: string; detail: string; source: Evidence; conditional: boolean; inference?: string; resolution?: string };
type Trace = {
  entryPoint: { name: string; type: string; inference: string } | null; systems: string[]; steps: Step[];
  ordering: string; truncated: boolean; alternatives: string[]; startSelection?: string;
};

const at = (source: Evidence) => `${source.path}:${source.line}`;
const Tag = ({ children }: { children: string }) => <span className="chip">{children}</span>;
const reason = (error: unknown, fallback: string) => error instanceof Error ? error.message : fallback;

function Section<T>({ title, items, limit = 5, children }: { title: string; items: T[]; limit?: number; children: (item: T) => ReactNode }) {
  const [all, setAll] = useState(false);
  if (!items.length) return null;
  return <section className="understanding-section" aria-label={title}>
    <h3>{title}</h3>
    <ul className="understanding-list">{(all ? items : items.slice(0, limit)).map((item, index) => <li key={index}>{children(item)}</li>)}</ul>
    {items.length > limit && <button type="button" className="button" aria-expanded={all} onClick={() => setAll(!all)}>{all ? "Show fewer" : `Show all ${items.length}`}</button>}
  </section>;
}

export function CodeUnderstanding({ workspace }: { workspace: string }) {
  const [overview, setOverview] = useState<Overview>();
  const [error, setError] = useState("");
  const [open, setOpen] = useState<string>();
  const [details, setDetails] = useState<Subsystem>();
  const [question, setQuestion] = useState("");
  const [trace, setTrace] = useState<Trace>();
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let live = true;
    request<Overview>({ action: "code-intelligence", workspace, query: { operation: "overview", depth: "standard" } })
      .then(result => { if (live) setOverview(result); }, failure => { if (live) setError(reason(failure, "Code analysis could not be loaded.")); });
    return () => { live = false; };
  }, [workspace]);

  async function run(from: string) {
    if (!from.trim()) return;
    setQuestion(from); setBusy(true); setError("");
    try { setTrace(await request<Trace>({ action: "code-intelligence", workspace, query: { operation: "path", from } })); }
    catch (failure) { setError(reason(failure, "The path could not be traced.")); }
    finally { setBusy(false); }
  }
  async function toggle(key: string) {
    if (open === key) { setOpen(undefined); return; }
    setOpen(key); setDetails(undefined); setError("");
    try { setDetails(await request<Subsystem>({ action: "code-intelligence", workspace, query: { operation: "subsystem", key } })); }
    catch (failure) { setError(reason(failure, "The subsystem could not be loaded.")); }
  }

  const files = overview?.analysis.files;
  const entries = overview?.entryPoints.reduce((sum, group) => sum + group.total, 0) ?? 0;
  return <section className="project-context code-understanding" aria-labelledby="code-understanding">
    <div className="context-toolbar"><h2 id="code-understanding">Understanding</h2></div>
    <p className="context-description">Inferred from source by static analysis. Not approved intent, not verification.</p>
    {error && <p className="error message" role="alert">{error}</p>}
    {!overview && !error && <p className="context-description">Loading analysis…</p>}
    {overview && files && <>
      <p className="page-meta">{files.analysed} of {files.supportedLanguage} supported files analysed · {overview.analysis.symbols} symbols · {entries} entry points</p>
      {(overview.incomplete || files.pending > 0) && <p className="context-description">{overview.incomplete ?? `${files.pending} files are still pending analysis.`}</p>}
      {!files.supportedLanguage && <p>No TypeScript or JavaScript files were analysed in this project.</p>}
      {overview.purpose && <p>{overview.purpose}</p>}

      <form className="understanding-trace" onSubmit={event => { event.preventDefault(); void run(question); }}>
        <label htmlFor="understanding-from">Trace a behaviour</label>
        <div><input id="understanding-from" className="input" value={question} onChange={event => setQuestion(event.target.value)}
          placeholder="POST /bookings or “how is a booking cancelled”" />
          <button type="submit" className="button" disabled={busy || !question.trim()}>Trace</button></div>
      </form>
      {trace && <div className="understanding-result" aria-live="polite">
        {trace.entryPoint
          ? <p><span className="mono">{trace.entryPoint.name}</span> <Tag>{trace.entryPoint.type}</Tag> <Tag>{trace.entryPoint.inference}</Tag></p>
          : <p>No entry point matched this question.</p>}
        {trace.startSelection && <p className="page-meta">{trace.startSelection}</p>}
        {trace.systems.length > 0 && <p className="page-meta">Systems: {trace.systems.join(", ")}</p>}
        <ol className="understanding-steps">{trace.steps.map((step, index) =>
          <li key={index} style={{ paddingInlineStart: `${Math.min(step.depth, 8) * 14}px` }} data-unresolved={step.kind === "unresolved" || undefined}>
            <span className="understanding-kind">{step.kind}</span> {step.detail}
            {step.conditional && <> <Tag>conditional</Tag></>}
            {step.inference && <> <Tag>{step.inference}</Tag></>}
            {step.resolution && <> <Tag>{step.resolution}</Tag></>}
            <span className="mono understanding-source"> {at(step.source)}</span>
          </li>)}</ol>
        <p className="page-meta">{trace.ordering}</p>
        {trace.truncated && <p className="page-meta">This path was cut at its analysis budget; later steps are not shown.</p>}
        <p className="page-meta">Static analysis of the source, not a runtime trace.</p>
        {trace.alternatives.length > 0 && <div className="understanding-alternatives">
          {trace.alternatives.map(name => <button key={name} type="button" className="button" disabled={busy} onClick={() => void run(name)}>{name}</button>)}</div>}
      </div>}

      <Section title="Features found in the code" items={overview.features}>{feature => <>
        <strong>{feature.name}</strong> <Tag>derived</Tag>
        <p className="mono">{feature.entryPoints.join(", ")}</p>
        {feature.writes.length > 0 && <p>Writes {feature.writes.join(", ")}</p>}
        <p>{feature.authorization}</p>
        <p className="page-meta">{feature.groupedBecause}</p></>}</Section>

      <Section title={`Subsystems (${overview.subsystemsTotal})`} items={overview.subsystems}>{system => <>
        <button type="button" className="understanding-row" aria-expanded={open === system.key} onClick={() => void toggle(system.key)}>
          <span className="mono">{system.key}</span><span>{system.summary}</span></button>
        {open === system.key && !details && !error && <p className="page-meta">Loading…</p>}
        {open === system.key && details && <div className="understanding-detail">
          <ul>{details.claims.map((claim, index) => <li key={index}>{claim.claim} <Tag>{claim.inference}</Tag>
            <span className="mono understanding-source"> {claim.evidence.map(at).join(", ")}</span></li>)}</ul>
          {details.dependsOn.length > 0 && <p className="page-meta">Depends on: {details.dependsOn.map(item => `${item.subsystem} (${item.links})`).join(", ")}</p>}
          {details.dependents.length > 0 && <p className="page-meta">Used by: {details.dependents.map(item => `${item.subsystem} (${item.links})`).join(", ")}</p>}
          {details.tests.length > 0 && <p className="page-meta">Tests: {details.tests.map(test => `${test.test} ${test.path}:${test.line}`).join(", ")}</p>}
          {details.uncertainty.notes.map(note => <p key={note} className="page-meta">{note}</p>)}
        </div>}</>}</Section>

      <Section title="Entry points" items={overview.entryPoints}>{group => <>
        <strong>{group.type}</strong> <span className="page-meta">{group.total}</span>
        <div className="understanding-alternatives">{group.examples.map(name =>
          <button key={name} type="button" className="button mono" disabled={busy} onClick={() => void run(name)}>{name}</button>)}</div></>}</Section>

      <Section title="Data written" items={overview.persistence}>{item => <><span className="mono">{item.table}</span>
        <span className="mono understanding-source"> first written at {at(item.firstWrite)}</span></>}</Section>

      <Section title="Patterns" items={overview.patterns}>{item => <><strong>{item.pattern}</strong> <Tag>{item.inference}</Tag>
        <p>{item.observation}</p>{item.exceptions > 0 && <p className="page-meta">{item.exceptions} exceptions</p>}</>}</Section>

      <Section title="Candidate invariants" items={overview.candidateInvariants}>{item => <>{item.statement} <Tag>{item.level}</Tag>
        {item.exceptions > 0 && <span className="page-meta"> {item.exceptions} exceptions</span>}</>}</Section>

      <section className="understanding-section" aria-label="Known uncertainty"><h3>Known uncertainty</h3>
        <ul className="understanding-list">
          <li>{overview.uncertainty.unresolvedCalls} unresolved and {overview.uncertainty.ambiguousCalls} ambiguous calls</li>
          {overview.uncertainty.limitations.map(item => <li key={item}>{item}</li>)}</ul></section>
      <p className="page-meta">{overview.notice}</p>
    </>}
  </section>;
}
