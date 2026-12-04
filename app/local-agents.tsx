"use client";

import { useEffect, useState } from "react";
import { Plug2 } from "lucide-react";
import type { AgentOperation, agentInventory, previewAgent } from "../core/local-agents.ts";
import type { Workspace } from "../core/model.ts";
import type { Request } from "./evidence.tsx";
import { Dialog } from "./ui.tsx";
import { AgentIdentity } from "./agent-identity.tsx";

type Inventory = ReturnType<typeof agentInventory>;
type Pending = { agent: Inventory[number]; operation: AgentOperation; preview: ReturnType<typeof previewAgent> };

export function LocalAgents({ workspace, request, readOnly }: { workspace: Workspace; request: Request; readOnly: boolean }) {
  const [agents, setAgents] = useState<Inventory>([]);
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
    setWorking(true); setError(""); setNotice("");
    try { await action(); } catch (error) { setError((error as Error).message); }
    finally { setWorking(false); }
  }
  const preview = (agent: Inventory[number], operation: AgentOperation) => void run(async () => {
    const detail = await request<Pending["preview"]>({ action: "agent-preview", workspace: id, client: agent.client, operation, readOnly });
    setPending({ agent, operation, preview: detail });
  });
  return <section className="rail-card settings-card">
    <div className="rail-label"><Plug2 size={16} /><h2>Connect a local coding agent</h2></div>
    <p>Configuration stays in this project. Approval shows the exact Sembrel entry before it is written. Client installation is detected from local executable locations.</p>
    <label className="integration-permission">New connections: {readOnly ? "Read-only" : "Read and submit proposals"}</label>
    <div className="remote-credentials local-agent-list">{agents.map(agent => <div key={agent.client}>
      <AgentIdentity client={agent.client} name={agentLabel(agent)}>
        <small>{agent.installed ? (agent.client === "vscode" ? "VS Code executable found" : "Executable found") :
          (agent.client === "vscode" ? "VS Code executable not detected" : "Executable not detected")} ·
        {agent.contextAt ? " Project context retrieved" : agent.connectedAt ? " MCP handshake observed" : agent.configured
          ? " Configured, awaiting client approval or start" : agent.problem ? " Needs attention" : " Not configured"}</small>
        {agent.configured && <small>{agent.readOnly ? "Read-only" : "Can propose"} · {agent.hint}</small>}
        {agent.legacy && <small>Legacy configuration. Use Repair to preview the Sembrel entry.</small>}
        {agent.problem && <small>{agent.problem}</small>}
      </AgentIdentity>
      <div className="settings-actions">
        <button className="button" disabled={working} onClick={() => preview(agent, agent.configured || agent.problem ? "repair" : "connect")}>
          {agent.configured || agent.problem ? "Repair" : "Connect"}</button>
        {agent.configured && <><button className="button" disabled={working} onClick={() => void run(async () => {
          const result = await request<{ tools: string[]; elapsedMs: number }>({ action: "mcp-diagnostic", workspace: id, readOnly: agent.readOnly, client: agent.client });
          setNotice(`Sembrel launch passed: ${result.tools.length} tools in ${result.elapsedMs} ms. This test does not launch ${agent.name}.`);
        })}>Test connection</button>
          <button className="button" disabled={working} onClick={() => preview(agent, "disconnect")}>Disconnect</button></>}
        {agent.canRollback && <button className="button" disabled={working} onClick={() => preview(agent, "rollback")}>Roll back</button>}
      </div>
    </div>)}</div>
    <button className="text-button" disabled={working} onClick={() => void run(async () => {
      setAgents(await request<Inventory>({ action: "local-agents", workspace: id }));
    })}>Refresh status</button>
    {notice && <p role="status">{notice}</p>}
    {error && !pending && <p className="error" role="alert">{error}</p>}
    {pending && <Dialog title={<AgentIdentity client={pending.agent.client} name={`${pending.operation[0].toUpperCase()}${pending.operation.slice(1)} · ${agentLabel(pending.agent)}`} />} onClose={() => { if (!working) setPending(null); }}>
      <div className="dialog-form"><p>Project-scoped configuration at <code className="wrapping-code">{pending.preview.path}</code>.</p>
        <p>{pending.operation === "disconnect" ? "Remove only Sembrel’s server entry." : pending.operation === "rollback"
          ? "Restore the backup of this configuration from before Sembrel’s last write."
          : `Update only Sembrel’s entry. ${pending.preview.readOnly ? "Read-only access" : "Read and submit proposals"} for this project.`}</p>
        {pending.preview.snippet && <pre className="instructions wrapping-code">{pending.preview.snippet}</pre>}
        {error && <p className="error" role="alert">{error}</p>}
        <div className="dialog-actions"><button className="button" disabled={working} onClick={() => setPending(null)}>Cancel</button>
          <button className="button primary" disabled={working} onClick={() => void run(async () => {
            setAgents(await request<Inventory>({ action: "agent-apply", workspace: id, client: pending.agent.client,
              operation: pending.operation, readOnly: pending.preview.readOnly, fingerprint: pending.preview.fingerprint }));
            setPending(null);
            setNotice("Saved. Configuration and actual MCP connection are tracked separately.");
          })}>Approve change</button></div>
      </div>
    </Dialog>}
  </section>;
}
