"use client";

import { useEffect, useRef, useState } from "react";
import { GitCommitHorizontal } from "lucide-react";
import { sourceRevisionLabel } from "../core/model.ts";
import type { Source } from "../core/model.ts";
import type { ReviewKind } from "../core/review-records.ts";
import { CopyButton, Dialog } from "./ui.tsx";
import { Bone, Problem, Skeleton } from "./loading-ui.tsx";

export type Request = <T = unknown>(body: Record<string, unknown>, signal?: AbortSignal) => Promise<T>;

type Evidence = { source: Source; start: number; lines: string[]; stale?: boolean; local?: { editors: ("code" | "cursor")[] } };
type CurrentEvidence = Evidence & { same: boolean; absolute: string };
type EvidenceState = { path: string; detail?: Evidence; error?: string; request: Request;
  lookup: { workspace: string; id: string; index: number; proposal?: string; version?: number } };

export function useEvidence(request: Request) {
  const [evidence, setEvidence] = useState<EvidenceState | null>(null);
  async function load(path: string, lookup: EvidenceState["lookup"], body: Record<string, unknown>) {
    const loading = { path, request, lookup };
    setEvidence(loading);
    try {
      const detail = await request<Evidence>(body);
      setEvidence(current => current === loading ? { ...loading, detail } : current);
    } catch (error) {
      setEvidence(current => current === loading ? { ...loading, error: (error as Error).message } : current);
    }
  }
  function open(path: string, workspace: string, id: string, index: number, proposal?: string, version?: number) {
    const lookup = { workspace, id, index, proposal, version };
    return load(path, lookup, { action: "evidence", ...lookup });
  }
  function openProposal(path: string, workspace: string, id: string, kind: ReviewKind, index: number, reviewed: boolean) {
    const lookup = { workspace, id, index };
    return load(path, lookup, { action: "proposal-evidence", ...lookup, kind, reviewed });
  }
  return { open, openProposal, evidence, close: () => setEvidence(null) };
}

export function EvidenceDialog({ evidence, onClose }: { evidence: EvidenceState; onClose: () => void }) {
  const { path, detail, error } = evidence;
  const excerpt = useRef<HTMLPreElement>(null);
  const [working, setWorking] = useState(false);
  const [localError, setLocalError] = useState("");
  const [current, setCurrent] = useState<CurrentEvidence | null>(null);
  const cited = detail?.source.line;
  // Bring the cited line to the middle of the excerpt once it has loaded.
  useEffect(() => {
    const pre = excerpt.current, line = pre?.querySelector<HTMLElement>(".highlighted");
    if (pre && line) pre.scrollTop = line.offsetTop - pre.clientHeight / 2 + line.offsetHeight / 2;
  }, [detail]);
  async function native(operation: "compare" | "reveal" | "code" | "cursor") {
    setWorking(true); setLocalError("");
    const body = { action: "local-source", operation, ...evidence.lookup };
    try {
      if (operation === "compare") setCurrent(await evidence.request<CurrentEvidence>(body));
      else await evidence.request(body);
    } catch (error) { setLocalError((error as Error).message); }
    finally { setWorking(false); }
  }
  return <Dialog title="Source evidence" onClose={onClose} wide>
    <div className="evidence-view">
      <div className="evidence-head">
        <code className="evidence-path"><span>{path.includes("/") ? path.slice(0, path.lastIndexOf("/") + 1) : ""}</span>{path.split("/").at(-1)}
          {cited && <span>:{cited}</span>}</code>
        {detail && sourceRevisionLabel(detail.source, 7) && <span className="evidence-commit">
          <GitCommitHorizontal size={12} aria-hidden="true" />{sourceRevisionLabel(detail.source, 7)}</span>}
        <CopyButton value={path} label="Copy relative path" copied="Path copied" iconOnly className="icon-button" side="left" />
      </div>
      {!detail && !error && <Skeleton label="Reading source" className="evidence-loading" immediate>
        {[64, 82, 46, 70, 38, 58].map((width, index) => <Bone key={index} h={9} w={`${width}%`} />)}</Skeleton>}
      {error && <Problem title="This evidence cannot be shown">{error} The cited path, line and revision above stay recorded with the concept.</Problem>}
      {detail?.stale && <p className="muted">Historical evidence. The latest index has different contents at this path or no longer includes it.</p>}
      {detail && <pre ref={excerpt} aria-label="Indexed excerpt">{detail.lines.map((line, index) => {
        const number = detail.start + index;
        return <span className={`evidence-line ${number === cited ? "highlighted" : ""}`} key={number}><span>{number}</span>{line || " "}</span>;
      })}</pre>}
      {detail?.local && <div className="settings-actions">
        <button className="button" disabled={working} onClick={() => void native("compare")}>Compare with current file</button>
        <button className="button" disabled={working} onClick={() => void native("reveal")}>Reveal current file</button>
        {detail.local.editors.map(editor => <button key={editor} className="button" disabled={working} onClick={() => void native(editor)}>
          Open current in {editor === "code" ? "VS Code" : "Cursor"}</button>)}
      </div>}
      {localError && <p className="error" role="alert">{localError}</p>}
      {current && <section><div className="config-heading"><strong>{current.same ? "Current file matches indexed contents" : "Current working-tree excerpt"}</strong>
        <CopyButton value={current.absolute} label="Copy absolute path" /></div>
        {!current.same && <pre aria-label="Current working-tree excerpt">{current.lines.map((line, index) =>
          <span className="evidence-line" key={index}><span>{current.start + index}</span>{line || " "}</span>)}</pre>}
      </section>}
    </div>
  </Dialog>;
}
