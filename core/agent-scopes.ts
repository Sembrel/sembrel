export const agentScopes = ["read", "propose", "full"] as const;
export type AgentScope = typeof agentScopes[number];
