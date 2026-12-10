import { statSync } from "node:fs";
import { resolve } from "node:path";
import { parseArgs } from "node:util";
import { runIntelligenceStep } from "../core/intelligence-jobs.ts";
import { intelligenceState } from "../core/intelligence-state.ts";
import { inspectIntelligence } from "../core/intelligence-synthesis.ts";
import type { IntelligenceQuery } from "../core/intelligence-synthesis.ts";
import { Store } from "../core/store.ts";

// This harness opens a disposable copy of a published index. It never executes
// indexed source. Preparation rebuilds derived analysis in that copy.
const { values } = parseArgs({ options: {
  "scratch-db": { type: "string" }, workspace: { type: "string" },
  prepare: { type: "boolean" }, question: { type: "string", multiple: true },
} });
if (!values["scratch-db"] || !values.workspace || !statSync(values["scratch-db"]).isFile())
  throw new Error("Usage: node eval/understanding-investigations.ts --scratch-db COPY --workspace ID [--prepare] [--question TEXT]");
const database = resolve(values["scratch-db"]), workspace = values.workspace;
const bytes = () => {
  let wal = 0;
  try { wal = statSync(`${database}-wal`).size; } catch { /* A checkpoint may remove it. */ }
  return { main: statSync(database).size, wal };
};
const before = bytes(), store = new Store(database);
try {
  const phases = new Map<string, number>(), costs = new Map<string, number>();
  if (values.prepare) for (let slice = 0; slice < 5_000; slice++) {
    const state = intelligenceState(store, workspace, false);
    if (state.status === "ready") break;
    if (["unsupported", "paused", "cancelled", "failed"].includes(state.status)) throw new Error(`Cannot prepare: ${state.status}`);
    const started = performance.now();
    runIntelligenceStep(store, workspace, { files: 300, links: 700, ms: 1_200,
      measure: (kind, elapsed) => costs.set(kind, (costs.get(kind) ?? 0) + elapsed) });
    phases.set(state.phase, (phases.get(state.phase) ?? 0) + performance.now() - started);
  }
  const status = intelligenceState(store, workspace, false);
  if (status.status !== "ready") throw new Error(`Published analysis required: ${status.status}`);
  const ask = (query: IntelligenceQuery) => {
    const start = performance.now(), result = inspectIntelligence(store, workspace, query);
    return { ms: performance.now() - start, result };
  };
  const questions = values.question?.length ? values.question : [
    "How to read all MCPs", "How does MCP work?", "List all MCP tools.", "Show all MCP servers.",
    "How are MCP sessions created?", "How does authentication work?", "Where are chat sessions stored?",
    "What happens when an MCP connection fails?", "POST /mcp",
  ];
  const beforeAsking = bytes();
  const results = questions.map(query => ({
    query, trials: Array.from({ length: 3 }, () => ask({ operation: "investigate", query })),
  }));
  console.log(JSON.stringify({ revision: status.sourceRevision, phasesMs: Object.fromEntries(phases), componentsMs: Object.fromEntries(costs),
    memory: { peakRssMiB: process.resourceUsage().maxRSS / 1_024 }, storage: { before, beforeAsking, afterAsking: bytes() },
    status: ask({ operation: "status" }).result, results }, null, 2));
} finally { store.close(); }
