"use client";

import { useState } from "react";
import { CornerDownRight, FileCode2 } from "lucide-react";
import type { taskContext } from "../core/task-context.ts";
import { KindIcon } from "./ui.tsx";

export type SampleBrief = Pick<ReturnType<typeof taskContext>, "requirements" | "decisions" | "files" | "budget"> & { task: string };

/** Live task context from the bundled sample. Every value shown is computed by the product, not illustrated. */
export function SampleReader({ briefs }: { briefs: SampleBrief[] }) {
  const [index, setIndex] = useState(0);
  const brief = briefs[index];
  return <figure className="specimen" aria-label="Task context from the Fieldnotes sample">
    <header><span className="specimen-dots" aria-hidden="true"><i /><i /><i /></span><code>get_task_context</code><span>Fieldnotes sample</span></header>
    <div className="specimen-tasks" role="tablist" aria-label="Choose a change">
      {briefs.map((item, i) => <button key={item.task} role="tab" aria-selected={i === index} onClick={() => setIndex(i)}>
        <CornerDownRight size={13} aria-hidden="true" />{item.task}</button>)}
    </div>
    <dl key={brief.task} role="tabpanel" aria-live="polite">
      {brief.requirements.slice(0, 1).map(item => <div key={item.id}><dt><KindIcon kind="requirement" size={14} /> Must stay true</dt>
        <dd><strong>{item.name}</strong>{item.expected && <p>{item.expected}</p>}<small className="specimen-state">{item.basis === "approved" ? "Approved by a person" : item.basis}</small></dd></div>)}
      {brief.decisions.slice(0, 1).map(item => <div key={item.id}><dt><KindIcon kind="decision" size={14} /> Because</dt><dd><strong>{item.name}</strong></dd></div>)}
      <div><dt><FileCode2 size={14} /> Where</dt><dd>{brief.files.length ? <ul>{brief.files.slice(0, 4).map(item =>
        <li key={`${item.path}:${item.line}`}><code>{item.path}<span>:{item.line}</span></code></li>)}</ul> : <span className="specimen-none">No matching files</span>}</dd></div>
    </dl>
    <figcaption><span>{brief.budget.used} of {brief.budget.tokens} tokens</span><span>Computed from the bundled repository when this page loaded</span></figcaption>
  </figure>;
}
