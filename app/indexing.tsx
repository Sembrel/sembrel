"use client";

import Link from "next/link";
import { ArrowLeft, ArrowRight, ChevronDown, CircleCheck, Pause, Play } from "lucide-react";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import type { IndexJob } from "../core/index-jobs.ts";
import { cleanedIndexOptions, IndexOptions } from "./index-options.tsx";
import { ProjectIcon, projectName } from "./project-icon.tsx";
import { request } from "./request.ts";
import { hrefFor, Lockup, Logo } from "./ui.tsx";
import "./indexing.css";

const phases = {
  discovery: ["Discovering source files", "Following the directory selection and ignore rules to establish what belongs in the index."],
  analysis: ["Reading implementation", "Analyzing source and extracting features, systems, and evidence."],
  dependencies: ["Mapping relationships", "Resolving imports against the index and linking the concepts they connect."],
  publication: ["Preparing the Product atlas", "Saving one consistent snapshot with its evidence and relationships."],
} as const;
const stageNames = Object.keys(phases) as (keyof typeof phases)[];
const duration = (seconds: number) => seconds < 60 ? `${Math.max(1, Math.round(seconds))}s`
  : seconds < 3600 ? `${Math.floor(seconds / 60)}m ${Math.round(seconds % 60)}s` : `${Math.floor(seconds / 3600)}h ${Math.round(seconds % 3600 / 60)}m`;
/**
 * Remaining time from the observed rate over the last minute of polls. Shown only once the sample spans 10 seconds and
 * 3% of the work, so an early burst or a stall does not produce a misleading estimate.
 */
function estimate(samples: { at: number; done: number }[], total: number) {
  const first = samples[0], last = samples.at(-1);
  if (!first || !last || last.at - first.at < 10_000 || last.done - first.done < total * 0.03) return null;
  const rate = (last.done - first.done) / (last.at - first.at);
  const seconds = (total - last.done) / rate / 1000;
  return seconds < 20 ? "Less than a minute remaining" : seconds < 90 ? "About a minute remaining"
    : `About ${seconds < 3600 ? `${Math.round(seconds / 60)} minutes` : duration(seconds)} remaining`;
}
const units = (bytes: number) => {
  if (bytes < 1024) return `${bytes.toLocaleString()} B`;
  const [divisor, unit] = bytes < 1024 ** 2 ? [1024, "KiB"] as const : [1024 ** 2, "MiB"] as const;
  return `${(bytes / divisor).toLocaleString(undefined, { maximumFractionDigits: 1 })} ${unit}`;
};

export function Indexing({ initial }: { initial: IndexJob }) {
  const [job, setJob] = useState(initial);
  const [settings, setSettings] = useState(initial.settings);
  const [error, setError] = useState("");
  const [pending, setPending] = useState(false);
  const [remaining, setRemaining] = useState<string | null>(null);
  const router = useRouter();
  const samples = useRef<{ stage: string; points: { at: number; done: number }[] }>({ stage: "", points: [] });
  const watched = useRef(initial.status === "queued" || initial.status === "running");
  const id = initial.id;
  const active = job.status === "queued" || job.status === "running";
  const complete = job.status === "complete";
  const recover = job.status === "paused" || job.status === "failed";
  const [stage, explanation] = phases[job.stage];
  const heading = complete ? job.refresh ? "Your atlas is up to date." : "Your atlas is ready."
    : job.status === "failed" ? "Indexing needs attention." : job.status === "paused" ? "Indexing paused."
      : job.status === "cancelled" ? "Indexing cancelled." : job.refresh ? "Updating project knowledge." : "Understanding your project.";

  useEffect(() => {
    if (!active) return;
    let stopped = false;
    let timer: ReturnType<typeof setTimeout>;
    async function update() {
      try {
        const next = await request<IndexJob>({ action: "index-status", job: id });
        if (!stopped) {
          const series = samples.current, at = Date.now();
          if (series.stage !== next.stage) { series.stage = next.stage; series.points = []; }
          series.points.push({ at, done: next.stage === "publication" ? next.published : next.processed });
          series.points = series.points.filter(point => point.at > at - 60_000);
          const publication = next.stage === "publication" && !next.refresh;
          setRemaining(next.stage === "analysis" || publication ? estimate(series.points, publication ? next.indexed : next.discovered) : null);
          setJob(next); setError("");
        }
      } catch (error) {
        if (!stopped) setError((error as Error).message);
      } finally {
        if (!stopped) timer = setTimeout(update, 850);
      }
    }
    timer = setTimeout(update, 500);
    return () => { stopped = true; clearTimeout(timer); };
  }, [id, active]);

  // Someone who watched a new project finish goes straight to it; a page opened after completion waits for a choice.
  useEffect(() => {
    if (job.status === "complete" && job.workspace && !job.refresh && watched.current) router.replace(hrefFor(job.workspace));
  }, [job.status, job.workspace, job.refresh, router]);

  async function control(operation: "pause" | "resume" | "cancel") {
    setError(""); setPending(true);
    try {
      setJob(await request<IndexJob>({ action: "index-control", job: id, operation,
        ...(operation === "resume" ? { settings: cleanedIndexOptions(settings) } : {}) }));
    } catch (error) { setError((error as Error).message); }
    finally { setPending(false); }
  }
  const status = job.status === "queued" ? job.workerOnline ? "Waiting for an indexing slot" : "Waiting for the local indexing service"
    : job.status === "running" ? stage : complete ? "Snapshot published"
      : job.status === "paused" ? "Checkpoint saved" : job.status === "failed" ? stage : "Job stopped";
  const publishing = job.status === "running" && job.stage === "publication" && !job.refresh && job.indexed > 0;
  const determinate = job.status === "running" && ((job.stage === "analysis" && job.discovered > 0) || publishing);
  const [done, total] = publishing ? [job.published, job.indexed] : [job.processed, job.discovered];
  const elapsed = job.startedAt ? Math.max(0, Math.round(((job.finishedAt ?? job.updatedAt) - job.startedAt) / 1000)) : 0;
  const back = hrefFor(job.workspace ?? undefined, "overview", undefined, job.team);

  return <main className="index-screen" data-running={job.status === "running"} data-status={job.status}>
    <header className="index-header"><Link href={back} aria-label="Sembrel workspace"><Lockup height={19} /></Link>
      <Link className="text-button" href={back}><ArrowLeft size={14} /> Workspace</Link></header>
    <div className="index-body">
      <div className="index-emblem"><Logo size={88} className="index-mark" animatedFaces /></div>
      <p className="index-project project-appearance-preview"><ProjectIcon project={job.project ?? undefined} />{job.project ? projectName(job.project) : job.name}</p>
      <h1>{heading}</h1>
      <p className="index-lede">{complete ? "Explore the structure Sembrel found, or connect a coding agent to turn source evidence into product knowledge."
        : job.status === "paused" ? "You can resume from the saved work. Sembrel checks for changed files first."
          : job.status === "cancelled" ? "No partial project was published. You can open the folder again from your workspace."
            : job.status === "failed" ? "No partial project was published. Review the details and retry when ready."
              : job.refresh ? "Your last published atlas remains available while Sembrel prepares the update."
                : "Sembrel is building a source-backed model of your software. You can leave this page and come back at any time."}</p>
      <section className="index-progress" aria-label="Indexing progress">
        <div className="index-stage" role="status">{complete && <CircleCheck size={16} />}{status}</div>
        {active && <progress aria-label={status} max={determinate ? total : 1} value={determinate ? done : undefined} />}
        <p className="index-stage-detail">{job.status === "running" ? explanation : job.status === "queued" && !job.workerOnline
          ? <>Start with <code>npm run local</code> or add <code>npm run index:local</code> beside your existing Sembrel server.</>
          : complete ? `${job.indexed.toLocaleString()} files · ${job.concepts.toLocaleString()} concepts · ${job.relationships.toLocaleString()} relationships` : null}</p>
        {complete && job.semantic && <p className="index-stage-detail">{job.semantic.status === "ready" ? "Semantic retrieval is ready."
          : `Semantic retrieval is preparing in the background${job.semantic.total ? ` (${job.semantic.done.toLocaleString()} of ${job.semantic.total.toLocaleString()} concepts)` : ""}. You can explore now.`}</p>}
        {determinate && <p className="index-progress-count"><span>{done.toLocaleString()} of {total.toLocaleString()} files {publishing ? "published" : "processed"}</span>
          <span>{remaining ?? (publishing ? "" : units(job.processedBytes))}</span></p>}
        {job.status === "running" && job.stage === "discovery" && job.discovered > 0 &&
          <p className="index-progress-count"><span>{job.discovered.toLocaleString()} source files found so far</span><span>{units(job.bytes)}</span></p>}
        {job.error && <p className="error" role="alert">{job.error}</p>}
        {error && <p className="error" role="alert">{error}</p>}
      </section>
      <div className="index-controls">
        {complete && job.workspace && <><Link className="button primary" href={hrefFor(job.workspace)}>Explore the atlas <ArrowRight size={15} /></Link>
          <Link className="button" href={hrefFor(job.workspace, "integrations")}>Connect an agent</Link></>}
        {active && <><button className="button" disabled={pending || job.requested !== null} onClick={() => void control("pause")}><Pause size={14} /> Pause</button>
          <Link href={back} className="button">Continue in background</Link></>}
        {recover && <button className="button primary" disabled={pending} onClick={() => void control("resume")}><Play size={14} />{job.status === "failed" ? "Retry indexing" : "Resume indexing"}</button>}
        {(active || recover) && <button className="text-button" disabled={pending || job.requested === "cancel"} onClick={() => void control("cancel")}>Cancel indexing</button>}
        {job.status === "cancelled" && <Link className="button" href={back}>Return to workspace</Link>}
      </div>
      {job.requested && <p className="muted" role="status">{job.requested === "pause" ? "Pausing" : "Cancelling"} at the next checkpoint…</p>}
      <details className="index-details">
        <summary>Indexing details <ChevronDown size={14} /></summary>
        <ol className="index-phases">{stageNames.map((key, index) => <li key={key} aria-current={key === job.stage && !complete ? "step" : undefined}
          data-done={complete || index < stageNames.indexOf(job.stage) ? "" : undefined}>
          <span aria-hidden="true" />{phases[key][0]}</li>)}</ol>
        <dl><dt>Discovered</dt><dd>{job.discovered.toLocaleString()} candidates</dd>
          <dt>Excluded</dt><dd>{job.excluded.toLocaleString()} files or directories</dd>
          <dt>Source size</dt><dd>{units(job.bytes)}</dd>
          <dt>Concepts extracted</dt><dd>{job.concepts.toLocaleString()}</dd>
          <dt>Relationships mapped</dt><dd>{job.relationships.toLocaleString()}</dd>
          <dt>Processed</dt><dd>{job.processed.toLocaleString()} files · {units(job.processedBytes)}</dd>
          <dt>Elapsed</dt><dd>{elapsed < 60 ? `${elapsed}s` : `${Math.floor(elapsed / 60)}m ${elapsed % 60}s`}</dd></dl>
      </details>
      {recover && <details className="index-details"><summary>Adjust scope and budget <ChevronDown size={14} /></summary>
        <IndexOptions value={settings} onChange={setSettings} disabled={pending} /></details>}
    </div>
    <footer className="index-footer"><span>Structural indexing</span><span>Runs on this machine</span></footer>
  </main>;
}
