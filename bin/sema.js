#!/usr/bin/env node
// Keep the executable path used by existing automation and MCP configurations.
const args = process.argv.slice(2);
if (process.stderr.isTTY && !args.includes("--json") && !args.includes("mcp") &&
    (args.length === 0 || args.some(arg => ["help", "--help", "-h"].includes(arg)))) {
  console.error("sema is a compatibility alias. Use sembrel for new commands.");
}
await import("./sembrel.js");
