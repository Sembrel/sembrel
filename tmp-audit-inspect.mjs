import { Store } from "./core/store.ts";
import { Intelligence } from "./core/intelligence.ts";
const store = new Store("C:/Users/manoj/AppData/Local/Temp/sembrel-audit-20261210/neutronide-r33.sqlite");
const intel = new Intelligence(store,"58eb07bc-5159-489c-bb44-f961402bbec2");
for (const path of ["src/vs/workbench/contrib/mcp/common/mcpServer.ts","src/vs/workbench/contrib/mcp/common/mcpServerConnection.ts","src/vs/workbench/contrib/mcp/common/mcpService.ts","src/vs/workbench/contrib/mcp/common/mcpRegistry.ts"]) {
  const source = intel.publishedText(path);
  if (!source) { console.log("MISSING",path); continue; }
  const lines = source.split(/\r?\n/);
  console.log("FILE",path,lines.length);
  const hits = [];
  for (let i=0;i<lines.length;i++) if (/callOn|disconnect|connection.*(close|fail|error)|McpConnectionFailedError|tool.*invoke/i.test(lines[i])) hits.push(i);
  const show = new Set(); for (const hit of hits) for(let i=Math.max(0,hit-3);i<=Math.min(lines.length-1,hit+5);i++) show.add(i);
  for (const i of [...show].sort((a,b)=>a-b)) console.log(`${i+1}: ${lines[i]}`);
}
for (const [path, start, end] of [["src/vs/workbench/contrib/mcp/common/mcpServer.ts",350,410],["src/vs/workbench/contrib/mcp/common/mcpServer.ts",1355,1445],["src/vs/workbench/contrib/mcp/common/mcpServerRequestHandler.ts",1,220],["src/vs/workbench/contrib/mcp/common/mcpTypes.ts",1,60]]) {
 const text=intel.publishedText(path); if(!text) continue; const lines=text.split(/\r?\n/); console.log("RANGE",path,start,end);
 for(let i=start-1;i<Math.min(end,lines.length);i++) console.log(`${i+1}: ${lines[i]}`);
}
store.close();
