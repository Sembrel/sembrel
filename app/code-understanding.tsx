"use client";

import { useEffect, useState } from "react";
import type { ReactNode } from "react";
import type { functionOutcomes } from "../core/intelligence-synthesis.ts";
import type { composeEffects } from "../core/effect-composition.ts";
import { request } from "./request.ts";
import { Bone, BoneText, Problem, Skeleton, SkeletonRows } from "./loading-ui.tsx";

type Evidence = { path: string; line: number; blob: string };
type Progress = {
  files: { indexed: number; supportedLanguage: number; analysed: number; pending: number; linked: number; contentUnavailable: number };
  generation: number | null; symbols: number; sampleSymbols?: { name: string; source: Evidence }[]; status: string; phase: string; freshness: string;
};
type Claim = { claim: string; inference: string; evidence: Evidence[] };
type Overview = {
  analysis: Progress; generation: number;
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
  generation: number; claims: Claim[]; dependsOn: { subsystem: string; links: number }[]; dependents: { subsystem: string; links: number }[];
  tests: { test: string; path: string; line: number }[]; uncertainty: { notes: string[] };
};
type Step = { depth: number; kind: string; symbol: string; detail: string; source: Evidence; conditional: boolean; inference?: string; resolution?: string };
type Trace = {
  generation: number; entryPoint: { name: string; type: string; inference: string } | null; systems: string[]; steps: Step[];
  ordering: string; truncated: boolean; alternatives: string[]; startSelection?: string;
  conditionalOutcomes?: ReturnType<typeof functionOutcomes>;
  composedEffects?: ReturnType<typeof composeEffects>;
};

const at = (source: Evidence) => `${source.path}:${source.line}`;
const Tag = ({ children }: { children: string }) => <span className="chip">{children}</span>;
const reason = (error: unknown, fallback: string) => error instanceof Error ? error.message : fallback;
const entryPointLabels: Readonly<Record<string, string>> = {
  "http-route": "HTTP routes",
  "mcp-tool": "MCP tools",
  middleware: "Middleware",
  "ui-component": "UI components",
  "next-route": "Next.js routes",
  "next-page": "Next.js pages",
  "server-action": "Server actions",
  "cli-command": "CLI commands",
};

function SourceExcerpt({ workspace, source }: { workspace: string; source: Evidence }) {
  const [excerpt, setExcerpt] = useState<string>();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  async function load() {
    if (pending || excerpt !== undefined) return;
    setPending(true); setError("");
    try {
      const [range] = await request<{ lines: string[] }[]>({ action: "code-intelligence-source", workspace,
        query: { operation: "ranges", ranges: [{ path: source.path, start: source.line, lines: 8, blob: source.blob }] } });
      setExcerpt(range.lines.join("\n"));
    } catch (failure) { setError(reason(failure, "Source excerpt is unavailable.")); }
    finally { setPending(false); }
  }
  return <details className="understanding-source" onToggle={event => { if (event.currentTarget.open && !error) void load(); }}>
    <summary className="mono">{at(source)}</summary>
    {pending && <Skeleton label="Reading source" className="code-skeleton" immediate><BoneText lines={6} size={9} last="40%" /></Skeleton>}
    {error && <Problem compact title="Source excerpt unavailable" onRetry={() => void load()}>{error}</Problem>}
    {excerpt !== undefined && <pre className="wrapping-code"><code>{excerpt}</code></pre>}
  </details>;
}

function Section<T>({ title, items, limit = 5, children }: { title: string; items: T[]; limit?: number; children: (item: T) => ReactNode }) {
  const [all, setAll] = useState(false);
  if (!items.length) return null;
  return <section className="understanding-section" aria-label={title}>
    <h3>{title}</h3>
    <ul className="understanding-list">{(all ? items : items.slice(0, limit)).map((item, index) => <li key={index}>{children(item)}</li>)}</ul>
    {items.length > limit && <button type="button" className="button" aria-expanded={all} onClick={() => setAll(!all)}>{all ? "Show fewer" : `Show all ${items.length}`}</button>}
  </section>;
}

function FunctionOutcomes({ workspace, summary }: { workspace: string; summary: ReturnType<typeof functionOutcomes> }) {
  const exitLabels = { return: "Returns", throw: "Throws", fallthrough: "Reaches the end of the body", unknown: "Outcome unresolved" };
  return <section className="understanding-section understanding-outcomes" aria-label="Conditional outcomes">
    <h3>Conditional outcomes</h3>
    <p className="mono">{summary.symbol}</p>
    {!summary.unavailable && <p className="page-meta">{summary.assumptions}</p>}
    {summary.unavailable ? <><p>{summary.unavailable}</p><SourceExcerpt workspace={workspace} source={summary.source} /></> :
      <ul className="understanding-list">{summary.outcomes.map(({ conditions, calls, callListingLimited, exit, inference }, index) =>
        <li key={index}>
          <strong>{exitLabels[exit.kind]}</strong> {exit.expression && <code className="mono">{exit.expression}</code>} <Tag>{inference}</Tag>
          {exit.reason && <p>{exit.reason}</p>}
          <SourceExcerpt workspace={workspace} source={exit.source} />
          {conditions.length > 0 && <ul>{conditions.map(({ expression, truthy, source }, condition) =>
            <li key={condition}><code className="mono">{expression}</code> is {truthy ? "truthy" : "falsy"}
              <SourceExcerpt workspace={workspace} source={source} /></li>)}</ul>}
          {calls.length > 0 && <><p className="page-meta">Direct call sites</p><ul>{calls.map(({ expression, effects, source }, call) =>
            <li key={call}><code className="mono">{expression}</code>
              {effects.map(({ type, detail, inference }, effect) =>
                <p key={effect}>{detail} <Tag>{type}</Tag> <Tag>{inference}</Tag></p>)}
              <SourceExcerpt workspace={workspace} source={source} /></li>)}</ul></>}
          {callListingLimited && <p className="page-meta">Call listing reached its analysis budget.</p>}
        </li>)}</ul>}
  </section>;
}

type Effects = ReturnType<typeof composeEffects>;
const effectLabels = { "fs-read": "Filesystem read", "fs-write": "Filesystem write", "state-read": "Module state read",
  "state-write": "Module state write", "resource-acquire": "Resource acquisition", "resource-release": "Resource release" };

function EffectScenario({ workspace, scenario, kind }: { workspace: string; scenario: Effects["scenarios"][number]; kind?: keyof typeof effectLabels }) {
  const inputs = scenario.inputs.filter(input => !scenario.conditions.some(condition =>
    condition.expression === input.parameter && condition.truthy === input.truthy && !condition.via));
  return <li>
    {inputs.length > 0 && <p>{inputs.map(input => `${input.parameter} is ${input.truthy ? "truthy" : "falsy"}`).join(", ")}</p>}
    {scenario.feasibility !== "proven-within-model" && <Tag>{scenario.feasibility === "potential" ? "Potentially feasible" : "Feasibility unknown"}</Tag>}
    {scenario.conditions.map((condition, index) => <div key={index}>
      <code className="mono">{condition.expression}</code> is {condition.truthy ? "truthy" : "falsy"}
      <SourceExcerpt workspace={workspace} source={condition.source} />
      {condition.returnedFrom && <><p className="page-meta">Callee return</p><SourceExcerpt workspace={workspace} source={condition.returnedFrom} /></>}
    </div>)}
    {scenario.effects.filter(effect => !kind || effect.kind === kind).map((effect, index) => <div key={index}>
      {effectLabels[effect.kind]} {effect.target && <code className="mono">{effect.target}</code>}
      <SourceExcerpt workspace={workspace} source={effect.source} />
    </div>)}
    {scenario.unknown.map((gap, index) => <div key={index}>{gap.reason}<SourceExcerpt workspace={workspace} source={gap.source} /></div>)}
    <p className="page-meta">Exit · {scenario.exit.kind}{scenario.exit.returnTruthy === undefined ? "" : scenario.exit.returnTruthy ? " · truthy" : " · falsy"}</p>
    <SourceExcerpt workspace={workspace} source={scenario.exit.source} />
    {scenario.exit.returnedFrom && <SourceExcerpt workspace={workspace} source={scenario.exit.returnedFrom} />}
  </li>;
}

function EffectInquiry({ workspace, summary }: { workspace: string; summary: Effects }) {
  const inquiry = summary.mechanism?.investigation ?? summary.inquiry;
  const groups: [string, number[]][] = inquiry ? [
    ["Supporting scenarios", inquiry.supportingScenarios], ["Opposing scenarios", inquiry.opposingScenarios], ["Unresolved scenarios", inquiry.unresolvedScenarios],
  ] : [];
  return <div className="understanding-effects">
    <Section title="Composed effects" items={summary.effects} limit={4}>{effect => <>
      <strong>{effectLabels[effect.kind]}</strong> {effect.target && <code className="mono">{effect.target}</code>} <Tag>{effect.certainty}</Tag>
      <SourceExcerpt workspace={workspace} source={effect.source} />
      {effect.callChain?.length ? <><p className="page-meta">Call sites</p>{effect.callChain.map((site, index) =>
        <SourceExcerpt key={index} workspace={workspace} source={site} />)}</> : null}
    </>}</Section>
    {!inquiry && summary.scenarios.length > 0 && (summary.effects.length > 0 || summary.dependencies.length > 0) &&
      <details className="understanding-inquiry"><summary>Effect scenarios</summary>
        <ul className="understanding-list">{summary.scenarios.map((scenario, index) =>
          <EffectScenario key={index} workspace={workspace} scenario={scenario} />)}</ul>
      </details>}
    {inquiry && <section className="understanding-section" aria-label="Source inquiry">
      <h3>Source inquiry</h3>
      {summary.mechanism?.recognized && <div><strong>Guarded mutation</strong> <code className="mono">{summary.mechanism.target}</code>
        <SourceExcerpt workspace={workspace} source={summary.mechanism.investigation.observation.source} /></div>}
      <p>{inquiry.question} <Tag>{inquiry.finding}</Tag></p>
      {groups.filter(([, indices]) => indices.length).map(([label, indices]) => <details key={label} className="understanding-inquiry">
        <summary>{label}</summary>
        <ul className="understanding-list">{indices.map(index =>
          <EffectScenario key={index} workspace={workspace} scenario={summary.scenarios[index]} kind={inquiry.effect} />)}</ul>
      </details>)}
    </section>}
    <Section title="Unresolved effects" items={summary.unknown} limit={3}>{item => <>
      {item.reason} <Tag>{item.certainty}</Tag><SourceExcerpt workspace={workspace} source={item.source} />
    </>}</Section>
    {(summary.effects.length > 0 || inquiry) && <p className="page-meta">{summary.assumptions}</p>}
  </div>;
}

export function CodeUnderstanding({ workspace, canAdmin }: { workspace: string; canAdmin: boolean }) {
  const [overview, setOverview] = useState<Overview>();
  const [progress, setProgress] = useState<Progress>();
  const [loadError, setLoadError] = useState("");
  const [poll, setPoll] = useState(0);
  const [controlPending, setControlPending] = useState(false);
  const [error, setError] = useState("");
  const [open, setOpen] = useState<string>();
  const [loadedDetails, setDetails] = useState<{ key: string; value: Subsystem }>();
  const details = loadedDetails?.key === open && loadedDetails?.value.generation === overview?.generation ? loadedDetails?.value : undefined;
  const [question, setQuestion] = useState("");
  const [loadedTrace, setTrace] = useState<Trace>();
  const trace = loadedTrace?.generation === overview?.generation ? loadedTrace : undefined;
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    let generation: number | undefined;
    async function check() {
      try {
        const result = await request<Progress>({ action: "code-intelligence", workspace, query: { operation: "status" } }, controller.signal);
        if (controller.signal.aborted) return;
        setProgress(result); setLoadError("");
        if (result.status === "ready" && generation !== result.generation) {
          const next = await request<Overview>({ action: "code-intelligence", workspace, query: { operation: "overview", depth: "standard" } }, controller.signal);
          if (controller.signal.aborted) return;
          if (!next.incomplete) {
            generation = next.generation;
            setOverview(next); setOpen(undefined); setDetails(undefined); setTrace(undefined);
          }
        }
        timer = setTimeout(check, result.status === "ready" || result.status === "unsupported" ? 6000 : 1800);
      } catch (failure) {
        if (!controller.signal.aborted) setLoadError(reason(failure, "Code analysis could not be loaded."));
      }
    }
    void check();
    return () => { controller.abort(); clearTimeout(timer); };
  }, [workspace, poll]);

  async function control(operation: string) {
    setControlPending(true); setLoadError("");
    try {
      await request({ action: "code-intelligence-control", workspace, operation });
      setPoll(value => value + 1);
    } catch (failure) { setLoadError(reason(failure, "Analysis could not be updated.")); }
    finally { setControlPending(false); }
  }

  async function run(from: string) {
    if (!from.trim()) return;
    setQuestion(from); setBusy(true); setError("");
    try {
      const result = await request<Trace & { incomplete?: string }>({ action: "code-intelligence", workspace,
        query: { operation: "path", from, includeOutcomes: true, includeEffects: true, effectDepth: 3 } });
      if (result.incomplete) throw new Error(result.incomplete);
      setTrace(result);
    }
    catch (failure) { setError(reason(failure, "The path could not be traced.")); }
    finally { setBusy(false); }
  }
  async function toggle(key: string) {
    if (open === key) { setOpen(undefined); return; }
    setOpen(key); setDetails(undefined); setError("");
    try {
      const result = await request<Subsystem & { incomplete?: string }>({ action: "code-intelligence", workspace, query: { operation: "subsystem", key } });
      if (result.incomplete) throw new Error(result.incomplete);
      setDetails({ key, value: result });
    }
    catch (failure) { setError(reason(failure, "The subsystem could not be loaded.")); }
  }

  const files = progress?.files;
  const ready = progress?.status === "ready";
  const current = ready && overview?.generation === progress.generation;
  const unsupported = progress?.status === "unsupported";
  const entries = overview?.entryPoints.reduce((sum, group) => sum + group.total, 0) ?? 0;
  const stage = progress?.phase === "synthesis" ? "Summarizing findings" : progress?.phase === "linking" ? "Linking symbols" : "Analyzing source";
  const status = ready ? "Loading current findings" : progress?.status === "failed" ? "Analysis failed" : progress?.status === "paused" ? "Analysis paused"
    : progress?.status === "cancelled" ? "Analysis cancelled" : progress?.status === "queued" ? "Waiting for background analysis" : stage;
  return <section className="project-context code-understanding" aria-labelledby="code-understanding">
    <div className="context-toolbar"><h2 id="code-understanding">Understanding</h2></div>
    <p className="context-description">Static analysis of indexed source. Findings are separate from approved knowledge.</p>
    {error && <p className="error message" role="alert">{error}</p>}
    {loadError && <Problem title={progress ? "Analysis status stopped updating" : "Code analysis could not be loaded"}
      onRetry={() => setPoll(value => value + 1)}>{loadError}{overview ? " Published findings below are still from the last successful read." : ""}</Problem>}
    {!progress && !loadError && <Skeleton label="Loading analysis status"><div className="skeleton-stack">
      <Bone w={280} h={10} /><SkeletonRows rows={4} meta={false} /></div></Skeleton>}
    {ready && !overview && !loadError && <Skeleton label="Loading published findings"><SkeletonRows rows={5} /></Skeleton>}
    {unsupported && <p>No published source is available for analysis in this project.</p>}
    {files && progress && !unsupported && <>
      <p className="page-meta">{files.analysed.toLocaleString()} of {files.supportedLanguage.toLocaleString()} supported files analyzed
        {" · "}{progress.symbols.toLocaleString()} symbols</p>
      {files.indexed > files.supportedLanguage && <p className="page-meta">{(files.indexed - files.supportedLanguage).toLocaleString()} outside the supported source types.</p>}
      {files.contentUnavailable > 0 && <p className="page-meta">{files.contentUnavailable.toLocaleString()} indexed files could not be analyzed.</p>}
      {!files.supportedLanguage && <p>No supported TypeScript or JavaScript source files in this index.</p>}
      {!current && <>
        <p className="context-description" role="status">{status}{overview ? ". Showing findings from the previous source revision." : "."}</p>
        {!ready && files.supportedLanguage > 0 && progress.phase !== "synthesis" && <progress className="intelligence-progress" aria-label={stage}
          max={files.supportedLanguage} value={progress.phase === "linking" ? files.linked : files.supportedLanguage - files.pending} />}
        {canAdmin && <div className="understanding-alternatives">
          {["queued", "running"].includes(progress.status) && <button className="button" type="button" disabled={controlPending} onClick={() => void control("pause")}>Pause</button>}
          {progress.status === "paused" && <button className="button" type="button" disabled={controlPending} onClick={() => void control("resume")}>Resume</button>}
          {["queued", "running", "paused"].includes(progress.status) && <button className="button" type="button" disabled={controlPending} onClick={() => void control("cancel")}>Cancel analysis</button>}
          {["failed", "cancelled"].includes(progress.status) && <button className="button" type="button" disabled={controlPending} onClick={() => void control("retry")}>Retry analysis</button>}
        </div>}
        {!overview && <Section title="Declarations analyzed so far" items={progress.sampleSymbols ?? []}>{item => <>
          <strong className="mono">{item.name}</strong><SourceExcerpt workspace={workspace} source={item.source} />
        </>}</Section>}
      </>}
    </>}
    {overview && <>

      <form className="understanding-trace" onSubmit={event => { event.preventDefault(); void run(question); }}>
        <label htmlFor="understanding-from">Trace a behaviour</label>
        <div><input id="understanding-from" className="input" value={question} onChange={event => setQuestion(event.target.value)}
          placeholder="POST /bookings or “how is a booking cancelled”" />
          <button type="submit" className="button" disabled={!current || busy || !question.trim()}>Trace</button></div>
      </form>
      {trace && <div className="understanding-result" aria-live="polite">
        {trace.entryPoint && <p><span className="mono">{trace.entryPoint.name}</span> <Tag>{trace.entryPoint.type}</Tag> <Tag>{trace.entryPoint.inference}</Tag></p>}
        {trace.startSelection && <p className="page-meta">{trace.startSelection}</p>}
        {trace.systems.length > 0 && <p className="page-meta">Systems: {trace.systems.join(", ")}</p>}
        {trace.conditionalOutcomes && <FunctionOutcomes workspace={workspace} summary={trace.conditionalOutcomes} />}
        {trace.composedEffects && <EffectInquiry workspace={workspace} summary={trace.composedEffects} />}
        <ol className="understanding-steps">{trace.steps.map((step, index) =>
          <li key={index} style={{ paddingInlineStart: `${Math.min(step.depth, 8) * 14}px` }} data-unresolved={step.kind === "unresolved" || undefined}>
            <span className="understanding-kind">{step.kind}</span> {step.detail}
            {step.conditional && <> <Tag>conditional</Tag></>}
            {step.inference && <> <Tag>{step.inference}</Tag></>}
            {step.resolution && <> <Tag>{step.resolution}</Tag></>}
            <SourceExcerpt workspace={workspace} source={step.source} />
          </li>)}</ol>
        <p className="page-meta">{trace.ordering}</p>
        {trace.truncated && <p className="page-meta">This path was cut at its analysis budget; later steps are not shown.</p>}
        <p className="page-meta">Static analysis of the source, not a runtime trace.</p>
        {trace.alternatives.length > 0 && <div className="understanding-alternatives">
          {trace.alternatives.map(name => <button key={name} type="button" className="button" disabled={!current || busy} onClick={() => void run(name)}>{name}</button>)}</div>}
      </div>}

      <Section title="Features found in the code" items={overview.features}>{feature => <>
        <strong>{feature.name}</strong> <Tag>derived</Tag>
        <p className="mono">{feature.entryPoints.join(", ")}</p>
        {feature.writes.length > 0 && <p>Writes {feature.writes.join(", ")}</p>}
        <p>{feature.authorization}</p>
        <p className="page-meta">{feature.groupedBecause}</p></>}</Section>

      <Section title={`Source groups (${overview.subsystemsTotal})`} items={overview.subsystems}>{system => <>
        <button type="button" className="understanding-row" aria-expanded={open === system.key} disabled={!current} onClick={() => void toggle(system.key)}>
          <span className="mono">{system.key}</span><span>{system.summary}</span></button>
        {open === system.key && !details && !error && <Skeleton label="Loading source group" className="section-skeleton"><BoneText lines={3} /></Skeleton>}
        {open === system.key && details && <div className="understanding-detail">
          <ul>{details.claims.map((claim, index) => <li key={index}>{claim.claim} <Tag>{claim.inference}</Tag>
            {claim.evidence.map((source, item) => <SourceExcerpt key={item} workspace={workspace} source={source} />)}</li>)}</ul>
          {details.dependsOn.length > 0 && <p className="page-meta">Depends on: {details.dependsOn.map(item => `${item.subsystem} (${item.links})`).join(", ")}</p>}
          {details.dependents.length > 0 && <p className="page-meta">Used by: {details.dependents.map(item => `${item.subsystem} (${item.links})`).join(", ")}</p>}
          {details.tests.length > 0 && <p className="page-meta">Tests: {details.tests.map(test => `${test.test} ${test.path}:${test.line}`).join(", ")}</p>}
          {details.uncertainty.notes.map(note => <p key={note} className="page-meta">{note}</p>)}
        </div>}</>}</Section>

      {overview.entryPoints.length > 0 && <section className="understanding-section understanding-entry-points" aria-labelledby="understanding-entry-points">
        <h3 id="understanding-entry-points" className="understanding-entry-heading">Entry points <span className="page-meta">{entries.toLocaleString()}</span></h3>
        <ul className="understanding-list">{overview.entryPoints.map(group => <li key={group.type}>
          <h4 className="understanding-entry-heading">{Object.hasOwn(entryPointLabels, group.type) ? entryPointLabels[group.type] : group.type.replaceAll("-", " ")} <span className="page-meta">{group.total.toLocaleString()}</span></h4>
          {group.examples.length > 0 ? <div className="understanding-alternatives">
            {group.examples.map(name => <button key={name} type="button" className="button mono" disabled={!current || busy} onClick={() => void run(name)}>{name}</button>)}
            {group.examples.length < group.total && <span className="page-meta">Showing {group.examples.length.toLocaleString()} of {group.total.toLocaleString()}</span>}
          </div> : <p className="page-meta">No examples in this overview.</p>}
        </li>)}</ul>
      </section>}

      <Section title="Data written" items={overview.persistence}>{item => <><span className="mono">{item.table}</span>
        <SourceExcerpt workspace={workspace} source={item.firstWrite} /></>}</Section>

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
