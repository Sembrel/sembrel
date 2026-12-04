import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { ArrowUpRight } from "lucide-react";
import type { Linear, LinearIssue, issueKnowledge, linearConnection } from "../core/linear.ts";
import type { Team } from "../core/accounts.ts";
import type { WorkspaceData } from "../core/model.ts";
import type { TaskContext } from "../core/task-context.ts";
import { Dialog, Empty, hrefFor } from "./ui.tsx";
import type { Request } from "./evidence.tsx";

export interface LinearData {
  connection: ReturnType<typeof linearConnection> | null;
  issues: LinearIssue[];
}
type Projects = Awaited<ReturnType<Linear["projects"]>>;
type Issues = Awaited<ReturnType<Linear["issues"]>>;

export function LinearView({ team, data, linear, request, github }: {
  team: Team; data: WorkspaceData | null; linear: LinearData; request: Request; github?: string;
}) {
  const router = useRouter();
  const admin = team.role === "owner" || team.role === "admin";
  const canEdit = team.role !== "viewer";
  const [projects, setProjects] = useState<Projects>();
  const [project, setProject] = useState("");
  const [found, setFound] = useState<Issues>();
  const [selected, setSelected] = useState("");
  const [context, setContext] = useState<{ issue: string; result: TaskContext }>();
  const [knowledge, setKnowledge] = useState<{ issue: string; result: ReturnType<typeof issueKnowledge> }>();
  const [disconnect, setDisconnect] = useState(false);
  const [unshare, setUnshare] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);
  const issue = linear.issues.find(item => item.id === selected) ?? linear.issues[0];
  const workspace = data?.workspace.id;
  const linked = issue && knowledge?.issue === issue.id ? knowledge.result : null;
  const task = issue && context?.issue === issue.id ? context.result : null;
  async function perform(operation: () => Promise<void>) {
    setBusy(true); setError(""); setNotice("");
    try { await operation(); } catch (failure) { setError((failure as Error).message); }
    finally { setBusy(false); }
  }
  const loadKnowledge = async (issueId: string) => {
    if (workspace) setKnowledge({ issue: issueId, result: await request({ action: "linear-knowledge", workspace, issue: issueId }) });
  };
  return <>
    <div className="title-block"><h1>Linear</h1>
      <p>Bring selected issues into Sembrel to connect requested behavior with the knowledge and changes behind it.</p></div>
    {error && <p className="error message" role="alert">{error}</p>}
    {notice && <p className="notice message" role="status">{notice}</p>}
    <div className="settings-grid">
      <section className="rail-card settings-card"><h2>Shared issues</h2>
        {!issue ? <Empty title="No issues shared">An administrator can select issues from a connected Linear project.</Empty> : <>
          <label>Issue<select value={issue.id} onChange={event => {
            setSelected(event.target.value);
            void perform(() => loadKnowledge(event.target.value));
          }}>{linear.issues.map(item => <option key={item.id} value={item.id}>{item.identifier} · {item.title}</option>)}</select></label>
          <div className="section-heading linear-heading"><h3>{issue.title}</h3><a href={issue.url} target="_blank" rel="noreferrer" className="text-button">
            {issue.identifier} <ArrowUpRight size={13} /></a></div>
          <p className="section-meta">{issue.project ?? "No project"} · {issue.state} · Linear updated {issue.updatedAt.slice(0, 10)}</p>
          <details className="linear-description" open><summary>Description from Linear</summary><p>{issue.description || "No description."}</p></details>
          <div className="action-row">
            {workspace && <button className="button primary" disabled={busy} onClick={() => void perform(async () =>
              setContext({ issue: issue.id, result: await request({ action: "linear-context", workspace, issue: issue.id }) }))}>Find relevant context</button>}
            {workspace && <button className="button" disabled={busy} onClick={() => void perform(() => loadKnowledge(issue.id))}>Load links and changes</button>}
            {admin && <button className="button" disabled={busy} onClick={() => void perform(async () => {
              await request({ action: "linear-save", team: team.id, issue: issue.id }); router.refresh(); setNotice("Issue refreshed.");
            })}>Refresh issue</button>}
            {admin && <button className="text-button" disabled={busy} onClick={() => setUnshare(true)}>Unshare…</button>}
          </div>
          {!workspace && <p className="section-note">Select a Sembrel repository to link knowledge or retrieve context.</p>}
          {workspace && task && <section className="detail-section"><h3>Relevant context · {data?.workspace.name}</h3>
            {[...task.requirements, ...task.decisions, ...task.entities].map(item => <div className="impact-line" key={item.id}>
              <Link href={hrefFor(workspace, item.type, item.id)}>{item.name}</Link> <small>{item.basis}</small>
              {item.expected && <p>{item.expected}</p>}</div>)}
            {!task.entities.length && !task.requirements.length && !task.decisions.length && <p>No relevant model entries returned.</p>}
          </section>}
          {workspace && linked && <section className="detail-section"><h3>Links and implementation changes</h3>
            {!linked.entities.length && !linked.changes.length && <p>No links or matching merged pull requests yet.</p>}
            {linked.entities.map(entity => <div key={entity.id} className="impact-line">
              <Link href={hrefFor(workspace, entity.kind, entity.id)}>{entity.name}</Link>
              {canEdit && <button className="text-button" disabled={busy} onClick={() => void perform(async () => {
                await request({ action: "linear-link", workspace, issue: issue.id, entity: entity.id, remove: true });
                await loadKnowledge(issue.id);
              })}>Remove link</button>}
              {entity.warning && <p className="signal-text">Possible discrepancy: {entity.warning}</p>}
            </div>)}
            {linked.changes.map(change => <p className="impact-line" key={`${change.kind}:${change.reference}`}>
              {github && change.kind === "pull" ? <a href={`https://github.com/${github}/pull/${change.reference}`} target="_blank" rel="noreferrer">PR #{change.reference}</a> :
                change.reference} · {change.summary}</p>)}
          </section>}
          {workspace && canEdit && <details className="linear-description"><summary>Link or propose knowledge</summary>
            <form className="dialog-form" onSubmit={event => {
              event.preventDefault();
              const form = event.currentTarget;
              const fields = new FormData(form);
              void perform(async () => {
                await request({ action: "linear-link", workspace, issue: issue.id, entity: fields.get("entity") });
                await loadKnowledge(issue.id); form.reset();
              });
            }}><label>Existing entity<select name="entity" required defaultValue=""><option value="" disabled>Select an entity</option>
              {data?.entities.map(entity => <option key={entity.id} value={entity.id}>{entity.name}</option>)}</select></label>
              <button className="button" disabled={busy}>Link issue</button>
            </form>
            {issue.description && <form className="dialog-form" key={issue.id} onSubmit={event => {
              event.preventDefault();
              const form = event.currentTarget;
              const fields = new FormData(form);
              void perform(async () => {
                await request({ action: "linear-propose", workspace, issue: issue.id, name: fields.get("name"), excerpt: fields.get("excerpt") });
                form.reset(); setNotice("Requirement proposed. Review it in Changes.");
              });
            }}><label>Requirement name<input required name="name" maxLength={120} /></label>
              <label>Exact excerpt from the issue<textarea required name="excerpt" minLength={8} maxLength={4000} rows={3} /></label>
              <button className="button" disabled={busy}>Propose requirement</button>
              <Link href={hrefFor(workspace, "changes")} className="text-button">Open Changes</Link>
            </form>}
          </details>}
        </>}
      </section>
      <aside className="rail-card settings-card">
        <h2>Connection</h2>
        <p>{linear.connection?.organization ?? "No workspace connected"}</p>
        {admin && <>
          <details open={!linear.connection}><summary>{linear.connection ? "Replace key" : "Connect Linear"}</summary>
            <form className="dialog-form" onSubmit={event => {
              event.preventDefault();
              const form = event.currentTarget;
              void perform(async () => {
                await request({ action: "linear-connect", team: team.id, key: new FormData(form).get("key") });
                form.reset(); setProjects(undefined); setFound(undefined); setProject(""); router.refresh();
              });
            }}><p>Use a Linear API key restricted to read access and the teams you want to share. Sembrel encrypts the key on this installation.</p>
              <label>Read-only API key<input name="key" type="password" autoComplete="off" required minLength={16} maxLength={512} /></label>
              <button className="button" disabled={busy}>{linear.connection ? "Replace key" : "Connect"}</button>
            </form>
          </details>
          {linear.connection && <>
            <div className="action-row">
              <button className="button" disabled={busy} onClick={() => void perform(async () => {
                setProjects(await request({ action: "linear-projects", team: team.id })); setFound(undefined); setProject("");
              })}>Browse projects</button>
              <button className="text-button" onClick={() => setDisconnect(true)}>Disconnect…</button>
            </div>
            {projects && <>
              <label>Project<select value={project} onChange={event => {
                const picked = event.target.value;
                setProject(picked); setFound(undefined);
                if (picked) void perform(async () => setFound(await request({ action: "linear-issues", team: team.id, project: picked })));
              }}><option value="">Select project</option>{projects.nodes.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}</select></label>
              {projects.pageInfo.hasNextPage && <button className="text-button" disabled={busy} onClick={() => void perform(async () => {
                const next = await request<Projects>({ action: "linear-projects", team: team.id, cursor: projects.pageInfo.endCursor });
                setProjects({ ...next, nodes: [...projects.nodes, ...next.nodes] });
              })}>More projects</button>}
              <ul className="maintenance-list">{found?.nodes.map(item => <li key={item.id}><strong>{item.identifier} · {item.title}</strong>
                <button className="text-button" disabled={busy} onClick={() => void perform(async () => {
                  await request({ action: "linear-save", team: team.id, issue: item.id }); setSelected(item.id); router.refresh();
                  setNotice("Issue shared with this Sembrel workspace.");
                })}>Share issue</button></li>)}</ul>
              {found?.pageInfo.hasNextPage && <button className="text-button" disabled={busy} onClick={() => void perform(async () => {
                const next = await request<Issues>({ action: "linear-issues", team: team.id, project, cursor: found.pageInfo.endCursor });
                setFound({ ...next, nodes: [...found.nodes, ...next.nodes] });
              })}>More issues</button>}
            </>}
          </>}
        </>}
      </aside>
    </div>
    {unshare && issue && <Dialog title={`Unshare ${issue.identifier}?`} onClose={() => { if (!busy) setUnshare(false); }}>
      <div className="dialog-form"><p>Remove the saved issue and its links from this workspace. Existing knowledge and review history stay in Sembrel.</p>
        {error && <p className="error" role="alert">{error}</p>}
        <button className="button destructive" disabled={busy} onClick={() => void perform(async () => {
          await request({ action: "linear-unshare", team: team.id, issue: issue.id }); setUnshare(false); setSelected("");
          setKnowledge(undefined); setContext(undefined); setNotice("Issue unshared."); router.refresh();
        })}>Unshare issue</button></div>
    </Dialog>}
    {disconnect && <Dialog title="Disconnect Linear?" onClose={() => { if (!busy) setDisconnect(false); }}>
      <div className="dialog-form"><p>This removes the saved key, issue copies, and issue links. Reviewed knowledge and its attribution stay in Sembrel. Revoke the key in Linear if it is no longer needed.</p>
        {error && <p className="error" role="alert">{error}</p>}
        <button className="button destructive" disabled={busy} onClick={() => void perform(async () => {
          await request({ action: "linear-disconnect", team: team.id }); setDisconnect(false); setProjects(undefined);
          setFound(undefined); setKnowledge(undefined); setContext(undefined); router.refresh();
        })}>Disconnect Linear</button></div>
    </Dialog>}
  </>;
}
