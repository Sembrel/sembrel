"use client";

import Link from "next/link";
import { CircleAlert, CircleCheck, CircleDashed, Clock3, FlaskConical } from "lucide-react";
import { useMemo, useState } from "react";
import type { CoverageStatus, requirementCoverage } from "../core/coverage.ts";
import type { Entity } from "../core/model.ts";
import { Empty, hrefFor } from "./ui.tsx";
import { useViewDetails, ViewDetailsStatus } from "./view-details.tsx";
import { CoverageRows, Refreshing } from "./loading-ui.tsx";
import { resultLabels } from "./verification.tsx";

type Coverage = ReturnType<typeof requirementCoverage>;
export const statusUi: Record<CoverageStatus, { label: string; icon: typeof CircleCheck; className: string }> = {
  discrepancy: { label: "Possible discrepancy", icon: CircleAlert, className: "danger" },
  stale: { label: "Stale evidence", icon: Clock3, className: "warn" },
  "no-evidence": { label: "No evidence", icon: CircleDashed, className: "muted" },
  evidence: { label: "Source linked", icon: CircleCheck, className: "ok" },
};

export function CoverageView({ workspace, revision }: { workspace: string; revision: number }) {
  const report = useViewDetails<{ references: Pick<Entity, "id" | "kind">[]; coverage: Coverage }>(workspace, "coverage", revision);
  return <>
    <div className="title-block"><h1>Coverage</h1>
      <p>Trace each requirement to its implementation, associated tests, and recorded outcomes.</p></div>
    <div data-coverage-view aria-busy={(!report.result && !report.error) || report.refreshing}>
      <ViewDetailsStatus report={report} label="Loading requirement coverage" skeleton={<CoverageRows />} />
      {report.refreshing && <Refreshing active label="Refreshing coverage" />}
      {report.result && <div data-refreshing={report.refreshing}><CoverageTable workspace={workspace} {...report.result} /></div>}
    </div>
  </>;
}

function CoverageTable({ workspace, references, coverage }: { workspace: string; references: Pick<Entity, "id" | "kind">[]; coverage: Coverage }) {
  const kinds = useMemo(() => new Map(references.map(item => [item.id, item.kind])), [references]);
  const [feature, setFeature] = useState<string>("all");
  const [status, setStatus] = useState<CoverageStatus | "all">("all");
  const [approvedOnly, setApprovedOnly] = useState(false);
  const { summary } = coverage;
  const rows = coverage.requirements.filter(item => (feature === "all" || (item.feature?.id ?? "") === feature) &&
    (status === "all" || item.status === status) && (!approvedOnly || item.approved));
  return <>
    {!summary.total ? <Empty title="No requirements yet">Write a requirement for behavior that must stay true, or accept one proposed by an agent.</Empty> : <>
      <div className="list-toolbar">
        <div className="list-controls">
          <select aria-label="Feature" value={feature} onChange={event => setFeature(event.target.value)}>
            <option value="all">All features</option>{coverage.features.map(item => <option key={item.id ?? ""} value={item.id ?? ""}>{item.name} ({item.summary.total})</option>)}</select>
          <select aria-label="Status" value={status} onChange={event => setStatus(event.target.value as typeof status)}>
            <option value="all">Any status</option>{(Object.keys(statusUi) as CoverageStatus[]).map(key => <option key={key} value={key}>{statusUi[key].label}</option>)}</select>
          <label className="inline-check"><input type="checkbox" checked={approvedOnly} onChange={event => setApprovedOnly(event.target.checked)} /> Approved only</label>
        </div><span>{rows.length} shown</span>
      </div>
      {!rows.length ? <Empty title="Nothing matches">Change the filters{approvedOnly ? " or include unapproved requirements" : ""}.</Empty>
        : <div className="outlined coverage-table" role="table" aria-label="Requirement coverage">
          <div className="coverage-row head" role="row"><span role="columnheader">Requirement</span><span role="columnheader">Status</span>
            <span role="columnheader">Implementation</span><span role="columnheader">Tests</span></div>
          {rows.map(item => {
            const ui = statusUi[item.status];
            return <div key={item.id} className="coverage-row" role="row">
              <span role="cell"><Link href={hrefFor(workspace, "requirement", item.id)}><strong>{item.name}</strong></Link>
                <small>{item.feature ? item.feature.name : "No feature"}{item.approved ? " · approved" : " · not approved"}</small>
                {item.signals.slice(0, 2).map(signal => <small key={signal} className="signal-text">{signal}</small>)}</span>
               <span role="cell" className="coverage-state-cell"><span className={`coverage-status ${ui.className}`}><ui.icon size={13} />{ui.label}</span>
                 <small>{resultLabels[item.verification.state]}</small></span>
              <span role="cell">{item.implementation.length ? [...new Map(item.implementation.map(impl => [impl.path ?? impl.id, impl])).values()].slice(0, 3).map(impl =>
                <Link key={impl.id} href={hrefFor(workspace, kinds.get(impl.id), impl.id)} className="chip">{impl.path ?? impl.name}</Link>)
                : <span className="muted">—</span>}</span>
              <span role="cell">{item.tests.length ? item.tests.slice(0, 2).map(test => <span key={test.id} className="chip" title={test.basis === "imports"
                ? "The test file imports cited implementation; this does not show it exercises this requirement." : "Linked by a person or accepted proposal."}>
                <FlaskConical size={11} /> {test.path.split("/").at(-1)}{test.basis === "imports" ? " · imports" : ""}</span>) : <span className="muted">—</span>}</span>
            </div>;
          })}
        </div>}
      <p className="footnote">Sembrel does not run tests. Open a requirement to record a manual check or inspect results submitted by CI and agents.</p>
    </>}
  </>;
}
