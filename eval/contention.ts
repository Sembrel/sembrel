/**
 * SQLite contention while a large project indexes. A second connection (as the web app, MCP server or watcher would
 * hold) appends session findings and requests an MCP project briefing every 50 ms.
 * Usage: node eval/contention.ts [files] [--intelligence] [--effects]. Uses a scratch directory and database.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { isMainThread, parentPort, Worker, workerData } from "node:worker_threads";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { setTimeout as delay } from "node:timers/promises";
import { intelligenceState } from "../core/intelligence-state.ts";
import { localOperatorId } from "../core/accounts.ts";
import { runNextIndex } from "../core/index-engine.ts";
import { defaultIndexSettings, enqueueIndex, enqueueRefresh, indexJob } from "../core/index-jobs.ts";
import { createMcp } from "../core/mcp.ts";
import { withStore } from "../core/store.ts";

type Sample = { kind: "write" | "read"; ms: number; error?: string };
if (!isMainThread) {
  const { database, workspace } = workerData as { database: string; workspace: string };
  const samples: Sample[] = [];
  const server = createMcp(workspace, database, { scope: "propose", actor: "Contention fixture", transport: "stdio" });
  const client = new Client({ name: "sembrel-contention", version: "1.0.0" });
  const [cl, sv] = InMemoryTransport.createLinkedPair();
  await server.connect(sv);
  await client.connect(cl);
  const start = await client.callTool({ name: "manage_session", arguments: { change: {
    operation: "start", title: "Index contention fixture", objective: "Measure session activity during indexing.",
  } } });
  if (start.isError) throw new Error(JSON.stringify(start.content));
  const session = JSON.parse((start.content as { text: string }[])[0].text) as { id: string };
  let stop = false;
  parentPort!.on("message", () => { stop = true; });
  for (let index = 0; !stop; index++) {
    for (const kind of ["write", "read"] as const) {
      const began = performance.now();
      try {
        const reply = kind === "read"
          ? await client.callTool({ name: "get_project_briefing", arguments: { budget: "compact" } })
          : await client.callTool({ name: "manage_session", arguments: { change: {
            operation: "record", kind: "note", sessionId: session.id, content: `Synthetic finding ${index}`,
          } } });
        if (reply.isError) throw new Error(JSON.stringify(reply.content));
        samples.push({ kind, ms: performance.now() - began });
      } catch (error) { samples.push({ kind, ms: performance.now() - began, error: (error as Error).message.slice(0, 80) }); }
    }
    await new Promise(resolve => setTimeout(resolve, 50));
  }
  await client.close();
  await server.close();
  parentPort!.postMessage(samples);
} else {
  const count = Number(process.argv[2] ?? 10_000);
  const withEffects = process.argv.includes("--effects");
  const root = mkdtempSync(join(tmpdir(), "sembrel contention "));
  const database = join(root, "sembrel.sqlite");
  const operator = { id: localOperatorId, login: "local", githubId: null, name: null };
  const project = (name: string, files: number) => {
    const directory = join(root, name);
    for (let index = 0; index < files; index++) {
      const folder = join(directory, `package-${Math.floor(index / 100)}`);
      if (index % 100 === 0) mkdirSync(folder, { recursive: true });
      const fixture = withEffects
        ? 'import { writeFileSync } from "node:fs";\nexport function report(flag: boolean) { if (flag) writeFileSync("report.txt", "data"); }\n' : "";
      writeFileSync(join(folder, `file-${index}.ts`), `${index % 100 ? `import { value } from "./file-${index - 1}.ts";\n` : ""}export const value = ${index};\n${fixture}`);
    }
    return directory;
  };
  try {
    withStore(store => store.get("PRAGMA journal_mode=WAL"), database);
    const small = withStore(store => enqueueIndex(store, operator, { paths: [project("reviewed", 20)], team: "local" }).job!, database);
    await runNextIndex(database);
    const reviewed = withStore(store => indexJob(store, small).workspace!, database);
    const large = project("large", count);
    const job = withStore(store => enqueueIndex(store, operator, { paths: [large], team: "local", settings: { ...defaultIndexSettings(), files: count + 10 } }).job!, database);
    const worker = new Worker(new URL(import.meta.url), { workerData: { database, workspace: reviewed } });
    const samples = new Promise<Sample[]>((resolve, reject) => { worker.once("message", resolve); worker.once("error", reject); });
    const began = performance.now();
    await runNextIndex(database);
    const indexMs = performance.now() - began;
    const workspace = withStore(store => indexJob(store, job).workspace!, database);
    writeFileSync(join(large, "package-0", "file-0.ts"), "export const value = -1;\n");
    withStore(store => enqueueRefresh(store, workspace, undefined, ["package-0/file-0.ts"]), database);
    await runNextIndex(database);
    let intelligenceMs: number | undefined;
    if (process.argv.includes("--intelligence")) {
      const intelligence = new Worker(new URL("../bin/intelligence-worker.ts", import.meta.url), { workerData: database });
      const started = performance.now();
      try {
        let failure: Error | undefined;
        intelligence.once("error", error => { failure = error; });
        while (performance.now() - started < 600_000) {
          if (failure) throw failure;
          const status = withStore(store => intelligenceState(store, workspace, false).status, database);
          if (status === "ready") break;
          if (status === "failed") throw new Error("Intelligence failed during contention benchmark.");
          await delay(500);
        }
        if (performance.now() - started >= 600_000) throw new Error("Intelligence did not finish within ten minutes.");
        intelligenceMs = Math.round(performance.now() - started);
      } finally { await intelligence.terminate(); }
    }
    worker.postMessage("stop");
    const results = await samples;
    await worker.terminate();
    const summary = (kind: Sample["kind"]) => {
      const list = results.filter(sample => sample.kind === kind), times = list.map(sample => sample.ms).sort((a, b) => a - b);
      return { count: list.length, failures: list.filter(sample => sample.error).length, p50: Math.round(times[Math.floor(times.length / 2)] ?? 0),
        p99: Math.round(times[Math.floor(times.length * 0.99)] ?? 0), max: Math.round(times.at(-1) ?? 0),
        errors: [...new Set(list.flatMap(sample => sample.error ? [sample.error] : []))] };
    };
    console.log(JSON.stringify({ files: count, status: withStore(store => indexJob(store, job).status, database), indexMs: Math.round(indexMs), intelligenceMs,
      write: summary("write"), read: summary("read") }));
  } finally { rmSync(root, { recursive: true, force: true, maxRetries: 3 }); }
}
