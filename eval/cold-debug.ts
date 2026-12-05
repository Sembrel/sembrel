import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { inspectIntelligence } from "../core/intelligence-synthesis.ts";
import { refreshIntelligence } from "../core/intelligence.ts";
import { openLiveProject } from "../core/service.ts";
import { Store } from "../core/store.ts";
import { coldWorkspace } from "./cold-start.ts";
import { harborline } from "./cold-start-fixture.ts";

/**
 * Developer aid for the cold-start benchmark.
 *   node eval/cold-debug.ts file <fixture-path>          stored analysis and edges for one fixture file
 *   node eval/cold-debug.ts ask <repo> '<query json>'    one inspect_intelligence query against a throwaway index of <repo>
 *   node eval/cold-debug.ts unresolved <repo>            most frequent unresolved call reasons in <repo>
 *   node eval/cold-debug.ts catalog <repo>               size of the read-scope MCP tool catalog
 */
const [mode, first, second] = process.argv.slice(2);
if (mode === "file") {
  const project = coldWorkspace(harborline("C"));
  console.log(String(project.store.get("SELECT data FROM intel_files WHERE workspace_id=? AND path=?", project.workspace, first)?.data));
  console.log(JSON.stringify(project.store.all("SELECT source,target_path,target,kind,resolution,detail FROM intel_edges WHERE workspace_id=? AND path=?", project.workspace, first), null, 1));
  project.dispose();
} else {
  const directory = mkdtempSync(join(tmpdir(), "sembrel-cold-debug-")), store = new Store(join(directory, "debug.sqlite"));
  try {
    const workspace = openLiveProject(store, { paths: [resolve(first)], name: "debug" }).id;
    refreshIntelligence(store, workspace, { files: 1_000_000, ms: 3_600_000 });
    if (mode === "catalog") {
      // Serialized size of the read-scope tool catalog, with and without the intrinsic analysis tool.
      const { Client } = await import("@modelcontextprotocol/sdk/client/index.js");
      const { InMemoryTransport } = await import("@modelcontextprotocol/sdk/inMemory.js");
      const { createMcp } = await import("../core/mcp.ts");
      const server = createMcp(workspace, join(directory, "debug.sqlite"), { scope: "read", actor: "catalog", transport: "stdio" });
      const [near, far] = InMemoryTransport.createLinkedPair(), client = new Client({ name: "catalog", version: "1" });
      await Promise.all([server.connect(far), client.connect(near)]);
      const { tools } = await client.listTools();
      const bytes = (list: typeof tools) => Buffer.byteLength(JSON.stringify(list));
      console.log(JSON.stringify({ scope: "read", tools: tools.length, catalogBytes: bytes(tools), inspectIntelligenceBytes: bytes(tools.filter(tool => tool.name === "inspect_intelligence")),
        note: "Bytes of the JSON tool list. Token counts depend on the client's tokenizer and were not measured." }));
      await client.close();
    } else if (mode === "ask") {
      const started = performance.now();
      const result = inspectIntelligence(store, workspace, JSON.parse(second));
      console.log(JSON.stringify(result, null, 1));
      console.error(`${Math.round(performance.now() - started)} ms, ${JSON.stringify(result).length} bytes`);
    } else {
      const rows = store.all(`SELECT replace(substr(detail,instr(detail,': ')+2),'  ',' ') AS reason,count(*) AS total,min(detail) AS example FROM intel_edges
        WHERE workspace_id=? AND resolution='unresolved' GROUP BY reason ORDER BY total DESC LIMIT 12`, workspace);
      for (const row of rows) console.log(row.total, row.reason, "|", row.example);
    }
  } finally { store.close(); rmSync(directory, { recursive: true, force: true }); }
}
