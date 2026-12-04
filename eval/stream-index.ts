import { setting } from "../core/env.ts";
import { mkdirSync, mkdtempSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { localOperatorId } from "../core/accounts.ts";
import { runNextIndex } from "../core/index-engine.ts";
import { defaultIndexSettings, enqueueIndex, enqueueRefresh, indexHardware, indexJob } from "../core/index-jobs.ts";
import { withStore } from "../core/store.ts";

const count = Number(process.argv[2] ?? 10_000);
if (!Number.isSafeInteger(count) || count < 1 || count > 150_000) throw new Error("Choose 1–150,000 synthetic files.");
const root = mkdtempSync(join(tmpdir(), "sembrel streaming benchmark "));
const database = join(root, "sembrel.sqlite");
const project = join(root, "source");
const options = { ...defaultIndexSettings(), files: Math.max(count, 500), ...(setting("BENCH_WORKERS") ? { workers: Number(setting("BENCH_WORKERS")) } : {}) };
const operator = { id: localOperatorId, login: "local", githubId: null, name: null };
try {
  withStore(store => store.get("PRAGMA journal_mode=WAL"), database);
  for (let index = 0; index < count; index++) {
    const directory = join(project, `package-${Math.floor(index / 100)}`);
    if (index % 100 === 0) mkdirSync(directory, { recursive: true });
    const imported = index % 100 ? `import { value } from "./file-${index - 1}.ts"; export const next = value;\n` : "";
    writeFileSync(join(directory, `file-${index}.ts`), `${imported}export const value = ${index};\n`);
  }
  const initial = withStore(store => enqueueIndex(store, operator, { paths: [project], team: "local", settings: options }).job!, database);
  const start = performance.now();
  await runNextIndex(database);
  const elapsed = performance.now() - start;
  const job = withStore(store => indexJob(store, initial), database);
  if (job.status !== "complete") throw new Error(job.error ?? job.status);
  const firstAtlas = performance.now();
  const atlas = withStore(store => store.largeAtlas(job.workspace!, "", 0), database);
  const summaryMs = Math.round(performance.now() - firstAtlas);
  const databaseMiB = Math.round(statSync(database).size / 1048576);
  writeFileSync(join(project, "package-0", "file-0.ts"), "export const value = 999999;\n");
  const refresh = withStore(store => enqueueRefresh(store, job.workspace!, undefined, ["package-0/file-0.ts"]).job, database);
  const refreshStart = performance.now();
  await runNextIndex(database);
  const refreshJob = withStore(store => indexJob(store, refresh), database);
  if (refreshJob.status !== "complete") throw new Error(refreshJob.error ?? refreshJob.status);
  const targetedRefreshMs = Math.round(performance.now() - refreshStart);
  const paths = Array.from({ length: Math.min(count, 20) }, (_, i) => {
    const path = `package-0/file-${i}.ts`;
    const imported = i ? `import { value } from "./file-${i - 1}.ts"; export const next = value;\n` : "";
    writeFileSync(join(project, path), `${imported}export const value = ${i + 100_000};\n`);
    return path;
  });
  const batch = withStore(store => enqueueRefresh(store, job.workspace!, undefined, paths).job, database);
  const batchStart = performance.now();
  await runNextIndex(database);
  const batchJob = withStore(store => indexJob(store, batch), database);
  if (batchJob.status !== "complete") throw new Error(batchJob.error ?? batchJob.status);
  console.log(JSON.stringify({ node: process.version, platform: process.platform, ...indexHardware(), configuredWorkers: options.workers,
    files: job.indexed, concepts: atlas.counts.reduce((sum, kind) => sum + kind.total, 0), relationships: job.relationships, sourceBytes: job.bytes,
    indexMs: Math.round(elapsed), filesPerSecond: Math.round(count * 1000 / elapsed), databaseMiB,
    targetedRefreshMs, batchFiles: paths.length, batchRefreshMs: Math.round(performance.now() - batchStart),
    peakRssMiB: Math.round(process.resourceUsage().maxRSS / 1024), summaryMs }));
} finally { rmSync(root, { recursive: true, force: true, maxRetries: 3 }); }
