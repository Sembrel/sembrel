import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { resolve } from "node:path";
import { databasePath } from "./store.ts";
import type { agentLaunch } from "./local-agents.ts";
import type { McpServerInfo } from "./mcp.ts";

export async function diagnoseMcp(workspace: string, readOnly: boolean, launch?: ReturnType<typeof agentLaunch>) {
  const client = new Client({ name: "sembrel-local-diagnostics", version: "1" });
  const transport = new StdioClientTransport({ command: launch?.command ?? process.execPath,
    args: launch?.args ?? [resolve("bin/sembrel.js"), "mcp", "--db", databasePath(), "--workspace", workspace, ...(readOnly ? ["--read-only"] : [])],
    stderr: "ignore",
  });
  const started = performance.now();
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error("The local MCP server did not respond in time.")), 7_000);
    });
    const check = async () => {
      await client.connect(transport);
      const discovery = await client.callTool({ name: "get_server_info" });
      if (discovery.isError || !discovery.structuredContent) throw new Error("MCP responded, but permission discovery failed. Reconnect and try again.");
      const info = discovery.structuredContent as McpServerInfo;
      if (info.workspace.id !== workspace) throw new Error("The MCP server responded for a different repository. Repair the connection and test again.");
      const overview = await client.callTool({ name: "get_product_overview" });
      return { info, retrievalVerified: !overview.isError, elapsedMs: Math.round(performance.now() - started), clientHint: launch?.hint ?? null };
    };
    return await Promise.race([check(), timeout]);
  } finally {
    clearTimeout(timer);
    await transport.close();
  }
}

export type McpDiagnostic = Awaited<ReturnType<typeof diagnoseMcp>>;
