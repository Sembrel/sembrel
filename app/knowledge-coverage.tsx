"use client";

import { useState } from "react";
import type { workspaceInvestigationRequest, workspaceKnowledgeCoverage } from "../core/coverage.ts";
import { request } from "./request.ts";
import { CopyButton } from "./ui.tsx";
import { Problem, Refreshing, Skeleton, SkeletonRows } from "./loading-ui.tsx";
import { beginAction } from "./pending.ts";

type Coverage = ReturnType<typeof workspaceKnowledgeCoverage>;
type Investigation = ReturnType<typeof workspaceInvestigationRequest>;
export function KnowledgeCoverage({ workspace }: { workspace: string }) {
  const [coverage, setCoverage] = useState<Coverage>();
  const [investigation, setInvestigation] = useState<Investigation>();
  const [busy, setBusy] = useState<"gaps" | "investigation" | null>(null);
  const [error, setError] = useState("");

  async function load(focus?: string) {
    const settle = beginAction();
    setError("");
    setBusy(focus ? "investigation" : "gaps");
    try {
      if (focus) {
        const result = await request<Investigation>({ action: "knowledge-coverage", workspace, focus });
        if (!result) throw new Error("This concept is no longer available for investigation.");
        setInvestigation(result);
      }
      else {
        setCoverage(await request<Coverage>({ action: "knowledge-coverage", workspace }));
        setInvestigation(undefined);
      }
    } catch (error) { setError(error instanceof Error ? error.message : "Coverage could not be loaded."); }
    finally { setBusy(null); settle(); }
  }

  // Shares the full content width of the coverage table above it on Coverage.
  return <section className="knowledge-gaps" aria-labelledby="knowledge-coverage" aria-busy={Boolean(busy)}>
    <div className="context-toolbar"><h2 id="knowledge-coverage">Knowledge gaps</h2>
      {coverage && <Refreshing active={busy === "gaps"} label="Refreshing gaps" />}
      <button className="button" type="button" disabled={Boolean(busy)} onClick={() => void load()}>{coverage ? "Refresh gaps" : "Analyze knowledge gaps"}</button>
    </div>
    <p className="context-description">An indexed file is not necessarily understood. Review evidence, intent and verification separately.</p>
    {error && <Problem compact title={coverage ? "The gaps could not be refreshed" : "The gaps could not be analyzed"}>
      {error}{coverage ? " The previous analysis is still shown." : ""}</Problem>}
    {!coverage && busy === "gaps" && <Skeleton label="Analyzing knowledge gaps" immediate><SkeletonRows rows={5} meta={false} /></Skeleton>}
    {coverage && <div data-refreshing={busy === "gaps"}>
      <ul className="context-sections">
        <li>Indexed source evidence: {coverage.dimensions.structural.filesWithEntityEvidence} of {coverage.dimensions.structural.indexedFiles} indexed files linked to concepts</li>
        <li>System responsibilities: {coverage.dimensions.semantic.systems.described} of {coverage.dimensions.semantic.systems.total} described</li>
        <li>Approved requirements: {coverage.dimensions.semantic.requirements.approved} of {coverage.dimensions.semantic.requirements.total}</li>
        <li>Recorded verification: {coverage.dimensions.verification.executed} of {coverage.dimensions.verification.totalRequirements} analyzed requirements</li>
        <li>Source freshness: {coverage.dimensions.freshness.stale} stale, {coverage.dimensions.freshness.unknown} unknown in the analyzed scope</li>
      </ul>
      {coverage.scope.note && <p className="context-description">{coverage.scope.note}</p>}
      <ul className="context-sections">
        {coverage.gaps.map(gap => <li key={gap.issue}>
          <strong>{gap.issue} ({gap.count})</strong><p className="page-meta">{gap.dimension}</p>
          {gap.targets.map(target => target.id
            ? <div key={target.id}><button type="button" className="button" disabled={Boolean(busy)} onClick={() => void load(target.id!)}><span className="gap-target">Investigate {target.name}</span></button></div>
            : <p key={target.path ?? target.name}>{target.path ? <code>{target.path}</code> : target.name}</p>)}
        </li>)}
      </ul>
      {!coverage.gaps.length && <p>No gaps in the analyzed scope.</p>}
    </div>}
    {investigation && <div className="context-sections">
      <div className="investigation-result">
        <div className="context-toolbar"><h3>Investigation: {investigation.focus.name}</h3><CopyButton value={JSON.stringify(investigation, null, 2)} label="Copy investigation" /></div>
        <p>{investigation.objective}</p>
        <ul>{investigation.questions.map(question => <li key={question}>{question}</li>)}</ul>
        <p>{investigation.submission}</p>
      </div>
    </div>}
  </section>;
}
