"use client";

import { useState } from "react";
import type { workspaceInvestigationRequest, workspaceKnowledgeCoverage } from "../core/coverage.ts";
import { request } from "./request.ts";
import { CopyButton } from "./ui.tsx";

type Coverage = ReturnType<typeof workspaceKnowledgeCoverage>;
type Investigation = ReturnType<typeof workspaceInvestigationRequest>;
export function KnowledgeCoverage({ workspace }: { workspace: string }) {
  const [coverage, setCoverage] = useState<Coverage>();
  const [investigation, setInvestigation] = useState<Investigation>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  async function load(focus?: string) {
    setError("");
    setBusy(true);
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
    finally { setBusy(false); }
  }

  return <section className="project-context" aria-labelledby="knowledge-coverage">
    <div className="context-toolbar"><h2 id="knowledge-coverage">Knowledge gaps</h2>
      <button className="button" type="button" disabled={busy} onClick={() => void load()}>{coverage ? "Refresh gaps" : "Analyze knowledge gaps"}</button>
    </div>
    <p className="context-description">An indexed file is not necessarily understood. Review evidence, intent and verification separately.</p>
    {error && <p className="error message" role="alert">{error}</p>}
    {coverage && <>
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
            ? <div key={target.id}><button type="button" className="button" disabled={busy} onClick={() => void load(target.id!)}>Investigate {target.name}</button></div>
            : <p key={target.path ?? target.name}>{target.path ?? target.name}</p>)}
        </li>)}
      </ul>
      {!coverage.gaps.length && <p>No gaps in the analyzed scope.</p>}
    </>}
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
