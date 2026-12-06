"use client";

import Link from "next/link";
import { BrainCircuit, Database, Sparkles } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { hrefFor } from "./ui.tsx";
import { Progress } from "./loading-ui.tsx";
import { request } from "./request.ts";

type IndexJob = { id: string; status: string; stage?: string; name?: string };
type Analysis = { status: string; phase: string; files: { supportedLanguage: number; pending: number; linked: number } };
type Embedding = { settings: { enabled: boolean }; progress: { status: string; done: number; total: number; error?: string } | null };

const quiet = new Set(["ready", "unsupported", "cancelled"]);
const phaseLabel: Record<string, string> = { analysis: "Parsing source", linking: "Linking symbols", synthesis: "Synthesizing architecture" };

/**
 * One compact place for work that runs behind the current screen. It reads the same job state the indexing,
 * Understanding and Settings screens use, polls only while something is in flight, and links to the controls
 * that already exist there rather than duplicating them.
 */
export function ActivityMenu({ workspace, team, index, snapshot }: {
  workspace?: string; team?: string; index: IndexJob | null; snapshot: string | null;
}) {
  const [open, setOpen] = useState(false);
  const [analysis, setAnalysis] = useState<{ workspace: string; value: Analysis }>();
  const [embedding, setEmbedding] = useState<{ workspace: string; value: Embedding }>();
  const root = useRef<HTMLDivElement>(null);

  // Intrinsic analysis follows each publication, so a new snapshot restarts the check.
  useEffect(() => {
    if (!workspace) return;
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    async function check() {
      try {
        const value = await request<Analysis>({ action: "code-intelligence", workspace, query: { operation: "status" } }, controller.signal);
        if (controller.signal.aborted) return;
        setAnalysis({ workspace: workspace!, value });
        if (!quiet.has(value.status)) timer = setTimeout(check, document.hidden ? 15_000 : 5_000);
      } catch { /* Activity is advisory; the Understanding screen reports failures with recovery actions. */ }
    }
    timer = setTimeout(check, 900);
    return () => { controller.abort(); clearTimeout(timer); };
  }, [workspace, snapshot]);

  // Semantic embedding is optional and only read while the surface is open or known to be running.
  const embeddingRunning = embedding?.workspace === workspace && embedding?.value.settings.enabled &&
    embedding.value.progress !== null && !quiet.has(embedding.value.progress.status) && embedding.value.progress.status !== "failed";
  useEffect(() => {
    if (!workspace || (!open && !embeddingRunning)) return;
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    async function check() {
      try {
        const value = await request<Embedding>({ action: "intelligence-status", workspace }, controller.signal);
        if (controller.signal.aborted) return;
        setEmbedding({ workspace: workspace!, value });
      } catch { /* Settings shows the full error. */ }
      if (!controller.signal.aborted) timer = setTimeout(check, 4_000);
    }
    void check();
    return () => { controller.abort(); clearTimeout(timer); };
  }, [workspace, open, embeddingRunning]);

  useEffect(() => {
    if (!open) return;
    const close = (event: PointerEvent | KeyboardEvent) => {
      if (event instanceof KeyboardEvent ? event.key === "Escape" : !root.current?.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener("pointerdown", close);
    document.addEventListener("keydown", close);
    return () => { document.removeEventListener("pointerdown", close); document.removeEventListener("keydown", close); };
  }, [open]);

  const intrinsic = analysis?.workspace === workspace ? analysis?.value : undefined;
  const semantic = embedding?.workspace === workspace ? embedding?.value : undefined;
  const indexActive = index && ["running", "queued"].includes(index.status);
  const analysisActive = intrinsic && !quiet.has(intrinsic.status);
  const semanticActive = Boolean(semantic?.settings.enabled && semantic.progress && semantic.progress.status !== "ready");
  const failed = index?.status === "failed" || intrinsic?.status === "failed" || semantic?.progress?.status === "failed";
  const running = index?.status === "running" || intrinsic?.status === "running" || semantic?.progress?.status === "running";
  const queued = index?.status === "queued" || intrinsic?.status === "queued" || (semanticActive && semantic?.progress?.status === "queued");
  if (!index && !analysisActive && !semanticActive) return null;

  // Only work that is actually executing spins; queued work waits for the background service and says so.
  const label = failed ? "Needs attention" : running ? "Working" : queued ? "Queued" : indexActive ? "Working" : "Paused";
  const files = intrinsic?.files;
  return <div className="activity-menu" ref={root}>
    <button type="button" className="activity-trigger" aria-expanded={open} aria-haspopup="dialog" onClick={() => setOpen(!open)}
      aria-label={`Background activity: ${label}`}>
      {running || (indexActive && !queued) ? <span className="spinner" aria-hidden="true" /> : <span className="activity-dot" aria-hidden="true" />}<span>{label}</span>
    </button>
    {open && <div className="activity-popover" role="dialog" aria-label="Background activity">
      <header><span>Background activity</span></header>
      {index && <div className="activity-item">
        <div className="activity-item-head"><Database size={14} aria-hidden="true" /><strong>Repository indexing</strong><small>{index.status}</small></div>
        {index.stage && <p>{index.stage}</p>}
        <Link className="text-button" href={`/?index=${encodeURIComponent(index.id)}`} onClick={() => setOpen(false)}>Open indexing job</Link>
      </div>}
      {analysisActive && intrinsic && <div className="activity-item">
        <div className="activity-item-head"><BrainCircuit size={14} aria-hidden="true" /><strong>{phaseLabel[intrinsic.phase] ?? "Code analysis"}</strong>
          <small>{intrinsic.status}</small></div>
        {files && files.supportedLanguage > 0 && intrinsic.phase !== "synthesis"
          ? <Progress label={intrinsic.phase === "linking" ? "Files linked" : "Files parsed"} max={files.supportedLanguage}
            value={intrinsic.phase === "linking" ? files.linked : files.supportedLanguage - files.pending}
            detail={`${(intrinsic.phase === "linking" ? files.linked : files.supportedLanguage - files.pending).toLocaleString()} / ${files.supportedLanguage.toLocaleString()}`} />
          : <Progress label="Summarizing findings" />}
        <p>{intrinsic.status === "queued" ? "Waiting for the local background service. " : ""}Findings already published stay available while analysis continues.</p>
        <Link className="text-button" href={hrefFor(workspace, "understanding", undefined, team)} onClick={() => setOpen(false)}>Open Understanding</Link>
      </div>}
      {semanticActive && semantic?.progress && <div className="activity-item">
        <div className="activity-item-head"><Sparkles size={14} aria-hidden="true" /><strong>Semantic embeddings</strong><small>{semantic.progress.status}</small></div>
        {semantic.progress.status === "failed" ? <p>{semantic.progress.error ?? "Embedding failed."}</p>
          : <Progress label="Concepts embedded" max={semantic.progress.total || undefined} value={semantic.progress.total ? semantic.progress.done : undefined}
            detail={semantic.progress.total ? `${semantic.progress.done.toLocaleString()} / ${semantic.progress.total.toLocaleString()}` : undefined} />}
        <Link className="text-button" href={hrefFor(workspace, "settings", undefined, team)} onClick={() => setOpen(false)}>Open semantic settings</Link>
      </div>}
    </div>}
  </div>;
}
