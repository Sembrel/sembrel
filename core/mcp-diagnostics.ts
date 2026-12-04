import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { resolve } from "node:path";
import { databasePath } from "./store.ts";

export async function diagnoseMcp(workspace: string, readOnly: boolean, project?: { root: string; client: string }) {
  const client = new Client({ name: "sembrel-local-diagnostics", version: "0.2.0" });
  const transport = new StdioClientTransport({ command: process.execPath,
    args: [resolve("bin/sembrel.js"), "mcp", "--db", databasePath(), ...(project
      ? ["--project", project.root, "--agent-client", project.client]
      : ["--workspace", workspace, ...(readOnly ? ["--read-only"] : [])])],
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
      const { tools } = await client.listTools();
      return { tools: tools.map(tool => tool.name), elapsedMs: Math.round(performance.now() - started) };
    };
    return await Promise.race([check(), timeout]);
  } finally {
    clearTimeout(timer);
    await transport.close();
  }
}
