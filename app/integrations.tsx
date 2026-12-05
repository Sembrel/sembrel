"use client";

import { Check, FileText, KeyRound, Terminal } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import type { Role } from "../core/accounts.ts";
import { agentInstructions, agentTargets } from "../core/agent-instructions.ts";
import type { AgentTarget } from "../core/agent-instructions.ts";
import type { RemoteCredential } from "../core/mcp-access.ts";
import type { Workspace } from "../core/model.ts";
import type { Request } from "./evidence.tsx";
import { CopyButton, dateLabel, Dialog } from "./ui.tsx";
import { ConnectionResult, LocalAgents } from "./local-agents.tsx";
import type { McpDiagnostic } from "../core/mcp-diagnostics.ts";
import { AgentIdentity } from "./agent-identity.tsx";

type Client = "claude" | "codex" | "cursor";
type Transport = "stdio" | "remote";
const clients: { id: Client; label: string }[] = [{ id: "claude", label: "Claude Code" }, { id: "codex", label: "Codex" }, { id: "cursor", label: "Cursor" }];

const readTools = ["get_server_info", "get_project_briefing", "get_session_context", "get_task_context", "expand_context", "search_knowledge", "get_coverage", "get_feature", "get_system", "get_requirements",
  "get_decisions", "get_dependencies", "get_related_files", "get_change_impact", "get_product_overview", "get_knowledge_gaps", "get_verification"];
const proposeTools = ["manage_session", "record_work", "propose_entity", "record_decision", "propose_link", "report_discrepancy", "propose_knowledge_update",
  "propose_interpretation", "refresh_evidence", "start_enrichment", "report_test_results"];


export function Integrations({ workspace, config, request, remoteUrl, credentials, asOf, mode, role, firstContext }: {
  workspace: Workspace; config: { script: string; database: string }; request: Request;
  remoteUrl: string | null; credentials: RemoteCredential[]; asOf: number; mode: "local" | "hosted"; role: Role;
  firstContext: boolean;
}) {
  const [client, setClient] = useState<Client>("claude");
  const [transport, setTransport] = useState<Transport>(mode === "local" ? "stdio" : "remote");
  const [propose, setPropose] = useState(false);
  const [result, setResult] = useState<McpDiagnostic | null>(null);
  const [testing, setTesting] = useState(false);
  const [error, setError] = useState("");
  const [focus, setFocus] = useState("");
  const args = [config.script, "mcp", "--workspace", workspace.id, "--db", config.database, ...(propose ? [] : ["--read-only"])];
  const command = args.map(value => /[^a-zA-Z0-9./:_-]/.test(value)
    ? (/^[A-Za-z]:[\\/]/.test(value) ? `"${value.replaceAll("\\", "/")}"` : `'${value.replaceAll("'", "'\\''")}'`) : value).join(" ");
  const url = remoteUrl ?? "https://your-host.example/api/mcp";
  const snippet = transport === "stdio"
    ? client === "cursor" ? JSON.stringify({ mcpServers: { sembrel: { command: "node", args } } }, null, 2)
      : `${client === "claude" ? "claude mcp add --transport stdio --scope local sembrel" : "codex mcp add sembrel"} -- node ${command}`
    : client === "cursor" ? JSON.stringify({ mcpServers: { sembrel: { url, headers: { Authorization: "Bearer PASTE_TOKEN_HERE" } } } }, null, 2)
      : client === "claude" ? `claude mcp add --transport http sembrel ${url} --header "Authorization: Bearer $SEMBREL_MCP_TOKEN"`
        : `codex mcp add sembrel --url ${url} --bearer-token-env-var SEMBREL_MCP_TOKEN`;
  const target: AgentTarget = client;
  const instructions = agentInstructions(target);
  const firstQuery = workspace.demo ? "Use Sembrel’s get_task_context to explain what must stay true when publishing a draft note." :
    "Use Sembrel’s get_task_context for a change to this repository. Start with “How does a user complete the main workflow, and what must stay true if I change it?”";
  const enrichment = `Use the Sembrel MCP server for this project. Call get_server_info to check enrichment access and follow its guidance if unavailable. If available, call get_product_overview and get_knowledge_gaps, then start_enrichment with this focus: ${
    JSON.stringify(focus.trim() || "The main user-facing workflow")}. Work one area at a time. Inspect only the relevant indexed paths and tests. ` +
    "Propose a small batch of product capabilities, rules, journey steps, or constraints with precise source citations. Label inferences; do not invent intent or historical rationale. Link proposals to existing implementation where evidence supports it. Do not change the project or approve proposals. Summarize gaps and the next area so the developer can resume.";
  return <>
    <div className="title-block"><h1>Agents</h1>
      <p>Connect a coding agent over MCP, then install short instructions so it consults Sembrel before changing behavior and records what it learns.</p></div>
    {mode === "local" && workspace.repo && (role === "admin" || role === "owner") &&
      <LocalAgents key={workspace.id} workspace={workspace} request={request} />}
    <ol className="setup-steps">
      <li className="rail-card settings-card"><div className="step-head"><span>1</span><h2>Add the MCP server</h2></div>
        <div className="toolbar-row">
          <div className="filters" aria-label="Client">{clients.map(item => <button key={item.id} aria-pressed={item.id === client}
            onClick={() => setClient(item.id)}>{item.label}</button>)}</div>
          <div className="filters" aria-label="Transport">
            {mode === "local" && <button aria-pressed={transport === "stdio"} onClick={() => setTransport("stdio")}>Local process</button>}
            <button aria-pressed={transport === "remote"} disabled={!remoteUrl} title={remoteUrl ? undefined : "Remote MCP is disabled on this installation"}
              onClick={() => setTransport("remote")}>Remote URL</button></div>
        </div>
        <label className="integration-permission"><input type="checkbox" checked={propose} disabled={transport === "remote"}
          onChange={event => { setPropose(event.target.checked); setResult(null); }} /> Allow proposals and work records</label>
        <p className="muted">{transport === "remote" ? "Remote permissions come from the credential you create in step 2."
          : propose ? "The agent can submit proposals and record work. People still review every proposal before it changes knowledge."
            : "Read-only: the agent can search knowledge, read evidence, and request task context."}</p>
        <div className="config-heading"><strong>{client === "cursor" ? `${transport === "stdio" ? "" : "Remote "}mcp.json entry` : "Terminal command"}</strong><CopyButton value={snippet} /></div>
        <pre>{snippet}</pre>
        {transport === "remote" && <p className="muted">{client === "cursor" ? "Replace the placeholder with your token and keep mcp.json out of version control."
          : "Export SEMBREL_MCP_TOKEN in the shell or secret store your agent starts from."}</p>}
        {transport === "stdio" && mode === "local" && <div className="diagnostic">
          <button className="button" disabled={testing} onClick={async () => {
            setTesting(true); setResult(null); setError("");
            try { setResult(await request<McpDiagnostic>({ action: "mcp-diagnostic", workspace: workspace.id, readOnly: !propose })); }
            catch (error) { setError((error as Error).message); } finally { setTesting(false); }
          }}><Check size={13} /> {testing ? "Connecting…" : "Test this configuration"}</button>
          {error && <p role="alert" className="error">{error}</p>}
          {result && <ConnectionResult result={result} />}
        </div>}
      </li>
      {transport === "remote" && <li><RemoteAccess workspace={workspace} request={request} url={remoteUrl} items={credentials} asOf={asOf} role={role} /></li>}
      <li className="rail-card settings-card"><div className="step-head"><span>{transport === "remote" ? 3 : 2}</span><h2>Install agent instructions</h2></div>
        <p>Add this to <code>{agentTargets[target].file}</code> in your project, or preview the marked section with <code>npm run sembrel -- agents install {target} /path/to/project</code>. To write it, repeat the command with <code>--approve</code> and the preview fingerprint.</p>
        <div className="config-heading"><AgentIdentity client={target} name={agentTargets[target].label}>
          <small><code>{agentTargets[target].file}</code></small>
        </AgentIdentity><CopyButton value={instructions} /></div>
        <pre className="instructions">{instructions}</pre>
      </li>
      <li className="rail-card settings-card"><div className="step-head"><span>{transport === "remote" ? 4 : 3}</span><h2>Retrieve your first context</h2></div>
        {firstContext ? <p role="status"><Check size={14} /> An MCP client has returned task context for this repository.</p> :
          <><p>Paste this into your agent after connecting. Reload this page when it returns relevant context.</p>
            <div className="config-heading"><strong>Suggested prompt</strong><CopyButton value={firstQuery} /></div><pre>{firstQuery}</pre></>}
      </li>
    </ol>
    {!workspace.demo && <section className="rail-card settings-card"><div className="rail-label"><FileText size={15} /><h2>Understand this project with your coding agent</h2></div>
      <p>Use an existing agent that can submit proposals. The task starts with one product area. Review proposed knowledge in Change review.</p>
      <label>Area or workflow<input value={focus} onChange={event => setFocus(event.target.value)} maxLength={200} placeholder="The main user-facing workflow" /></label>
      <div className="config-heading"><strong>Enrichment task</strong><CopyButton value={enrichment} /></div><pre className="instructions">{enrichment}</pre>
    </section>}
    <section className="rail-card settings-card"><div className="rail-label"><Terminal size={15} /><h2>Tools</h2></div>
      <div className="tool-grid"><div><h3>Read</h3><ul>{readTools.map(tool => <li key={tool}><code>{tool}</code></li>)}</ul></div>
        <div><h3>Propose <small>(reviewed by people)</small></h3><ul>{proposeTools.map(tool => <li key={tool}><code>{tool}</code></li>)}</ul></div></div>
      <Link className="text-button" href="/docs#agents">How agents should use Sembrel</Link></section>
  </>;
}

function RemoteAccess({ workspace, request, url, items, asOf, role }: {
  workspace: Workspace; request: Request; url: string | null; items: RemoteCredential[]; asOf: number; role: Role;
}) {
  const router = useRouter();
  const [creating, setCreating] = useState(false);
  const [token, setToken] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  function close() {
    if (!busy) { setCreating(false); setToken(""); setError(""); }
  }
  return <section className="rail-card settings-card remote-access">
    <div className="step-head"><span>2</span><h2>Create a credential</h2></div>
    <p>{url ? "Each credential works for this repository only, expires, and stops working if its creator leaves the workspace."
      : "Remote transport is off on this installation."}</p>
    {url && <div className="remote-endpoint"><code>{url}</code><button className="button primary" onClick={() => { setCreating(true); setError(""); }}><KeyRound size={13} /> Create credential</button></div>}
    {!creating && error && <p role="alert" className="error">{error}</p>}
    {items.length > 0 && <div className="remote-credentials">
      {items.map(item => <div key={item.id}><div><strong>{item.name} <span className="role-pill">{item.scope}</span></strong>
        <small>{item.revoked ? "Revoked" : item.expires <= asOf ? "Expired" : `Expires ${dateLabel(new Date(item.expires).toISOString())}`}
          {item.createdBy ? ` · by ${item.createdBy}` : ""}{item.lastUsed ? ` · used ${dateLabel(new Date(item.lastUsed).toISOString())}` : " · never used"}</small></div>
        {!item.revoked && item.expires > asOf && <button className="button" disabled={busy} onClick={async () => {
          setBusy(true); setError("");
          try { await request({ action: "revoke-mcp-credential", workspace: workspace.id, id: item.id }); router.refresh(); }
          catch (error) { setError((error as Error).message); }
          finally { setBusy(false); }
        }}>Revoke</button>}</div>)}
    </div>}
    {creating && <Dialog title={token ? "Copy your credential" : "Create an agent credential"} onClose={close}>
      {token ? <div className="dialog-form"><p>This is the only time Sembrel shows the token. Store it in your MCP client or secret manager.</p>
        <label>Bearer token<input readOnly value={token} onFocus={event => event.target.select()} /></label>
        <div className="dialog-actions"><CopyButton value={token} label="Copy token" /><button className="button primary" onClick={close}>Done</button></div></div>
      : <form className="dialog-form" onSubmit={async event => {
        event.preventDefault();
        const fields = new FormData(event.currentTarget);
        setBusy(true); setError("");
        try {
          const result = await request<{ token: string }>({ action: "issue-mcp-credential", workspace: workspace.id,
            name: fields.get("name"), days: Number(fields.get("days")), scope: fields.get("scope") });
          setToken(result.token); router.refresh();
        } catch (error) { setError((error as Error).message); }
        finally { setBusy(false); }
      }}><label>Name<input name="name" placeholder="e.g. Claude Code on laptop" maxLength={80} required data-autofocus /></label>
        <label>Permission<select name="scope" defaultValue="read"><option value="read">Read knowledge</option>
          {role !== "viewer" && <option value="propose">Read and submit proposals</option>}</select></label>
        <label>Expires after<select name="days" defaultValue="30"><option value="7">7 days</option><option value="30">30 days</option><option value="90">90 days</option></select></label>
        {error && <p role="alert" className="error">{error}</p>}
        <div className="dialog-actions"><button className="button primary" disabled={busy}>{busy ? "Creating…" : "Create credential"}</button></div>
      </form>}
    </Dialog>}
  </section>;
}
