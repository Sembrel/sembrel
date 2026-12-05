"use client";

import { useEffect, useState } from "react";
import { Plug2 } from "lucide-react";
import type { AgentOperation, agentInventory, previewAgent } from "../core/local-agents.ts";
import type { AgentScope } from "../core/agent-scopes.ts";
import type { McpDiagnostic } from "../core/mcp-diagnostics.ts";
import type { Workspace } from "../core/model.ts";
import type { Request } from "./evidence.tsx";
import { Dialog } from "./ui.tsx";
import { KnowledgeActivity } from "./knowledge-activity.tsx";
import { AgentIdentity } from "./agent-identity.tsx";

type Inventory = ReturnType<typeof agentInventory>;
type Pending = { agent: Inventory[number]; operation: AgentOperation; preview: ReturnType<typeof previewAgent> };
const permission = (scope: AgentScope | null) => scope === "full" ? "Full access" : scope === "propose" ? "Read & contribute" : scope === "read" ? "Read-only" : "Disconnected";

function PermissionSelect({ label, scope, disabled, change }: { label: string; scope: AgentScope; disabled: boolean; change: (scope: AgentScope) => void }) {
  return <label className="integration-permission">{label}
    <select disabled={disabled} value={scope} onChange={event => change(event.target.value as AgentScope)}>
      <option value="read">Read-only</option><option value="propose">Read &amp; contribute</option><option value="full">Full access</option>
    </select>
  </label>;
}

export function ConnectionResult({ result }: { result: McpDiagnostic }) {
  const { info, retrievalVerified, elapsedMs, clientHint } = result;
  return <div className="connection-result" role="status">
    <p><strong>MCP server reachable</strong> · {elapsedMs} ms · Repository verified · {info.workspace.name}</p>
    <ul>
      <li>Effective permissions · {permission(info.scope)}</li>
      <li>Direct knowledge maintenance · {info.capabilities.directKnowledgeManagement ? "Available" : "Unavailable"}</li>
      <li>Knowledge retrieval · {retrievalVerified ? "Verified" : "Request failed"}</li>
      <li>Knowledge contributions · {info.capabilities.knowledgeContributions ? "Available" : "Unavailable"}</li>
      <li>Persistent session creation · {info.capabilities.sessionCreation ? "Available" : "Unavailable"}</li>
      <li>Session handoff creation · {info.capabilities.handoffCreation ? "Available" : "Unavailable"}</li>
    </ul>
    <p>Standalone MCP test. Coding client activity appears in the agent’s status after it connects and retrieves context.</p>
    {clientHint && <p>{clientHint}</p>}
  </div>;
}

export function LocalAgents({ workspace, request }: { workspace: Workspace; request: Request }) {
  const [agents, setAgents] = useState<Inventory>([]);
  const [scope, setScope] = useState<AgentScope>("read");
  const [duration, setDuration] = useState(60);
  const [editing, setEditing] = useState<{ client: Inventory[number]["client"]; scope: AgentScope } | null>(null);
  const [diagnostic, setDiagnostic] = useState<{ client: Inventory[number]["client"]; result: McpDiagnostic } | null>(null);
  const [pending, setPending] = useState<Pending | null>(null);
  const [working, setWorking] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const id = workspace.id;
  const agentLabel = (agent: Inventory[number]) => agent.client === "vscode" ? "GitHub Copilot in VS Code" : agent.name;
  useEffect(() => {
    let cancelled = false;
    request<Inventory>({ action: "local-agents", workspace: id }).then(
      result => { if (!cancelled) setAgents(result); },
      error => { if (!cancelled) setError((error as Error).message); },
    );
    return () => { cancelled = true; };
  }, [id, request]);

  async function run(action: () => Promise<void>) {
    setWorking(true); setError(""); setNotice(""); setDiagnostic(null);
    try { await action(); } catch (error) { setError((error as Error).message); }
    finally { setWorking(false); }
  }
  const preview = (agent: Inventory[number], operation: AgentOperation, nextScope = operation === "connect" ? scope : agent.scope) => void run(async () => {
    const detail = await request<Pending["preview"]>({ action: "agent-preview", workspace: id, client: agent.client, operation, readOnly: nextScope === "read", fullAccess: nextScope === "full" && (operation === "permissions" || operation === "connect") ? { durationMinutes: duration || null } : undefined });
    setPending({ agent, operation, preview: detail });
  });
  return <section className="rail-card settings-card">
    <div className="rail-label"><Plug2 size={16} /><h2>Connect a local coding agent</h2></div>
    <PermissionSelect label="Permissions for new connections" scope={scope} disabled={working} change={setScope} />
    <p><strong>Read-only</strong> gives agents project knowledge, briefings, task context, requirements, decisions, dependencies, verification, and existing sessions and handoffs.</p>
    <p><strong>Read &amp; contribute</strong> adds knowledge proposals, findings, enrichment, session and handoff creation and updates, and verification reporting. Durable proposals require human review.</p>
    <p><strong>Full access</strong> delegates direct knowledge edits, eligible proposal decisions, and bounded batches. Individual changes are recorded in History and can bypass human review. Protected knowledge stays under human control.</p>
    {(scope === "full" || editing?.scope === "full") && <label className="integration-permission">Full-access duration <select value={duration} onChange={event => setDuration(Number(event.target.value))}>
      <option value={60}>1 hour</option><option value={480}>8 hours</option><option value={1440}>24 hours</option><option value={0}>Until revoked</option>
    </select></label>}
    <div className="remote-credentials local-agent-list">{agents.map(agent => <div key={agent.client}>
      <AgentIdentity client={agent.client} name={agentLabel(agent)}>
        <small>{agent.installed ? (agent.client === "vscode" ? "VS Code executable found" : "Executable found") :
          (agent.client === "vscode" ? "VS Code executable not detected" : "Executable not detected")} ·
        {agent.contextAt ? " Project context retrieved" : agent.connectedAt ? " MCP handshake observed" : agent.configured
          ? " Configured, awaiting client approval or start" : agent.problem ? " Needs attention" : " Not configured"}</small>
        {agent.configured && <small>{permission(agent.scope)} · {agent.readOnly
          ? "Knowledge, sessions and handoffs available to read" : agent.scope === "full"
          ? (agent.expiresAt ? `Expires ${new Date(agent.expiresAt).toLocaleString()}` : "Until revoked") : "Sessions, handoffs and knowledge proposals enabled"}</small>}
        {agent.legacy && <small>Legacy configuration. Use Repair to preview the Sembrel entry.</small>}
        {agent.problem && <small>{agent.problem}</small>}
      </AgentIdentity>
      <div className="settings-actions">
        {agent.configured && <button className="button" disabled={working} aria-expanded={editing?.client === agent.client}
          onClick={() => setEditing(editing?.client === agent.client ? null : { client: agent.client, scope: agent.scope })}>Change permissions</button>}
        {agent.configured && <button className="button" disabled={working} onClick={() => void run(async () => {
          const result = await request<McpDiagnostic>({ action: "mcp-diagnostic", workspace: id, readOnly: agent.readOnly, client: agent.client });
          setDiagnostic({ client: agent.client, result });
        })}>Test connection</button>}
        <button className="button" disabled={working} onClick={() => preview(agent, agent.configured || agent.problem ? "repair" : "connect")}>
          {agent.configured || agent.problem ? "Repair" : "Connect"}</button>
        {agent.configured && <button className="button" disabled={working} onClick={() => preview(agent, "disconnect")}>Disconnect</button>}
        {agent.canRollback && <button className="button" disabled={working} onClick={() => preview(agent, "rollback")}>Roll back</button>}
      </div>
      {editing?.client === agent.client && agent.configured && <div className="agent-permission-edit">
        <PermissionSelect label={`Permissions for ${agentLabel(agent)}`} scope={editing.scope} disabled={working}
          change={scope => setEditing({ client: agent.client, scope })} />
        <button className="button" disabled={working || (agent.scope === editing.scope && editing.scope !== "full")}
          onClick={() => preview(agent, "permissions", editing.scope)}>Review change</button>
      </div>}
      {diagnostic?.client === agent.client && <ConnectionResult result={diagnostic.result} />}
    </div>)}</div>
    <KnowledgeActivity workspace={id} request={request} compact />
    <button className="text-button" disabled={working} onClick={() => void run(async () => {
      setAgents(await request<Inventory>({ action: "local-agents", workspace: id }));
    })}>Refresh status</button>
    {notice && <p role="status">{notice}</p>}
    {error && !pending && <p className="error" role="alert">{error}</p>}
    {pending && <Dialog title={<AgentIdentity client={pending.agent.client} name={`${pending.operation === "permissions" ? "Change permissions" :
      pending.operation[0].toUpperCase() + pending.operation.slice(1)} · ${agentLabel(pending.agent)}`} />} onClose={() => { if (!working) setPending(null); }}>
      <div className="dialog-form"><p>Project-scoped configuration at <code className="wrapping-code">{pending.preview.path}</code>.</p>
        <p>Repository · <strong>{workspace.name}</strong></p>
        <p>Current permissions · <strong>{permission(pending.preview.currentScope)}</strong><br />
          Proposed permissions · <strong>{permission(pending.preview.proposedScope)}</strong></p>
        <p>{pending.operation === "permissions" ? "Update the Sembrel project registration. The launcher file stays the same, and existing MCP processes must reconnect."
          : pending.operation === "disconnect" ? "Remove Sembrel’s server entry." : pending.operation === "rollback"
            ? "Restore the previous configuration and permission from the backup."
            : pending.preview.fileChanged ? "Write the reviewed Sembrel server entry." : "The launcher file already matches this configuration."}</p>
        {pending.preview.proposedScope === "full" && <p>This agent can apply knowledge, relationships, eligible review decisions and batches under your authority.
          Access lasts {pending.preview.durationMinutes ? `${pending.preview.durationMinutes / 60} hour(s) after approval` : "until revoked"}.
          Revoke it with Change permissions or Disconnect.</p>}
        {pending.preview.proposedScope && <p>{pending.agent.hint}</p>}
        {pending.preview.snippet && <pre className="instructions wrapping-code">{pending.preview.snippet}</pre>}
        {error && <p className="error" role="alert">{error}</p>}
        <div className="dialog-actions"><button className="button" disabled={working} onClick={() => setPending(null)}>Cancel</button>
          <button className="button primary" disabled={working} onClick={() => void run(async () => {
            setAgents(await request<Inventory>({ action: "agent-apply", workspace: id, client: pending.agent.client,
              operation: pending.operation, readOnly: pending.preview.readOnly, fullAccess: pending.preview.proposedScope === "full" ? { durationMinutes: pending.preview.durationMinutes } : undefined, fingerprint: pending.preview.fingerprint }));
            setPending(null); setEditing(null);
            setNotice(pending.preview.proposedScope ? `Saved. ${pending.agent.hint}` : "Saved. The managed connection is inactive.");
          })}>{pending.preview.proposedScope === "full" ? "Grant full access" : "Approve change"}</button></div>
      </div>
    </Dialog>}
  </section>;
}
