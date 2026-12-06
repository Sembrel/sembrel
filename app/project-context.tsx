"use client";

import { useEffect, useState } from "react";
import type { ProjectBriefing } from "../core/briefing.ts";
import type { HandoffData, HandoffRecord, HandoffStatus, SessionEvent, SessionFreshness, SessionRecord } from "../core/sessions.ts";
import { request } from "./request.ts";
import { CopyButton } from "./ui.tsx";
import { BoneText, Skeleton, SkeletonRows } from "./loading-ui.tsx";

type SessionList = { sessions: SessionRecord[]; handoffs: (Pick<HandoffRecord, "id" | "sessionId" | "status" | "version" | "updatedAt"> & { title: string })[] };
type Handoff = HandoffRecord & { freshness: SessionFreshness };
const labels: Partial<Record<keyof HandoffData, string>> = {
  investigated: "Investigated", discoveries: "Discoveries", implemented: "Implemented", decisions: "Decisions and constraints",
  attempted: "Approaches tried", remaining: "Remaining work", tests: "Verification", uncertainties: "Uncertainties", nextActions: "Next actions",
};

export function ProjectContext({ workspace, canWrite, canAdmin }: { workspace: string; canWrite: boolean; canAdmin: boolean }) {
  const [budget, setBudget] = useState("compact");
  const [briefing, setBriefing] = useState<ProjectBriefing>();
  const [list, setList] = useState<SessionList>();
  const [offset, setOffset] = useState(0);
  const [sessionId, setSessionId] = useState("");
  const [beforeId, setBeforeId] = useState<number>();
  const [sessionDetail, setSessionDetail] = useState<{ events: SessionEvent[]; freshness: SessionFreshness }>();
  const [selected, setSelected] = useState("");
  const [handoff, setHandoff] = useState<Handoff>();
  const [revision, setRevision] = useState(0);
  const [pending, setPending] = useState(false);
  const [deleteId, setDeleteId] = useState("");
  const [error, setError] = useState("");

  useEffect(() => {
    const controller = new AbortController();
    request<ProjectBriefing>({ action: "project-briefing", workspace, budget }, controller.signal)
      .then(setBriefing).catch(error => { if (!controller.signal.aborted) setError(error.message); });
    return () => controller.abort();
  }, [workspace, budget, revision]);

  useEffect(() => {
    const controller = new AbortController();
    request<SessionList>({ action: "session-context", workspace, query: { offset } }, controller.signal)
      .then(setList).catch(error => { if (!controller.signal.aborted) setError(error.message); });
    return () => controller.abort();
  }, [workspace, offset, revision]);

  useEffect(() => {
    if (!selected) return;
    const controller = new AbortController();
    request<{ handoff: Handoff }>({ action: "session-context", workspace, query: { handoffId: selected } }, controller.signal)
      .then(result => setHandoff(result.handoff)).catch(error => { if (!controller.signal.aborted) setError(error.message); });
    return () => controller.abort();
  }, [workspace, selected, revision]);

  useEffect(() => {
    if (!sessionId) return;
    const controller = new AbortController();
    request<{ events: SessionEvent[]; freshness: SessionFreshness }>({ action: "session-context", workspace, query: { sessionId, beforeId } }, controller.signal)
      .then(setSessionDetail).catch(error => { if (!controller.signal.aborted) setError(error.message); });
    return () => controller.abort();
  }, [workspace, sessionId, beforeId, revision]);

  async function mutate(body: Record<string, unknown>) {
    setPending(true);
    setError("");
    try {
      await request({ ...body, workspace });
      if (body.action === "session-delete") {
        if (sessionId === body.id) { setSessionId(""); setSessionDetail(undefined); }
        if (handoff?.sessionId === body.id) { setSelected(""); setHandoff(undefined); }
        setDeleteId("");
        setOffset(0);
      }
      if (body.action === "handoff-delete") { setSelected(""); setHandoff(undefined); setDeleteId(""); }
      setRevision(value => value + 1);
    } catch (error) { setError(error instanceof Error ? error.message : "The change could not be saved."); }
    finally { setPending(false); }
  }

  const selectStatus = (status: HandoffStatus) => handoff && mutate({ action: "handoff-status", id: handoff.id, version: handoff.version, status });

  return <div className="project-context">
    <div className="title-block"><h1>Project context</h1><p>Orient a new agent or pick up work another session left unfinished.</p></div>
    {error && <p className="error message" role="alert">{error}</p>}
    <section aria-labelledby="project-briefing">
      <div className="context-toolbar"><h2 id="project-briefing">Project briefing</h2>
        <div className="list-controls">
          <select aria-label="Briefing depth" value={budget} onChange={event => { setBriefing(undefined); setBudget(event.target.value); }}>
            <option value="compact">Compact</option><option value="standard">Standard</option><option value="expanded">Expanded</option>
          </select>
          {briefing && <CopyButton value={JSON.stringify(briefing, null, 2)} label="Copy briefing" />}
        </div>
      </div>
      {briefing ? <>
        <p className="page-meta">About {briefing.budget.estimatedTokens} tokens · estimated from the serialized JSON response</p>
        <div className="context-sections">
          {briefing.sections.map(section => <details key={section.id} open={section === briefing.sections[0]}>
            <summary>{section.title}</summary>
            <ul>{section.items.map(item => <li key={item.id}>
              <strong>{item.title}</strong>
              {item.status === "potentially-stale" && <span className="warn"> · Potentially stale</span>}
              {[item.description, item.expected, item.observed, item.summary].filter(Boolean).map((value, index) => <p key={index}>{value}</p>)}
              {item.sources?.map(source => <code key={`${source.path}:${source.line}`}>{source.path}:{source.line} </code>)}
            </li>)}</ul>
          </details>)}
        </div>
      </> : !error && <Skeleton label="Loading briefing" className="section-skeleton"><BoneText lines={4} />
        <SkeletonRows rows={3} meta={false} /></Skeleton>}
    </section>
    <section aria-labelledby="recent-sessions">
      <div className="context-toolbar"><h2 id="recent-sessions">Sessions and handoffs</h2>
        <button type="button" className="button" onClick={() => { setError(""); setRevision(value => value + 1); }}>Refresh</button>
      </div>
      <p className="context-description">Agents can save progress through MCP. Verify their claims against current source before continuing.</p>
      {list ? <>
        {!list.sessions.length && !list.handoffs.length && <p>No sessions or handoffs on this page.</p>}
        {list.sessions.length > 0 && <ul className="context-sections">
          {list.sessions.map(session => <li key={session.id}>
            <strong>{session.title}</strong> <span className="page-meta">{session.status}</span>
            <p>{session.objective}</p>
            <button type="button" className="button" aria-pressed={sessionId === session.id} onClick={() => {
              if (sessionId === session.id) { setSessionId(""); setSessionDetail(undefined); }
              else { setSessionDetail(undefined); setBeforeId(undefined); setSessionId(session.id); }
            }}>View findings</button>
            {sessionId === session.id && sessionDetail && <div>
              {sessionDetail.freshness.staleRefCount > 0 && <p className="warn">Some cited source changed; recheck these findings.</p>}
              {sessionDetail.events.length ? <ul>{sessionDetail.events.map(event => <li key={event.id}>
                <strong>{event.kind}</strong><p>{event.content}</p>
                {event.sourceRefs.map(ref => <code key={ref.path}>{ref.path} </code>)}
              </li>)}</ul> : <p>No findings on this page.</p>}
              {beforeId && <button type="button" className="button" onClick={() => setBeforeId(undefined)}>Latest findings</button>}
              {sessionDetail.events.length === 5 && <button type="button" className="button"
                onClick={() => setBeforeId(sessionDetail.events.at(-1)?.id)}>Older findings</button>}
            </div>}
            {canAdmin && (deleteId === session.id ? <div className="context-toolbar">
              <span>Delete this session, including its findings and handoffs?</span>
              <button type="button" className="button" disabled={pending} onClick={() => void mutate({ action: "session-delete", id: session.id })}>Delete permanently</button>
              <button type="button" className="button" onClick={() => setDeleteId("")}>Cancel</button>
            </div> : <button type="button" className="button" onClick={() => setDeleteId(session.id)}>Delete session</button>)}
          </li>)}
        </ul>}
        {list.handoffs.length > 0 && <ul className="context-sections">
          {list.handoffs.map(item => <li key={item.id}>
            <button type="button" className="button" aria-pressed={selected === item.id}
              onClick={() => { if (selected !== item.id) { setHandoff(undefined); setSelected(item.id); } }}>Open handoff: {item.title}</button>
            <span className="page-meta">{item.status} · {item.updatedAt.slice(0, 10)}</span>
          </li>)}
        </ul>}
        <div className="context-toolbar">
          <button type="button" className="button" disabled={!offset} onClick={() => setOffset(value => value - 5)}>Previous</button>
          <button type="button" className="button" disabled={list.sessions.length < 5 && list.handoffs.length < 5} onClick={() => setOffset(value => value + 5)}>Next</button>
        </div>
      </> : !error && <Skeleton label="Loading sessions"><SkeletonRows rows={3} /></Skeleton>}
    </section>
    {handoff && <section aria-labelledby="handoff-detail">
      <div className="context-toolbar"><h2 id="handoff-detail">Handoff detail</h2><CopyButton value={JSON.stringify(handoff, null, 2)} label="Copy handoff" /></div>
      <p><strong>{handoff.data.objective}</strong> · {handoff.status}</p>
      <p>{handoff.data.progress}</p>
      <p className="context-description">Agent-reported context, not approved project knowledge.</p>
      {!handoff.sourceRefs.length && <p className="context-description">No indexed source references were attached.</p>}
      {handoff.freshness.snapshotChanged && <p className="warn" role="status">The indexed snapshot changed after this handoff.</p>}
      {handoff.freshness.staleRefs.length > 0 && <ul>{handoff.freshness.staleRefs.map(ref => <li key={ref.path}><code>{ref.path}</code> · potentially stale</li>)}</ul>}
      {Object.entries(labels).map(([key, label]) => {
        const items = handoff.data[key as keyof HandoffData];
        return Array.isArray(items) && items.length > 0 && <div key={key}><h3>{label}</h3><ul>{items.map((item, index) => <li key={index}>{item}</li>)}</ul></div>;
      })}
      {handoff.sourceRefs.length > 0 && <div><h3>Indexed source references</h3><ul>{handoff.sourceRefs.map(source => <li key={source.path}><code>{source.path}</code></li>)}</ul></div>}
      {canAdmin && (deleteId === handoff.id ? <div className="context-toolbar">
        <span>Delete this handoff and its history?</span>
        <button type="button" className="button" disabled={pending} onClick={() => void mutate({ action: "handoff-delete", id: handoff.id })}>Delete permanently</button>
        <button type="button" className="button" onClick={() => setDeleteId("")}>Cancel</button>
      </div> : <button type="button" className="button" onClick={() => setDeleteId(handoff.id)}>Delete handoff</button>)}
      {canWrite && <div className="context-toolbar">
        {handoff.status === "open" && <button type="button" className="button" disabled={pending} onClick={() => void selectStatus("resumed")}>Mark resumed</button>}
        {(handoff.status === "open" || handoff.status === "resumed") && <button type="button" className="button" disabled={pending} onClick={() => void selectStatus("completed")}>Mark completed</button>}
        {handoff.status !== "archived" && <button type="button" className="button" disabled={pending} onClick={() => void selectStatus("archived")}>Archive handoff</button>}
      </div>}
    </section>}
  </div>;
}
