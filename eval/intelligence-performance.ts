import { mkdirSync, mkdtempSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { localOperatorId } from "../core/accounts.ts";
import { runNextIndex } from "../core/index-engine.ts";
import { defaultIndexSettings, enqueueIndex, enqueueRefresh, indexJob } from "../core/index-jobs.ts";
import { runIntelligenceStep } from "../core/intelligence-jobs.ts";
import { inspectIntelligence } from "../core/intelligence-synthesis.ts";
import { intelligenceState } from "../core/intelligence-state.ts";
import { Store } from "../core/store.ts";

/** Scratch WAL benchmark. Optional checkout path uses the local staged importer and reports aggregate metrics only. */
const count = Number(process.argv[2] ?? 1_000);
if (!Number.isInteger(count) || count < 1 || count > 150_000) throw new Error("Choose a workload between 1 and 150,000 files.");
const root = mkdtempSync(join(tmpdir(), "sembrel-intel-scale-"));
const checkout = process.argv[3] ? resolve(process.argv[3]) : undefined;
const project = checkout ?? join(root, "source");
const database = join(root, "measure.sqlite");
const store = new Store(database);
const operator = { id: localOperatorId, login: "local", githubId: null, name: null };
const time = async <T>(run: () => T | Promise<T>) => {
  const began = performance.now();
  const result = await run();
  return { result, ms: Math.round(performance.now() - began) };
};

try {
  store.get("PRAGMA journal_mode=WAL");
  if (!checkout) for (let index = 0; index < count; index++) {
    const id = index % 25;
    const folder = join(project, "src", "service-" + Math.floor(index / 25));
    if (!id) mkdirSync(folder, { recursive: true });
    const dependency = id ? 'import { normalise } from "./file-' + (id - 1) + '.ts";' : 'const normalise = (value: string) => value.trim();';
    writeFileSync(join(folder, "file-" + id + ".ts"), [
      dependency,
      "export interface Input { value: string; actor: string; retries?: number }",
      "export const moduleId = " + index + ";",
      "export { normalise };",
      "export function parse(input: Input) { if (!input.value.trim()) throw new Error('value required'); return normalise(input.value); }",
      "export class Service { async update(input: Input) { try { const value = parse(input); return { value, moduleId }; }",
      "catch (error) { if (error instanceof TypeError) return null; throw error; } } }",
    ].join("\n"));
  }
  const id = enqueueIndex(store, operator, { paths: [project], team: "local", settings: { ...defaultIndexSettings(), files: count + 10 } }).job!;
  const index = await time(() => runNextIndex(database));
  const indexed = indexJob(store, id);
  if (indexed.status !== "complete" || !indexed.workspace) throw new Error("Structural indexing did not complete.");
  const workspace = indexed.workspace;
  const analyze = async () => {
    const began = performance.now(), cpu = process.cpuUsage();
    const timings = { parse: 0, link: 0, write: 0, longestWrite: 0, synthesis: 0, firstStatus: 0, filesParsed: 0, filesLinked: 0 };
    let first = true;
    for (let slices = 0; intelligenceState(store, workspace, false).status !== "ready"; slices++) {
      if (slices >= 20_000) throw new Error("Intelligence did not reach readiness.");
      const before = intelligenceState(store, workspace, false);
      const step = await time(() => runIntelligenceStep(store, workspace, { files: 512, links: 512, ms: 1200, measure(kind, ms) {
        timings[kind] += ms;
        if (kind === "write") timings.longestWrite = Math.max(timings.longestWrite, ms);
      } }));
      timings.filesParsed += step.result?.analyzed.length ?? 0;
      timings.filesLinked += step.result?.relinked ?? 0;
      if (before.phase === "synthesis") timings.synthesis += step.ms;
      if (first) {
        const status = await time(() => inspectIntelligence(store, workspace, { operation: "status" }));
        timings.firstStatus = performance.now() - began;
        console.log(JSON.stringify({ files: indexed.indexed, firstStatusMs: status.ms, firstResultMs: Math.round(timings.firstStatus), progress: (status.result as { files: unknown }).files }));
        first = false;
      }
    }
    const total = process.cpuUsage(cpu);
    const overview = await time(() => inspectIntelligence(store, workspace, { operation: "overview" }));
    return { ...Object.fromEntries(Object.entries(timings).map(([key, value]) => [key, Math.round(value)])),
      wallMs: Math.round(performance.now() - began), cpuMs: Math.round((total.user + total.system) / 1_000), overviewMs: overview.ms };
  };
  const initial = await analyze();
  let incremental;
  if (!checkout) {
    const path = "src/service-0/file-0.ts";
    writeFileSync(join(project, path), "export const normalise = (value: string) => value.trim().toLowerCase();");
    enqueueRefresh(store, workspace, undefined, [path]);
    const refresh = await time(() => runNextIndex(database));
    incremental = { indexMs: refresh.ms, ...await analyze() };
  }
  store.get("PRAGMA wal_checkpoint(TRUNCATE)");
  console.log(JSON.stringify({ files: indexed.indexed, structuralIndexMs: index.ms, initial, incremental,
    peakRssMiB: Math.round(process.resourceUsage().maxRSS / 1024), databaseMiB: Math.round(statSync(database).size / 1_048_576) }));
} finally {
  store.close();
  rmSync(root, { recursive: true, force: true, maxRetries: 3 });
}
