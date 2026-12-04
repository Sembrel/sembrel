import Image from "next/image";
import type { ReactNode } from "react";
import type { LocalClient } from "../core/local-agents.ts";

export function AgentIdentity({ client, name, children }: {
  client: LocalClient;
  name: string;
  children?: ReactNode;
}) {
  return <span className="agent-identity">
    <span className="agent-mark" aria-hidden="true">
      {client === "claude" ? <span className="agent-claude-mark" /> :
        client === "vscode" ? <span className="agent-copilot-mark" /> :
        (["dark", "light"] as const).map(theme =>
          <Image key={theme} className={`agent-mark-${theme} agent-mark-${client}`}
            src={`/agent-icons/${client}-${theme}.svg`} alt="" width={24} height={24} unoptimized />)}
    </span>
    <span className="agent-identity-copy"><strong>{name}</strong>{children}</span>
  </span>;
}
