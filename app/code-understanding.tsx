"use client";

import { useEffect, useRef, useState } from "react";
import type { ReactNode } from "react";
import type { behaviorPath, functionOutcomes, investigate } from "../core/intelligence-synthesis.ts";
import type { DisclosedSummary } from "../core/derived-disclosure.ts";
import type { composeEffects } from "../core/effect-composition.ts";
import { request } from "./request.ts";
import { hrefFor } from "./ui.tsx";
import { withPending } from "./pending.ts";
import { Bone, BoneText, Problem, Skeleton, SkeletonRows } from "./loading-ui.tsx";
import { distinctSources, LatestRequest, matchesInvestigation, samePublishedRevision, sourceExcerptKey, type PublishedRevision } from "./understanding-requests.ts";

type Evidence = { path: string; line: number; blob: string };
type Progress = {
  files: { indexed: number; supportedLanguage: number; analysed: number; pending: number; linked: number; contentUnavailable: number };
  callRelationships?: Record<string, number> | null;
  generation: number | null; sourceRevision?: string; symbols: number; sampleSymbols?: { name: string; source: Evidence }[]; status: string; phase: string; freshness: string;
};
type Claim = { claim: string; inference: string; evidence: Evidence[] };
type Overview = {
  analysis: Progress; generation: number; sourceRevision?: string;
  entryPoints: { type: string; total: number; examples: string[]; testEntries?: number }[];
  subsystems: { key: string; fileCount: number; filesConsidered: number; symbols: number }[]; subsystemsTotal: number;
  features: { id: string; name: string; role?: string; entryPoints: string[]; writes: string[]; authorization: string; groupedBecause: string }[];
  persistence: { table: string; firstWrite: Evidence }[];
  patterns: { pattern: string; observation: string; inference: string; exceptions: number; notes?: string[]; source?: Evidence }[];
  candidateInvariants: { statement: string; level: string; exceptions: number; source?: Evidence }[];
  uncertainty: { unresolvedCalls: number; ambiguousCalls: number; pendingFiles: number; limitations: string[] };
  featureScope?: string; featureEntriesConsidered?: number; patternScope?: string; invariantScope?: string;
  purpose: string; notice: string; incomplete?: string;
};
type Subsystem = {
  generation: number; sourceRevision?: string; claims: Claim[]; dependsOn: { subsystem: string; links: number }[]; dependents: { subsystem: string; links: number }[];
  testsLimited: boolean; tests: (Evidence & { test: string })[]; uncertainty: { notes: string[] };
  knowledgeStatus?: "reused" | "computed";
};
type Trace = ReturnType<typeof behaviorPath> & { sourceRevision?: string; generation: number };
type Step = Trace["steps"][number];
type Investigation = ReturnType<typeof investigate> & { sourceRevision?: string; generation: number; incomplete?: string;
  investigation: { workspace: string; query: string; sourceRevision: string; generation: number } };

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
  "ipc-handler": "IPC handlers",
  command: "Commands",
  "extension-lifecycle": "Extension lifecycle",
  "mcp-server": "MCP servers",
  "event-listener": "Event listeners",
  "scheduled-job": "Scheduled jobs",
  "message-handler": "Message handlers",
  "service-registration": "Service registrations",
  "external-integration": "External imports",
  "entry-points": "Application entry points",
};

function SourceExcerpt({ workspace, source }: { workspace: string; source: Evidence }) {
  return <IndexedSourceExcerpt key={sourceExcerptKey(workspace, source)} workspace={workspace} source={source} />;
}

function IndexedSourceExcerpt({ workspace, source }: { workspace: string; source: Evidence }) {
  const [excerpt, setExcerpt] = useState<string>();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const [requests] = useState(() => new LatestRequest());
  useEffect(() => () => requests.cancel(), [requests]);
  async function load() {
    if (pending || excerpt !== undefined) return;
    const controller = requests.begin();
    setPending(true); setError("");
    try {
      const [range] = await request<{ lines: string[] }[]>({ action: "code-intelligence-source", workspace,
        query: { operation: "ranges", ranges: [{ path: source.path, start: source.line, lines: 8, blob: source.blob }] } }, controller.signal);
      if (!requests.owns(controller)) return;
      setExcerpt(range.lines.join("\n"));
    } catch (failure) { if (requests.owns(controller)) setError(reason(failure, "Source excerpt is unavailable.")); }
    finally { if (requests.finish(controller)) setPending(false); }
  }
  return <details className="understanding-source" onToggle={event => { if (event.currentTarget.open && !error) void load(); }}>
    <summary className="mono">{at(source)}</summary>
    {pending && <Skeleton label="Reading source" className="code-skeleton" immediate><BoneText lines={6} size={9} last="40%" /></Skeleton>}
    {error && <Problem compact title="Source excerpt unavailable" onRetry={() => void load()}>{error}</Problem>}
    {excerpt !== undefined && <pre className="wrapping-code"><code>{excerpt}</code></pre>}
  </details>;
}

function Section<T>({ title, items, limit = 5, note, children }: { title: string; items: T[]; limit?: number; note?: string; children: (item: T) => ReactNode }) {
  const [all, setAll] = useState(false);
  if (!items.length) return null;
  return <section className="understanding-section" aria-label={title}>
    <h3>{title}</h3>
    {note && <p className="page-meta">{note}</p>}
    <ul className="understanding-list">{(all ? items : items.slice(0, limit)).map((item, index) => <li key={index}>{children(item)}</li>)}</ul>
    {items.length > limit && <button type="button" className="button" aria-expanded={all} onClick={() => setAll(!all)}>{all ? "Show fewer" : `Show all ${items.length}`}</button>}
  </section>;
}

function FunctionOutcomes({ workspace, summary }: { workspace: string; summary: ReturnType<typeof functionOutcomes> }) {
  const exitLabels = { return: "Returns", throw: "Throws", fallthrough: "Reaches the end of the body", unknown: "Outcome unresolved" };
  return <section className="understanding-section understanding-outcomes" aria-label="Conditional outcomes">
    <h3>Conditional outcomes</h3>
    <p className="mono">{summary.symbol}</p>
    {summary.delegatedFrom && <><p className="page-meta">The entry point forwards here. These outcomes describe the called function.</p>
      <SourceExcerpt workspace={workspace} source={summary.delegatedFrom} /></>}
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

type Summary = DisclosedSummary & {
  incomplete?: string; sourceRevision?: string; assumptions: string; persistence: { status: string };
  semanticEvidence?: { assumptions: string[]; gaps: { reason: string; source: Evidence }[];
    applications: { source: Evidence & { contract?: { clause: string } }; outcome: string }[];
    concepts: { rule: string; exhausted: boolean; findings: { verdict: string; supportingScope: Evidence[]; opposingScope: Evidence[];
      unresolvedScope: Evidence[]; inquiries: { status: string; relations: string[]; evidence: Evidence[] }[] }[] }[] };
};

function BehaviorSummary({ workspace, from, enabled, revision }: { workspace: string; from: string; enabled: boolean; revision?: string }) {
  const [summary, setSummary] = useState<Summary>();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const [requests] = useState(() => new LatestRequest());
  useEffect(() => () => requests.cancel(), [requests]);
  async function load(experimental: boolean) {
    const controller = requests.begin();
    setSummary(undefined); setError(""); setPending(true);
    try {
      const result = await request<Summary>({ action: "code-intelligence", workspace,
        query: { operation: "summary", from, ...(experimental ? { knowledge: "ecma262-2025" } : {}) } }, controller.signal);
      if (!requests.owns(controller)) return;
      if (result.incomplete) throw new Error(result.incomplete);
      if (revision && result.sourceRevision !== revision) throw new Error("Published source changed. Trace again to read the current summary.");
      setSummary(result);
    } catch (failure) { if (requests.owns(controller)) setError(reason(failure, "The behavioral summary could not be loaded.")); }
    finally { if (requests.finish(controller)) setPending(false); }
  }
  const knowledge = summary?.semanticEvidence;
  return <details className="understanding-inquiry">
    <summary>Behavioral summary</summary>
    <p className="page-meta">Inspect argument relationships, attempted effects and unresolved exits.</p>
    <div className="understanding-alternatives">
      <button className="button" type="button" disabled={!enabled || pending} onClick={() => void load(false)}>Load summary</button>
      <button className="button" type="button" disabled={!enabled || pending} onClick={() => void load(true)}>Try ECMAScript knowledge (experimental)</button>
    </div>
    {pending && <Skeleton label="Reading behavioral summary"><BoneText lines={2} /></Skeleton>}
    {error && <Problem compact title="Summary unavailable">{error}</Problem>}
    {summary && <>
      <p className="page-meta">{summary.persistence.status === "reused" ? "Reused a stored summary." :
        summary.persistence.status === "recomputed" ? "Recomputed after a dependency or profile changed." : "Computed for this inquiry."} {summary.assumptions}</p>
      <Section title="Behavior paths" items={summary.paths} limit={3}>{path => <>
        {path.conditions.length > 0 && <p>{path.conditions.map(condition => `Argument ${condition.argument + 1} is ${condition.truthy ? "truthy" : "falsy"}`).join(" and ")}</p>}
        {path.effects.map((effect, index) => <div key={index}>
          {effect.kind === "write-attempt" ? <>Attempts to write <code className="mono">{effect.key}</code></> : "Attempts to call a supplied function"}
          {effect.calls.map((site, call) => <SourceExcerpt key={call} workspace={workspace} source={site} />)}
          <SourceExcerpt workspace={workspace} source={effect.source} />
        </div>)}
        <p>{path.exit.kind === "unresolved" ? path.exit.reason : path.exit.kind === "throw" ? "Throws" :
          "argument" in path.exit.value ? `Returns argument ${path.exit.value.argument + 1}` : "Returns a value"}</p>
        <SourceExcerpt workspace={workspace} source={path.exit.source} />
      </>}</Section>
    </>}
    {knowledge && <div className="understanding-detail">
      <p><strong>Experimental ECMAScript evidence</strong></p>
      {knowledge.assumptions.map(assumption => <p key={assumption} className="page-meta">{assumption}</p>)}
      <Section title="Applied contracts" items={knowledge.applications}>{application => <>
        {application.source.contract?.clause ?? "ECMAScript operation"} &middot; {application.outcome}
        <SourceExcerpt workspace={workspace} source={application.source} />
      </>}</Section>
      <Section title="Analysis gaps" items={knowledge.gaps}>{gap => <>{gap.reason}<SourceExcerpt workspace={workspace} source={gap.source} /></>}</Section>
      <Section title="Typed findings" items={knowledge.concepts.flatMap(concept => concept.findings.map(finding => ({ concept, finding })))}>{({ concept, finding }) => <>
        {concept.rule.replaceAll("-", " ")} <Tag>{finding.verdict === "unknown" ? "Unresolved" : finding.verdict}</Tag>
        {concept.exhausted && <p className="page-meta">The reasoning budget was reached.</p>}
        {([["Supporting evidence", finding.supportingScope], ["Opposing evidence", finding.opposingScope], ["Unresolved evidence", finding.unresolvedScope]] as const)
          .filter(([, evidence]) => evidence.length).map(([label, evidence]) => <details key={label} className="understanding-inquiry">
            <summary>{label}</summary>
            {distinctSources(evidence).map((source, index) => <SourceExcerpt key={index} workspace={workspace} source={source} />)}
          </details>)}
        <Section title="Proof obligations" items={finding.inquiries}>{item => <>
          {item.status.replaceAll("-", " ")} &middot; {item.relations.join(", ")}
          {distinctSources(item.evidence).map((source, index) => <SourceExcerpt key={index} workspace={workspace} source={source} />)}
        </>}</Section>
      </>}</Section>
      {!knowledge.applications.length && <p className="page-meta">No contract application was observed in this bounded inquiry.</p>}
    </div>}
  </details>;
}

function BoundaryRows({ workspace, items, choose, busy }: {
  workspace: string; items: { name: string; type: string; handler: string | null; inference: string; evidence: Evidence; basis: string; testFile?: boolean }[];
  choose: (from: string) => void; busy: boolean;
}) {
  return <ul className="understanding-list">{items.map((item, index) => <li key={`${at(item.evidence)}:${item.name}:${index}`}>
    {item.handler ? <button className="text-button mono" type="button" disabled={busy} onClick={() => choose(item.name)}>{item.name}</button> :
      <strong className="mono">{item.name}</strong>} <Tag>{item.inference}</Tag>
    {item.testFile && <span className="page-meta"> Test source</span>}
    <p className="page-meta">{item.basis}{!item.handler && " Handler unresolved."}</p>
    <SourceExcerpt workspace={workspace} source={item.evidence} />
  </li>)}</ul>;
}

function SourceGroupDetails({ workspace, details }: { workspace: string; details: Subsystem }) {
  return <div className="understanding-detail">
    <p className="page-meta">Observations in source</p>
    {details.knowledgeStatus === "reused" && <p className="page-meta">Reused observations with matching source and relationship dependencies.</p>}
    <ul>{details.claims.map((claim, index) => <li key={index}>{claim.claim} <Tag>{claim.inference}</Tag>
      {distinctSources(claim.evidence).map((source, item) => <SourceExcerpt key={item} workspace={workspace} source={source} />)}</li>)}</ul>
    {details.dependsOn.length > 0 && <p className="page-meta">Depends on {details.dependsOn.map(item => `${item.subsystem} (${item.links})`).join(", ")}</p>}
    {details.dependents.length > 0 && <p className="page-meta">Used by {details.dependents.map(item => `${item.subsystem} (${item.links})`).join(", ")}</p>}
    {details.tests.length > 0 && <details className="understanding-inquiry"><summary>Associated tests ({details.testsLimited ? `first ${details.tests.length} shown` : details.tests.length})</summary>
      <p className="page-meta">Associated by static references. Test execution was not verified.</p>
      <ul>{details.tests.map(test => <li key={`${at(test)}:${test.test}`}>{test.test}<SourceExcerpt workspace={workspace} source={test} /></li>)}</ul>
    </details>}
    {details.uncertainty.notes.map(note => <p key={note} className="page-meta">{note}</p>)}
  </div>;
}

function InvestigationResult({ workspace, result, busy, choose, more, open, details, detailError, toggle }: {
  workspace: string; result: Exclude<Investigation, { kind: "trace" }>; busy: boolean;
  choose: (from: string) => void; more: (offset: number) => void; open?: string; details?: Subsystem;
  detailError?: { key: string; message: string }; toggle: (key: string) => void;
}) {
  if (result.kind === "architecture") {
    const { answer } = result;
    const title = answer.intent === "startup" ? "Application startup" : answer.intent === "lifecycle" ? "Lifecycle investigation" :
      answer.intent === "workflow" ? "Functional workflow" : "Architecture explanation";
    const coverage = answer.entryCoverage;
    const relationLabels: Record<string, string> = {
      entry: "entry",
      "direct-call": "direct call",
      "interface-dispatch": "via interface",
      "async-or-event": "async / event",
      boundary: "boundary",
    };
    return <section className="understanding-result" aria-live="polite">
      <h3>{title}</h3>
      <p className="page-meta">{answer.status === "insufficient" ? "Insufficient connected evidence" :
        answer.status === "partial" ? "Partial explanation from the published revision" : "Explanation from the published revision"}
        {answer.knowledgeStatus === "reused" && " · Reused evidence"}</p>
      {answer.directAnswer && <p className="understanding-answer">{answer.directAnswer}</p>}
      <Section title="Evidence supporting this answer" items={answer.answerClaims ?? []} limit={3}>{claim => <>
        {claim.statement} <Tag>{claim.basis}</Tag>
        {distinctSources(claim.evidence).map((source, index) => <SourceExcerpt key={index} workspace={workspace} source={source} />)}
      </>}</Section>

      {answer.workflow.length > 0 && <Section title={`Connected workflow (${answer.workflow.length} stage${answer.workflow.length === 1 ? "" : "s"})`} items={answer.workflow} limit={8}>{stage => <>
        <div className="understanding-edge">
          <strong>{stage.parent ? "Possible callee" : "Selected operation"}</strong>
          <button className="text-button mono" type="button" disabled={busy} onClick={() => choose(stage.symbolId)}>{stage.actor}.{stage.operation}</button>
          <Tag>{relationLabels[stage.relationKind] ?? stage.relationKind}</Tag>
          <Tag>{stage.basis}</Tag>
          {stage.conditional && <Tag>conditional</Tag>}
        </div>
        {stage.parent && <p className="page-meta">Caller: <code className="mono">{stage.parent}</code></p>}
        {stage.transition && <p className="page-meta">{stage.transition}</p>}
        <p>{stage.summary}</p>
        {stage.unresolved?.length ? <p className="page-meta">Open boundary: {stage.unresolved.join(" · ")}</p> : null}
        {distinctSources(stage.evidence).map((site, index) => <SourceExcerpt key={index} workspace={workspace} source={site} />)}
      </>}</Section>}

      {answer.components.length > 0 && <Section title={answer.intent === "workflow" ? "Participating components" : "Major components and responsibilities"} items={answer.components} limit={answer.intent === "workflow" ? 4 : 6}>{comp => <>
        <div className="understanding-edge">
          <strong className="mono">{comp.name}</strong>
          <Tag>{comp.role}</Tag>
          <Tag>{comp.basis}</Tag>
        </div>
        {comp.responsibilityEvidence?.length ? <ul className="understanding-list">{comp.responsibilityEvidence.map((claim, index) => <li key={`${claim.method}:${index}`}>
          {claim.statement} <Tag>{claim.basis}</Tag>
          {distinctSources(claim.evidence).map((site, sourceIndex) => <SourceExcerpt key={sourceIndex} workspace={workspace} source={site} />)}
        </li>)}</ul> : <p>{comp.responsibilities.join(" ")}</p>}
        {comp.dependencies.length > 0 && <p className="page-meta">Coordinates with {comp.dependencies.join(", ")}</p>}
        <SourceExcerpt workspace={workspace} source={comp.evidence} />
      </>}</Section>}

      {answer.sections.slice(0, 2).map(group => <Section key={group.title} title={group.title} items={group.claims} limit={4}>{item => <>
        {item.statement} <Tag>{item.basis}</Tag>
        {distinctSources(item.evidence).map((site, index) => <SourceExcerpt key={index} workspace={workspace} source={site} />)}
      </>}</Section>)}
      {answer.gaps.length > 0 && <Section title="Missing connections and open questions" items={answer.gaps} limit={4}>{gap => gap}</Section>}
      {answer.entries.length > 0 && <details className="understanding-inquiry">
        <summary>Entry points ({coverage.selected} of {coverage.eligible} eligible)</summary>
        <p className="page-meta">{coverage.omitted} eligible entries omitted. {coverage.basis}</p>
        <ul className="understanding-list">{answer.entries.map((item, index) => <li key={index}>
          {item.handler ? <button className="text-button mono" type="button" disabled={busy} onClick={() => choose(item.name)}>{item.name}</button> :
            <code className="mono">{item.name}</code>} <Tag>{item.basis}</Tag>
          <SourceExcerpt workspace={workspace} source={item.source} />
        </li>)}</ul>
      </details>}
      {answer.boundaries.length > 0 && <details className="understanding-inquiry">
        <summary>Configuration and source leads</summary>
        <ul className="understanding-list">{answer.boundaries.map((item, index) => <li key={index}>
          <strong>{item.label}</strong>{item.declaredTarget && <p className="mono">{item.declaredTarget}</p>}
          {item.candidateTarget && <p>Possible source <code className="mono">{item.candidateTarget}</code></p>}
          {item.transport && <p className="page-meta">Configured transport {item.transport}</p>}
          <SourceExcerpt workspace={workspace} source={item.source} />
          {item.configMapping && <SourceExcerpt workspace={workspace} source={item.configMapping} />}
        </li>)}</ul>
      </details>}
      {answer.sections.length > 2 && <details className="understanding-inquiry">
        <summary>Supporting observations</summary>
        {answer.sections.slice(2).map(group => <Section key={group.title} title={group.title} items={group.claims}>{item => <>
          {item.statement} <Tag>{item.basis}</Tag>
          {distinctSources(item.evidence).map((site, index) => <SourceExcerpt key={index} workspace={workspace} source={site} />)}
        </>}</Section>)}
      </details>}
      {answer.edges.length > 0 && <details className="understanding-inquiry">
        <summary>Interaction graph ({answer.edges.length} observed links)</summary>
        <ul className="understanding-list">{answer.edges.map((edge, index) => <li key={index}>
          <div className="understanding-edge">
            <code className="mono">{edge.from.split("#").at(-1)}</code>
            <span>{edge.kind} →</span>
            <button className="text-button mono" type="button" disabled={busy} onClick={() => choose(edge.to)}>{edge.to.split("#").at(-1)}</button>
            {edge.detail && <span className="page-meta">{edge.detail}</span>}
          </div>
          <SourceExcerpt workspace={workspace} source={edge.source} />
        </li>)}</ul>
      </details>}
      <details className="understanding-inquiry"><summary>Investigation scope</summary>
        <p className="page-meta">{answer.work.stages} expansion rounds · {answer.work.visited} declarations visited · {answer.work.edgesExamined} links examined
          {answer.work.interfaceBridges ? ` · ${answer.work.interfaceBridges} interface bridges` : ""}.
          {answer.work.stop === "budget" && " The search reached its evidence budget."}</p>
        <p className="page-meta">{coverage.scanned} of {coverage.totalRecorded} recorded registrations scanned. {answer.work.manifestsRead} declarative files read.</p>
        {answer.roots.map(root => <p key={root.path} className="mono">{root.path}</p>)}
      </details>
    </section>;
  }
  if (result.kind === "inventory") {
    const leads = "leads" in result ? result.leads : [];
    return <section className="understanding-result" aria-live="polite">
    <h3>{entryPointLabels[result.category] ?? "Registration inventory"}</h3>
    <p className="page-meta">{result.message}</p>
    {result.items.length ? <BoundaryRows workspace={workspace} items={result.items} choose={choose} busy={busy} /> :
      <p>No matching registrations found in the indexed conventions.</p>}
    <Section title="Configured external definitions" items={result.configured}
      note="Declarative definitions are separate from hosted registrations and active connections.">{item => <>
      <strong>{item.label}</strong>{item.transport && <span className="page-meta"> · {item.transport}</span>}
      <SourceExcerpt workspace={workspace} source={item.source} />
    </>}</Section>
    <Section title="Implementation leads" items={leads}
      note="These declarations match the topic. Their registration remains unresolved.">{item => <>
      <strong className="mono">{item.name}</strong><SourceExcerpt workspace={workspace} source={item.evidence} />
    </>}</Section>
    {result.nextOffset !== null && <button className="button" type="button" disabled={busy} onClick={() => more(result.nextOffset!)}>Next results</button>}
  </section>;
  }
  if (result.kind === "choices") return <section className="understanding-result" aria-live="polite">
    <h3>Choose a starting point</h3><p>{result.message}</p>
    <ul className="understanding-list">{result.choices.map((item, index) => <li key={index}>
      <button className="text-button mono" type="button" disabled={busy} onClick={() => choose(item.id)}>{item.id}</button>
      <SourceExcerpt workspace={workspace} source={item.source} /></li>)}</ul>
  </section>;
  const titles: Record<string, string> = { architecture: "Architecture around the matches", dependencies: "Dependency investigation",
    behavior: "Behavioral evidence", inventory: "Inventory leads", "find-implementation": "Implementation matches" };
  return <section className="understanding-result" aria-live="polite">
    <h3>{titles[result.intent] ?? "Investigation"}</h3>
    <p>{result.message}</p>
    <Section title="Relevant source groups" items={result.groups} limit={3}>{group => <>
      <button className="understanding-row" type="button" aria-expanded={open === group.key} disabled={busy} onClick={() => toggle(group.key)}>
        <strong className="mono">{group.key}</strong>
        <span className="page-meta">{group.matchingDeclarations} matched declarations &middot; {group.linkedTargets} linked targets in this sample</span>
      </button>
      <SourceExcerpt workspace={workspace} source={group.source} />
      {group.responsibilities.length > 0 && <ul className="understanding-list">{group.responsibilities.map(item => <li key={item.detail}>
        {item.detail} <Tag>{item.inference}</Tag><SourceExcerpt workspace={workspace} source={item.source} />
      </li>)}</ul>}
      {open === group.key && details && <SourceGroupDetails workspace={workspace} details={details} />}
      {open === group.key && detailError?.key === group.key && <Problem compact title="Source group unavailable">{detailError.message}</Problem>}
    </>}</Section>
    {result.entryPoints.length > 0 && <details className="understanding-inquiry" open={result.intent === "architecture" ? true : undefined}>
      <summary>Related entry points ({result.entryPoints.length})</summary>
      <BoundaryRows workspace={workspace} items={result.entryPoints} choose={choose} busy={busy} />
    </details>}
    <Section title="Source observations" items={result.facts} limit={3}>{fact => <>
      {fact.detail} <Tag>{fact.inference}</Tag>{fact.conditional && <span className="page-meta"> Conditional</span>}
      <SourceExcerpt workspace={workspace} source={fact.source} />
    </>}</Section>
    <Section title="Observed relationships" items={result.links} limit={3}>{link => <>
      <code className="mono">{link.from}</code> points to <code className="mono">{link.to}</code> <Tag>{link.resolution}</Tag>
      <SourceExcerpt workspace={workspace} source={link.source} />
    </>}</Section>
    <Section title="Starting declarations" items={result.symbols} limit={4}>{item => <>
      {["function", "method", "handler", "constructor"].includes(item.kind) ?
        <button className="text-button mono" type="button" disabled={busy} onClick={() => choose(item.id)}>{item.name}</button> :
        <strong className="mono">{item.name}</strong>}
      <p className="page-meta">Matched {item.matched.join(", ")}</p>
      <SourceExcerpt workspace={workspace} source={item.evidence} />
    </>}</Section>
    <Section title="Associated tests" items={result.tests} limit={3} note="Static associations. Test execution remains unverified.">{test => <>
      {test.name}<SourceExcerpt workspace={workspace} source={test.source} />
    </>}</Section>
    <Section title="Reviewed knowledge" items={result.reviewed} note="Published review records related by name.">{item => <>
      <a href={hrefFor(workspace, item.kind, item.id)}>{item.name}</a> <a className="page-meta" href={hrefFor(workspace, "graph", item.id)}>Open in Graph</a>
    </>}</Section>
    <p className="page-meta">{result.scope}</p>
  </section>;
}

function TraceStepRow({ workspace, step, traceSymbol, busy }: { workspace: string; step: Step; traceSymbol: (id: string) => void; busy: boolean }) {
  return <>
    <span className="understanding-kind">{step.kind.replaceAll("-", " ")}</span>{" "}{step.detail}
    {step.conditional && <span className="page-meta"> Conditional</span>}
    {step.inference && <> <Tag>{step.inference}</Tag></>}
    {step.expansion === "already-expanded" && <span className="page-meta"> Callee expanded earlier</span>}
    <SourceExcerpt workspace={workspace} source={step.source} />
    {step.candidates?.length ? <details className="understanding-inquiry">
      <summary>{step.candidates.length} recorded candidate implementations</summary>
      <ul className="understanding-list">{step.candidates.map(candidate => <li key={candidate.id}>
        <button className="text-button mono" type="button" disabled={busy} onClick={() => traceSymbol(candidate.id)}>{candidate.id}</button>
        <SourceExcerpt workspace={workspace} source={candidate.source} />
      </li>)}</ul>
    </details> : null}
    {step.kind === "call" && step.target && <button className="text-button" type="button" disabled={busy} onClick={() => traceSymbol(step.target!)}>Trace callee</button>}
  </>;
}

function TraceResult({ workspace, trace, busy, run }: { workspace: string; trace: Trace; busy: boolean; run: (from: string) => void }) {
  const flow = trace.steps.filter(step => step.kind === "call" && step.depth <= 1).slice(0, 4);
  const gaps = trace.steps.filter(step => step.kind === "unresolved");
  const coverage = trace.coverage;
  return <section className="understanding-result" aria-live="polite">
    <h3>{trace.entryPoint?.name ?? trace.start.split("#").at(-1)}</h3>
    <p className="page-meta">Static walkthrough of the published source. Branches and calls are possible behavior.</p>
    {trace.entryPoint && <SourceExcerpt workspace={workspace} source={trace.entryPoint.evidence} />}
    <Section title="Behavior overview" items={trace.overview} limit={4}>{item => <>
      <strong>{item.heading}</strong><p>{item.statement}</p>
      {distinctSources(item.evidence).map((site, index) => <SourceExcerpt key={index} workspace={workspace} source={site} />)}
    </>}</Section>
    {trace.conditionalOutcomes?.outcomes.length ? <p>{trace.conditionalOutcomes.outcomes.length} conditional outcomes in the analyzed function.</p> : null}
    {gaps.length > 0 && <p className="page-meta">{gaps.length} unresolved call sites shown. {trace.externalCalls ? `${trace.externalCalls} external calls in the handler.` : ""}</p>}
    <Section title="Main flow" items={flow}>{step => <TraceStepRow workspace={workspace} step={step} traceSymbol={run} busy={busy} />}</Section>
    <details className="understanding-inquiry">
      <summary>Authorization and validation</summary>
      <p>{coverage.handlerAuthorizationObserved ? "An apparent authorization check was observed in the handler trace." :
        "No authorization check was observed in the handler trace."}{" "}
        {coverage.middlewareAuthorizationObserved && "An apparent check was observed in middleware associated with the route. "}
        Authorization coverage remains unknown.</p>
      {trace.middlewareEvidence.map(item => <div key={`${item.line}:${item.name}`}>
        <Tag>{item.status === "applicable" ? "Applicable in source" : item.status === "potential" ? "Applicability open" : "Outside this route sequence"}</Tag>
        <p>{item.reason}{item.authorizationObserved ? " Apparent authorization check observed." : ""}</p>
        <SourceExcerpt workspace={workspace} source={item.source} />
      </div>)}
      <Section title="Check evidence" items={trace.authorization} limit={3}>{item => <>
        {item.detail} <Tag>{item.inference}</Tag><SourceExcerpt workspace={workspace} source={item.source} />
      </>}</Section>
      <Section title="Validation and guards" items={trace.validation} limit={3}>{item => <>
        {item.detail} <Tag>{item.inference}</Tag><SourceExcerpt workspace={workspace} source={item.source} />
      </>}</Section>
    </details>
    {trace.conditionalOutcomes && <details className="understanding-inquiry">
      <summary>Conditional outcomes{trace.conditionalOutcomes.outcomes.length ? ` (${trace.conditionalOutcomes.outcomes.length})` : ""}</summary>
      <FunctionOutcomes workspace={workspace} summary={trace.conditionalOutcomes} />
    </details>}
    <details className="understanding-inquiry">
      <summary>Effects, errors and recovery</summary>
      <Section title="Side-effect observations" items={trace.sideEffects} limit={3}>{item => <>
        {item.detail} <Tag>{item.inference}</Tag><SourceExcerpt workspace={workspace} source={item.source} />
      </>}</Section>
      <Section title="Error and recovery evidence" items={trace.failureHandling} limit={3}>{item => <>
        {item.detail} <Tag>{item.inference}</Tag><SourceExcerpt workspace={workspace} source={item.source} />
      </>}</Section>
      {trace.composedEffects && <EffectInquiry workspace={workspace} summary={trace.composedEffects} />}
    </details>
    {gaps.length > 0 && <details className="understanding-inquiry">
      <summary>Unresolved dependencies ({gaps.length})</summary>
      <ul className="understanding-list">{gaps.map((step, index) => <li key={index}><TraceStepRow workspace={workspace} step={step} traceSymbol={run} busy={busy} /></li>)}</ul>
    </details>}
    <BehaviorSummary key={`${trace.sourceRevision}:${trace.start}`} workspace={workspace}
      from={trace.conditionalOutcomes?.delegatedFrom ? trace.conditionalOutcomes.symbol : trace.start} revision={trace.sourceRevision} enabled={!busy} />
    <details className="understanding-inquiry">
      <summary>Detailed trace ({trace.steps.length})</summary>
      <ol className="understanding-steps">{trace.steps.map((step, index) => <li key={index}
        style={{ paddingInlineStart: `${Math.min(step.depth, 5) * 10}px` }} data-unresolved={step.kind === "unresolved" || undefined}>
        <TraceStepRow workspace={workspace} step={step} traceSymbol={run} busy={busy} />
      </li>)}</ol>
      <p className="page-meta">{trace.ordering}</p>
    </details>
    {trace.truncated && <p className="page-meta">The trace reached its analysis budget.</p>}
  </section>;
}

export function CodeUnderstanding({ workspace, canAdmin }: { workspace: string; canAdmin: boolean }) {
  return <RepositoryUnderstanding key={workspace} workspace={workspace} canAdmin={canAdmin} />;
}

function RepositoryUnderstanding({ workspace, canAdmin }: { workspace: string; canAdmin: boolean }) {
  const [overview, setOverview] = useState<Overview>();
  const [progress, setProgress] = useState<Progress>();
  const [loadError, setLoadError] = useState("");
  const [poll, setPoll] = useState(0);
  const [controlPending, setControlPending] = useState(false);
  const [error, setError] = useState("");
  const [open, setOpen] = useState<string>();
  const [loadedDetails, setDetails] = useState<{ key: string; value: Subsystem }>();
  const [detailError, setDetailError] = useState<{ key: string; message: string }>();
  const details = loadedDetails && loadedDetails.key === open && samePublishedRevision(loadedDetails.value, overview) &&
    samePublishedRevision(overview, progress) && progress?.status === "ready" ? loadedDetails.value : undefined;
  const [question, setQuestion] = useState("");
  const [loadedInvestigation, setInvestigation] = useState<{ workspace: string; query: string; result: Investigation }>();
  const [history, setHistory] = useState<{ workspace: string; query: string; result: Investigation }[]>([]);
  const [lastQuery, setLastQuery] = useState("");
  const investigation = loadedInvestigation && overview && progress?.status === "ready" && samePublishedRevision(overview, progress) &&
    matchesInvestigation(loadedInvestigation.result, { ...overview, workspace, query: lastQuery }) ? loadedInvestigation.result : undefined;
  const [busy, setBusy] = useState(false);
  const [investigationRequests] = useState(() => new LatestRequest());
  const [detailRequests] = useState(() => new LatestRequest());
  const [controlRequests] = useState(() => new LatestRequest());
  const publishedRevision = useRef<PublishedRevision | undefined>(undefined);

  useEffect(() => {
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    let loadedRevision: PublishedRevision | undefined;
    const invalidate = () => {
      investigationRequests.cancel(); detailRequests.cancel();
      setBusy(false); setError(""); setOpen(undefined); setDetails(undefined); setDetailError(undefined);
      setInvestigation(undefined); setHistory([]);
    };
    async function check() {
      let nextPoll = 1800;
      try {
        const result = await request<Progress>({ action: "code-intelligence", workspace, query: { operation: "status" } }, controller.signal);
        if (controller.signal.aborted) return;
        setProgress(result); setLoadError("");
        nextPoll = result.status === "ready" || result.status === "unsupported" ? 6000 : 1800;
        if (result.status !== "ready") {
          if (publishedRevision.current) invalidate();
          publishedRevision.current = undefined;
        } else if (!samePublishedRevision(publishedRevision.current, result)) {
          invalidate();
          publishedRevision.current = result;
        }
        if (result.status === "ready" && !samePublishedRevision(loadedRevision, result)) {
          const next = await request<Overview>({ action: "code-intelligence", workspace, query: { operation: "overview", depth: "standard" } }, controller.signal);
          if (controller.signal.aborted) return;
          if (next.incomplete) throw new Error(next.incomplete);
          if (!samePublishedRevision(next, result)) throw new Error("Published source changed while loading the overview. Retrying the current revision.");
          loadedRevision = next;
          setOverview(next);
        }
      } catch (failure) {
        if (!controller.signal.aborted) setLoadError(reason(failure, "Code analysis could not be loaded."));
      } finally {
        if (!controller.signal.aborted) timer = setTimeout(check, nextPoll);
      }
    }
    void check();
    return () => { controller.abort(); clearTimeout(timer); };
  }, [workspace, poll, investigationRequests, detailRequests]);

  useEffect(() => () => {
    investigationRequests.cancel(); detailRequests.cancel(); controlRequests.cancel();
  }, [investigationRequests, detailRequests, controlRequests]);

  async function control(operation: string) {
    const controller = controlRequests.begin();
    setControlPending(true); setLoadError("");
    try {
      await request({ action: "code-intelligence-control", workspace, operation }, controller.signal);
      if (!controlRequests.owns(controller)) return;
      investigationRequests.cancel(); detailRequests.cancel();
      publishedRevision.current = undefined;
      setBusy(false); setProgress(undefined); setInvestigation(undefined); setHistory([]); setDetails(undefined); setDetailError(undefined);
      setPoll(value => value + 1);
    } catch (failure) { if (controlRequests.owns(controller)) setLoadError(reason(failure, "Analysis could not be updated.")); }
    finally { if (controlRequests.finish(controller)) setControlPending(false); }
  }

  async function run(from: string, offset = 0, element?: HTMLElement) {
    from = from.trim();
    if (!from || !overview || progress?.status !== "ready" || !samePublishedRevision(overview, progress) ||
      !samePublishedRevision(overview, publishedRevision.current)) return;
    const expected = { workspace, query: from, generation: overview.generation, sourceRevision: overview.sourceRevision };
    const controller = investigationRequests.begin();
    detailRequests.cancel(); setOpen(undefined); setDetails(undefined); setDetailError(undefined);
    if (!offset) {
      if (investigation && from !== lastQuery) setHistory(previous => [...previous, { workspace, query: lastQuery, result: investigation }].slice(-12));
      setQuestion(from); setLastQuery(from);
    }
    setInvestigation(undefined);
    setBusy(true); setError("");
    try {
      const result = await withPending(() => request<Investigation>({ action: "code-intelligence", workspace,
        query: { operation: "investigate", query: from, offset } }, controller.signal), { control: element });
      if (!investigationRequests.owns(controller)) return;
      if (result.incomplete) throw new Error(result.incomplete);
      if (!matchesInvestigation(result, expected) || !samePublishedRevision(result, publishedRevision.current)) {
        throw new Error("The response belongs to a different query or published source revision. Run the investigation again.");
      }
      setInvestigation({ workspace, query: from, result });
    }
    catch (failure) { if (investigationRequests.owns(controller)) setError(reason(failure, "The investigation could not be loaded.")); }
    finally { if (investigationRequests.finish(controller)) setBusy(false); }
  }
  async function toggle(key: string) {
    detailRequests.cancel();
    if (open === key) { setOpen(undefined); return; }
    if (!overview || progress?.status !== "ready" || !samePublishedRevision(overview, progress)) return;
    const expected = { generation: overview.generation, sourceRevision: overview.sourceRevision };
    const controller = detailRequests.begin();
    setOpen(key); setDetails(undefined); setDetailError(undefined);
    try {
      const result = await request<Subsystem & { incomplete?: string }>({ action: "code-intelligence", workspace, query: { operation: "subsystem", key } }, controller.signal);
      if (!detailRequests.owns(controller)) return;
      if (result.incomplete) throw new Error(result.incomplete);
      if (!samePublishedRevision(result, expected) || !samePublishedRevision(result, publishedRevision.current))
        throw new Error("Published source changed. Open the source group again to read the current findings.");
      setDetails({ key, value: result });
    }
    catch (failure) { if (detailRequests.owns(controller)) setDetailError({ key, message: reason(failure, "The subsystem could not be loaded.") }); }
    finally { detailRequests.finish(controller); }
  }

  const files = progress?.files;
  const calls = progress?.callRelationships;
  const callTotal = calls ? Object.values(calls).reduce((total, count) => total + count, 0) : 0;
  const ready = progress?.status === "ready";
  const current = ready && !controlPending && samePublishedRevision(overview, progress);
  const unsupported = progress?.status === "unsupported";
  const entries = overview?.entryPoints.reduce((sum, group) => sum + group.total, 0) ?? 0;
  const stage = progress?.phase === "synthesis" ? "Summarizing findings" : progress?.phase === "linking" ? "Linking symbols" : "Analyzing source";
  const status = ready ? "Loading current findings" : progress?.status === "failed" ? "Analysis failed" : progress?.status === "paused" ? "Analysis paused"
    : progress?.status === "cancelled" ? "Analysis cancelled" : progress?.status === "queued" ? "Waiting for background analysis" : stage;
  return <section className="project-context code-understanding" aria-labelledby="code-understanding">
    <div className="context-toolbar"><h2 id="code-understanding">Understanding</h2></div>
    <p className="context-description">Static analysis of indexed source. Findings are separate from approved knowledge.</p>
    {loadError && <Problem title={progress ? "Analysis status stopped updating" : "Code analysis could not be loaded"}
      onRetry={() => setPoll(value => value + 1)}>{loadError}{overview ? " Published findings below are still from the last successful read." : ""}</Problem>}
    {!progress && !loadError && <Skeleton label="Loading analysis status"><div className="skeleton-stack">
      <Bone w={280} h={10} /><SkeletonRows rows={4} meta={false} /></div></Skeleton>}
    {ready && !overview && !loadError && <Skeleton label="Loading published findings"><SkeletonRows rows={5} /></Skeleton>}
    {unsupported && <p>No published source is available for analysis in this project.</p>}
    {files && progress && !unsupported && <>
      <p className="page-meta">{files.analysed.toLocaleString()} of {files.supportedLanguage.toLocaleString()} supported files analyzed
        {" · "}{progress.symbols.toLocaleString()} symbols</p>
      <p className="page-meta">{files.indexed.toLocaleString()} indexed files in total.</p>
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

      <form className="understanding-trace" onSubmit={event => {
        event.preventDefault();
        const trigger = (event.nativeEvent as SubmitEvent).submitter;
        void run(question, 0, trigger instanceof HTMLElement ? trigger : undefined);
      }}>
        <label htmlFor="understanding-from">Investigate the repository</label>
        <div><input id="understanding-from" className="input" value={question} onChange={event => setQuestion(event.target.value)}
          placeholder="List routes, ask how a subsystem works, or trace POST /bookings" />
          <button type="submit" className="button" disabled={!current || busy || !question.trim()}>Investigate</button></div>
      </form>
      {error && <Problem compact title="Investigation unavailable"><span className="mono">{lastQuery}</span>: {error}</Problem>}
      {busy && <Skeleton label="Investigating repository"><BoneText lines={3} /></Skeleton>}
      {(investigation || history.length > 0) && <div className="understanding-alternatives">
        {history.length > 0 && <button className="button" type="button" disabled={busy} onClick={() => {
          const prior = history.at(-1)!;
          if (!overview || !matchesInvestigation(prior.result, { ...overview, workspace, query: prior.query })) return;
          setError(""); setHistory(history.slice(0, -1)); setInvestigation({ workspace: prior.workspace, query: prior.query, result: prior.result }); setQuestion(prior.query); setLastQuery(prior.query);
        }}>Previous investigation</button>}
        <button className="button" type="button" disabled={busy} onClick={() => { setError(""); setOpen(undefined); setDetails(undefined); setDetailError(undefined); setInvestigation(undefined); setHistory([]); }}>Repository overview</button>
      </div>}
      {investigation && <div className="understanding-investigation-identity">
        <p className="page-meta">Answer for <code className="mono">{lastQuery}</code></p>
        <details className="understanding-inquiry"><summary>Published source revision</summary>
          <p className="mono">{investigation.sourceRevision}</p><p className="page-meta">Analysis generation {investigation.generation}</p>
        </details>
      </div>}
      {investigation?.kind === "trace" && <TraceResult key={JSON.stringify([investigation.sourceRevision, investigation.generation, lastQuery])} workspace={workspace}
        trace={{ ...investigation.trace, generation: investigation.generation, sourceRevision: investigation.sourceRevision }}
        busy={!current || busy} run={from => void run(from)} />}
      {investigation && investigation.kind !== "trace" && <InvestigationResult key={JSON.stringify([investigation.sourceRevision, investigation.generation, lastQuery])} workspace={workspace} result={investigation}
        busy={!current || busy} choose={from => void run(from)} more={offset => void run(lastQuery, offset)}
        open={open} details={details} detailError={detailError} toggle={key => void toggle(key)} />}
      <nav aria-label="Related repository views" className="understanding-alternatives">
        <a className="text-button" href={hrefFor(workspace, "graph")}>Graph</a>
        <a className="text-button" href={hrefFor(workspace, "overview")}>Product atlas</a>
        <a className="text-button" href={hrefFor(workspace, "impact")}>Task context</a>
      </nav>

      {!investigation && <>
      <Section title="Capability and implementation leads" items={overview.features} note={overview.featureScope && `${overview.featureScope} ${overview.featureEntriesConsidered?.toLocaleString()} entry points considered.`}>{feature => <>
        <button className="text-button" type="button" disabled={!current || busy} onClick={() => void run(`How does ${feature.name} work?`)}>{feature.name}</button> <Tag>{feature.role ?? "implementation lead"}</Tag>
        <p className="mono">{feature.entryPoints.join(", ")}</p>
        {feature.writes.length > 0 && <p>Writes observed to {feature.writes.join(", ")}</p>}
        <p>{feature.authorization}</p>
        <p className="page-meta">{feature.groupedBecause}</p></>}</Section>

      <Section title={`Source groups (${overview.subsystemsTotal})`} items={overview.subsystems}>{system => <>
        <button type="button" className="understanding-row" aria-expanded={open === system.key} disabled={!current} onClick={() => void toggle(system.key)}>
          <span className="mono">{system.key}</span><span className="page-meta">{system.fileCount.toLocaleString()} file{system.fileCount === 1 ? "" : "s"} &middot; {system.symbols.toLocaleString()} symbol{system.symbols === 1 ? "" : "s"}
            {system.filesConsidered < system.fileCount ? ` in ${system.filesConsidered.toLocaleString()} sampled files` : ""}</span></button>
        {open === system.key && !details && detailError?.key !== system.key && <Skeleton label="Loading source group" className="section-skeleton"><BoneText lines={3} /></Skeleton>}
        {open === system.key && detailError?.key === system.key && <Problem compact title="Source group unavailable">{detailError.message}</Problem>}
        {open === system.key && details && <SourceGroupDetails workspace={workspace} details={details} />}</>}</Section>

      {overview.entryPoints.length > 0 && <section className="understanding-section understanding-entry-points" aria-labelledby="understanding-entry-points">
        <h3 id="understanding-entry-points" className="understanding-entry-heading">Entry points <span className="page-meta">{entries.toLocaleString()}</span></h3>
        <ul className="understanding-list">{overview.entryPoints.map(group => <li key={group.type}>
          <h4 className="understanding-entry-heading">{Object.hasOwn(entryPointLabels, group.type) ? entryPointLabels[group.type] : group.type.replaceAll("-", " ")} <span className="page-meta">{group.total.toLocaleString()}</span></h4>
          {group.examples.length > 0 ? <div className="understanding-alternatives">
            {group.examples.map(name => <button key={name} type="button" className="button mono" disabled={!current || busy} onClick={() => void run(name)}>{name}</button>)}
            {group.examples.length < group.total && <span className="page-meta">Showing {group.examples.length.toLocaleString()} of {group.total.toLocaleString()}</span>}
          </div> : <p className="page-meta">{group.testEntries === group.total ?
            "All entries in this category are in test files, which are excluded from this overview." : "No examples in the bounded overview sample."}</p>}
          {group.examples.length > 0 && Boolean(group.testEntries) && <p className="page-meta">{group.testEntries?.toLocaleString()} in test files omitted from the examples.</p>}
        </li>)}</ul>
      </section>}

      <Section title="Data written" items={overview.persistence} note="Examples from the first 12 source groups in this overview.">{item => <><span className="mono">{item.table}</span>
        <SourceExcerpt workspace={workspace} source={item.firstWrite} /></>}</Section>

      <Section title="Patterns" items={overview.patterns} note={overview.patternScope}>{item => <><strong>{item.pattern}</strong> <Tag>{item.inference}</Tag>
        <p>{item.observation}</p>
        {item.source && <SourceExcerpt workspace={workspace} source={item.source} />}
        {item.notes?.length ? <details className="understanding-inquiry"><summary>Scope and exceptions</summary>
          <ul>{item.notes.map(note => <li key={note}>{note}</li>)}</ul>
        </details> : null}</>}</Section>

      <Section title="Candidate invariants" items={overview.candidateInvariants} note={overview.invariantScope}>{item => <>{item.statement} <Tag>{item.level === "detected" ? "Observed in source" : "Observed on all analyzed paths"}</Tag>
        {item.source && <SourceExcerpt workspace={workspace} source={item.source} />}
        {item.exceptions > 0 && <span className="page-meta"> {item.exceptions} scope gaps or exceptions</span>}</>}</Section>

      <details className="understanding-inquiry"><summary>Analysis coverage and limits</summary>
        <ul className="understanding-list">
          {calls && callTotal > 0 && <li>{(calls.resolved ?? 0).toLocaleString()} resolved ({((calls.resolved ?? 0) / callTotal).toLocaleString(undefined, { style: "percent", maximumFractionDigits: 1 })})
            {" · "}{(calls.inferred ?? 0).toLocaleString()} inferred &middot; {(calls.ambiguous ?? 0).toLocaleString()} ambiguous &middot; {(calls.unresolved ?? 0).toLocaleString()} unresolved
            {" · "}{(calls.external ?? 0).toLocaleString()} external. Counts cover {callTotal.toLocaleString()} recorded call and constructor edges.</li>}
          {overview.uncertainty.limitations.map(item => <li key={item}>{item}</li>)}</ul></details>
      <p className="page-meta">{overview.notice}</p>
      </>}
    </>}
  </section>;
}
