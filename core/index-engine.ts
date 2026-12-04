import { setting } from "./env.ts";
import { createHash } from "node:crypto";
import { statfsSync } from "node:fs";
import { freemem } from "node:os";
import { dirname, resolve } from "node:path";
import { setImmediate as yieldThread } from "node:timers/promises";
import { Worker } from "node:worker_threads";
import type { ParseReply } from "../bin/index-parser.ts";
import { audit, authorizeTeam, localOperatorId } from "./accounts.ts";
import { aliasStems, entityId, extractorVersion, fileStems, importEdges, importResolver, isConfigPath, resolvedImports, specifierStemSql } from "./analyze.ts";
import type { DependencyFile, IndexedFile } from "./analyze.ts";
import { parseFiles } from "./index-parse.ts";
import type { ParsedFile } from "./index-parse.ts";
import { claimIndex, clearIndexStage, finishIndexControl, indexHardware, indexJob, leaseMs } from "./index-jobs.ts";
import type { IndexJob } from "./index-jobs.ts";
import { isLive, openProvider } from "./index-providers.ts";
import type { IndexSelection, Provider } from "./index-providers.ts";
import { localPathKind } from "./local-source.ts";
import type { LocalCandidate, LocalSelection } from "./local-source.ts";
import { checkedLocal } from "./local-watch.ts";
import { createWorkspace, inferred, observeFinding, purgeWorkspace } from "./service.ts";
import { Store } from "./store.ts";
import { ensureQuota, record } from "./usage.ts";
import type { Workspace } from "./model.ts";

const mib = 1024 ** 2;
const manifestBatch = 256;
const parseBatch = 32;
/** Refreshes up to this many files parse in-process; a worker pool costs about a second to start. */
const inlineParse = 64;
/** Manifest rows per publication transaction for a new project; each batch holds the write lock for well under a second. */
const publishBatch = 2000;
class Interrupted extends Error {}
type Save = (update: () => void) => void;

function diskBudget(database: string, remaining: number) {
  const stats = statfsSync(/* turbopackIgnore: true */ dirname(database), { bigint: true });
  if (stats.bavail * stats.bsize < BigInt(512 * mib + remaining * 3)) {
    throw new Error("Not enough space for indexing and its SQLite journal. Free disk space or narrow the source scope, then retry.");
  }
}

class Parser {
  private worker: Worker;
  private reject?: (error: Error) => void;
  constructor(root: string, workspace: string, commit: string | null) {
    this.worker = new Worker(resolve(/* turbopackIgnore: true */ "bin/index-parser.ts"), {
      workerData: { root, workspace, commit }, execArgv: [], resourceLimits: { maxOldGenerationSizeMb: 192 },
    });
    this.worker.on("error", () => this.reject?.(new Error("A parser stopped. Try fewer workers or a narrower scope.")));
    this.worker.on("exit", () => this.reject?.(new Error("A parser exited before its batch completed.")));
  }
  parse(batch: LocalCandidate[], contents?: Uint8Array[]) {
    return new Promise<ParsedFile[]>((accept, reject) => {
      this.reject = reject;
      this.worker.once("message", (reply: ParseReply) => {
        this.reject = undefined;
        if ("error" in reply) reject(new Error(reply.error));
        else accept(reply.files);
      });
      this.worker.postMessage({ batch, contents });
    });
  }
  close() { return this.worker.terminate(); }
}

function scopedOperator(store: Store, team: string, actor: string) {
  if (actor !== localOperatorId) throw new Error("The local operator no longer has access.");
  authorizeTeam(store, { id: actor, login: "local", name: null, githubId: null }, team, "admin");
}

function checkpoint(store: Store, id: string, lease: string, update: () => void) {
  const ok = store.transaction(() => {
    const row = store.get("SELECT action FROM index_jobs WHERE id=? AND status='running' AND lease=?", id, lease);
    if (!row) return false;
    const now = Date.now();
    if (row.action) {
      finishIndexControl(store, id, String(row.action), now);
      return false;
    }
    store.run("UPDATE index_jobs SET updated_at=?, expires_at=? WHERE id=?", now, now + leaseMs, id);
    update();
    return true;
  });
  if (!ok) throw new Interrupted();
}

function manifestRows(store: Store, id: string, path: string, fields: string) {
  return store.all(`SELECT ${fields} FROM index_manifest WHERE job_id=? AND blob IS NOT NULL AND path>? ORDER BY path LIMIT ?`,
    id, path, manifestBatch);
}

/**
 * A targeted refresh lists only the paths it was asked about, so it does no repository-wide work here. A full walk
 * reuses cached extraction for files whose identity, size and timestamps match the last publication.
 */
async function discover(store: Store, job: IndexJob, provider: Provider, save: Save, lease: string, paths?: string[]) {
  let files = 0, bytes = 0, excluded = 0;
  const upsert = store.prepare(`INSERT INTO index_manifest(job_id,path,size,signature,scan) VALUES (?,?,?,?,?)
    ON CONFLICT(job_id,path) DO UPDATE SET size=excluded.size, scan=excluded.scan,
    parsed=CASE WHEN signature=excluded.signature THEN parsed ELSE 0 END,
    blob=CASE WHEN signature=excluded.signature THEN blob END, data=CASE WHEN signature=excluded.signature THEN data END,
    dependency=CASE WHEN signature=excluded.signature THEN dependency END,
    entities=CASE WHEN signature=excluded.signature THEN entities END,
    concepts=CASE WHEN signature=excluded.signature THEN concepts ELSE 0 END, signature=excluded.signature`);
  const reuse = store.prepare(`UPDATE index_manifest AS manifest SET (parsed,blob,data,dependency,concepts)=
    (SELECT 1,file.blob,file.data,cache.dependency,cache.concepts FROM index_file_cache cache JOIN file_index file
      ON file.workspace_id=cache.workspace_id AND file.path=cache.path
      WHERE cache.workspace_id=? AND cache.path=manifest.path)
    WHERE job_id=? AND path=? AND parsed=0 AND EXISTS (SELECT 1 FROM index_file_cache cache
      WHERE cache.workspace_id=? AND cache.path=manifest.path AND cache.signature=manifest.signature AND cache.version=?)`);
  let batch: LocalCandidate[] = [];
  const flush = () => save(() => {
    for (const file of batch) {
      upsert.run(job.id, file.path, file.size, file.signature, lease);
      if (job.workspace) reuse.run(job.workspace, job.id, file.path, job.workspace, extractorVersion);
    }
    store.run("UPDATE index_jobs SET discovered=?, bytes=?, excluded=? WHERE id=?", files, bytes, excluded, job.id);
    batch = [];
  });
  for await (const entry of provider.candidates(job.settings, paths)) {
    if (entry) {
      files++; bytes += entry.size; batch.push(entry);
    } else excluded++;
    if ((files + excluded) % manifestBatch === 0 || files > job.settings.files || bytes > job.settings.mib * mib) {
      flush();
      if (files > job.settings.files || bytes > job.settings.mib * mib) {
        throw new Error(`Scope exceeds the budget (${job.settings.files.toLocaleString()} ${job.settings.files === 1 ? "file" : "files"} or ${job.settings.mib.toLocaleString()} MiB). Adjust the directory selection or budget, then retry.`);
      }
      await yieldThread();
    }
  }
  flush();
  save(() => {
    store.run("DELETE FROM index_manifest WHERE job_id=? AND scan<>?", job.id, lease);
    store.run(`DELETE FROM index_blobs WHERE job_id=? AND blob NOT IN (SELECT blob FROM index_manifest WHERE job_id=? AND blob IS NOT NULL)`,
      job.id, job.id);
    store.run("UPDATE index_jobs SET stage='analysis' WHERE id=?", job.id);
  });
  return { files, bytes, excluded };
}

async function analyze(store: Store, database: string, job: IndexJob, root: string, scope: { bytes: number; excluded: number },
  save: Save, slots: number, provider: Provider) {
  // Providers that acquire content (Git objects, ZIP entries) are read one batch at a time, in order; parsing overlaps.
  let stopped = false;
  let queue: Promise<unknown> = Promise.resolve();
  const acquire = (batch: LocalCandidate[]) => {
    if (!provider.read) return Promise.resolve(undefined);
    const next = queue.then(() => stopped ? undefined : provider.read!(batch));
    queue = next;
    return next;
  };
  const id = job.id, workspace = job.workspace ?? job.id;
  const cache = store.get(`SELECT count(*) AS processed, count(blob) AS indexed, coalesce(sum(size),0) AS bytes,
    coalesce(sum(concepts),0) AS concepts FROM index_manifest WHERE job_id=? AND parsed=1`, id)!;
  let processed = Number(cache.processed), indexed = Number(cache.indexed), concepts = Number(cache.concepts), bytes = Number(cache.bytes);
  const progress = () => store.run(`UPDATE index_jobs SET processed=?, indexed=?, concepts=?, processed_bytes=?, excluded=? WHERE id=?`,
    processed, indexed, concepts, bytes, scope.excluded + processed - indexed, id);
  save(progress);
  const remaining = Number(store.get("SELECT count(*) AS total FROM index_manifest WHERE job_id=? AND parsed=0", id)?.total);
  const inline = remaining <= inlineParse;
  const workers = inline ? 1 : Math.max(1, Math.min(job.settings.workers, Math.floor(indexHardware().maxWorkers / slots), Math.floor(freemem() / (512 * mib))));
  const pool: Parser[] = [];
  // A path cursor keeps every batch an index seek. Filtering parsed=0 under ORDER BY path made SQLite walk the primary
  // key past every parsed row on each batch, which was quadratic in the number of files.
  const next = store.prepare("SELECT path,size,signature FROM index_manifest WHERE job_id=? AND path>? AND parsed=0 ORDER BY path LIMIT ?");
  const fileWrite = store.prepare("UPDATE index_manifest SET parsed=1, blob=?, data=?, dependency=?, entities=?, concepts=? WHERE job_id=? AND path=?");
  const blobWrite = store.prepare("INSERT OR IGNORE INTO index_blobs VALUES (?,?,?)");
  let cursor = "", waited = 0, wrote = 0;
  const take = () => {
    const pending = next.all(id, cursor, parseBatch) as LocalCandidate[];
    if (pending.length) cursor = pending.at(-1)!.path;
    return pending;
  };
  const write = (output: ParsedFile[]) => {
    const began = performance.now();
    save(() => {
      for (const item of output) {
        const count = item.index?.findings.length ?? 0;
        fileWrite.run(item.blob ?? null, item.index ? JSON.stringify(item.index) : null,
          item.dependency ? JSON.stringify(item.dependency) : null, item.entities ? JSON.stringify(item.entities) : null, count, id, item.file.path);
        if (item.blob) {
          // Committed evidence stays in immutable Git objects; other sources keep their bytes in SQLite.
          if (!provider.commit) blobWrite.run(id, item.blob, item.content!);
          indexed++; concepts += count;
        }
        processed++; bytes += item.file.size;
      }
      progress();
    });
    wrote += performance.now() - began;
    if (processed % 1024 < output.length) diskBudget(database, scope.bytes - bytes);
  };
  try {
    if (inline) {
      for (let pending = take(); pending.length; pending = take()) {
        write(parseFiles(root, workspace, pending, await acquire(pending), provider.commit));
        await yieldThread();
      }
    } else {
      diskBudget(database, scope.bytes - bytes);
      for (let index = 0; index < workers; index++) pool.push(new Parser(root, workspace, provider.commit));
      // Each worker pulls its next batch as soon as its previous one is written. A shared round would make every
      // worker wait for the slowest file in the round; this keeps all of them busy. take() and write() are synchronous,
      // so the path cursor and counters need no locking.
      await Promise.all(pool.map(async parser => {
        for (let pending = take(); pending.length && !stopped; pending = take()) {
          const began = performance.now();
          const contents = await acquire(pending);
          if (stopped) return;
          const output = await parser.parse(pending, contents);
          waited += performance.now() - began;
          if (stopped) return;
          try { write(output); } catch (error) { stopped = true; throw error; }
        }
      }));
    }
  } finally {
    stopped = true;
    await Promise.all([...pool.map(parser => parser.close()), queue.catch(() => undefined)]);
  }
  if (setting("INDEX_TRACE") === "1") console.error(`analysis: workers busy ${Math.round(waited)} ms in total, writes ${Math.round(wrote)} ms`);
  if (!indexed && !job.refresh) throw new Error("No supported text sources were found. Check the directory selection and ignore rules.");
  return { indexed, concepts };
}

/** Relationship changes for a targeted refresh, small enough to hold in memory (the watcher caps a batch at 128 paths). */
type GraphPlan =
  | { kind: "same" }
  | { kind: "full"; count: number }
  | {
    kind: "incremental";
    /** Entity IDs whose relationships in both directions are rebuilt; `outgoing` only loses its outgoing edges. */
    remove: string[]; outgoing: string[];
    /** Importers whose resolved imports are replaced, and files whose specifier keys changed. */
    sources: string[]; specifiers: string[];
    edges: { from: string; to: string; label: string }[]; imports: [string, string][];
  };
type Change = { path: string; blob: string | null; before: string | null };
const specifierKeys = `SELECT c.workspace_id, ${specifierStemSql("j.value")}, c.path FROM index_file_cache c, json_each(c.dependency,'$.imports') j
  WHERE c.workspace_id=?`;

async function stageFullGraph(store: Store, job: IndexJob, save: Save, files: DependencyFile[]) {
  const workspace = job.workspace ?? job.id;
  // Discovery may have found changed paths since a paused or interrupted graph build.
  save(() => {
    store.run("DELETE FROM index_edges WHERE job_id=?", job.id);
    store.run("DELETE FROM index_job_imports WHERE job_id=?", job.id);
    store.run("UPDATE index_jobs SET relationships=0 WHERE id=?", job.id);
  });
  const insert = store.prepare("INSERT OR IGNORE INTO index_edges VALUES (?,?,?,?)");
  const link = store.prepare("INSERT OR IGNORE INTO index_job_imports VALUES (?,?,?)");
  let count = 0;
  let batch: (readonly [DependencyFile, DependencyFile])[] = [];
  const flush = () => save(() => {
    for (const [from, to] of batch) {
      link.run(job.id, from.path, to.path);
      for (const edge of importEdges(from, to)) {
        count += Number(insert.run(job.id, entityId(workspace, edge.from), entityId(workspace, edge.to), edge.label).changes);
      }
    }
    store.run("UPDATE index_jobs SET relationships=? WHERE id=?", count, job.id);
    batch = [];
  });
  for (const pair of resolvedImports(files)) {
    batch.push(pair);
    if (batch.length === 512) {
      flush();
      if (count > 2_000_000) throw new Error("This scope produces more than two million relationships. Select fewer source directories and retry.");
      await yieldThread();
    }
  }
  flush();
  return count;
}

function collect(rows: Record<string, unknown>[], files: DependencyFile[], budget: { bytes: number }) {
  for (const row of rows) {
    const data = String(row.dependency);
    budget.bytes += Buffer.byteLength(data);
    if (budget.bytes > 64 * mib) throw new Error("This scope exceeds the dependency metadata memory budget. Select fewer source directories and retry.");
    files.push(JSON.parse(data) as DependencyFile);
  }
}

/** Full manifest: the snapshot is a digest of every indexed path and blob; the graph is rebuilt unless it is unchanged. */
async function mapFull(store: Store, job: IndexJob, save: Save): Promise<{ snapshot: string; graph: GraphPlan }> {
  const graphReady = job.workspace && store.get("SELECT 1 FROM index_graph WHERE workspace_id=? AND version=?", job.workspace, extractorVersion);
  const sameGraph = graphReady && !store.get(`SELECT 1 FROM index_manifest next LEFT JOIN index_file_cache old
    ON old.workspace_id=? AND old.path=next.path WHERE next.job_id=? AND next.blob IS NOT NULL
      AND (old.path IS NULL OR next.dependency<>old.dependency)
    UNION ALL SELECT 1 FROM index_file_cache old WHERE old.workspace_id=? AND NOT EXISTS
      (SELECT 1 FROM index_manifest next WHERE next.job_id=? AND next.path=old.path AND next.blob IS NOT NULL) LIMIT 1`,
  job.workspace, job.id, job.workspace, job.id);
  const manifest = createHash("sha256");
  manifest.update("[");
  const files: DependencyFile[] = [];
  const budget = { bytes: 0 };
  let path = "";
  for (;;) {
    const rows = manifestRows(store, job.id, path, "path,blob,dependency");
    if (!rows.length) break;
    for (const row of rows) {
      if (path) manifest.update(",");
      path = String(row.path);
      manifest.update(JSON.stringify([path, row.blob]));
    }
    if (!sameGraph) collect(rows, files, budget);
    save(() => {});
    await yieldThread();
  }
  manifest.update("]");
  const graph: GraphPlan = sameGraph ? { kind: "same" } : { kind: "full", count: await stageFullGraph(store, job, save, files) };
  return { snapshot: `sha256:${manifest.digest("hex")}`, graph };
}

/**
 * Targeted refresh. Relationships change only around the affected files:
 * - a modified file's outgoing imports are re-resolved, and its importers (from the persisted reverse index) are
 *   re-linked to its new findings;
 * - a deleted file's importers are re-resolved, because the specifier may now resolve to another file;
 * - a new file re-resolves the importers whose specifier keys could name it (`index_specifiers`), which covers both
 *   previously unresolved imports and resolution precedence (`./x` moving from `x/index.ts` to `x.ts`).
 * Config changes, unbounded aliases or a missing reverse index rebuild the graph from cached projections instead.
 */
async function mapTargeted(store: Store, job: IndexJob, save: Save, requested: string[], baseline: string | null) {
  const workspace = job.workspace!;
  const rows = store.all(`SELECT m.path, m.blob, m.dependency, f.blob AS before, c.dependency AS old, c.version
    FROM index_manifest m LEFT JOIN file_index f ON f.workspace_id=? AND f.path=m.path
    LEFT JOIN index_file_cache c ON c.workspace_id=? AND c.path=m.path
    WHERE m.job_id=? AND m.path IN (SELECT value FROM json_each(?))`, workspace, workspace, job.id, JSON.stringify(requested));
  const listed = new Set(rows.map(row => String(row.path)));
  const changes: Change[] = [];
  const blobOf = store.prepare("SELECT blob FROM file_index WHERE workspace_id=? AND path=?");
  for (const row of rows) {
    if (row.blob !== row.before || (row.blob !== null && row.version !== extractorVersion)) {
      changes.push({ path: String(row.path), blob: row.blob === null ? null : String(row.blob), before: row.before === null ? null : String(row.before) });
    }
  }
  for (const path of requested) {
    if (listed.has(path)) continue;
    const before = blobOf.get(workspace, path)?.blob;
    if (before) changes.push({ path, blob: null, before: String(before) });
  }
  const cachedDependency = store.prepare("SELECT dependency FROM index_file_cache WHERE workspace_id=? AND path=?");
  // A previously indexed file that is now excluded (unreadable or binary) leaves the graph like a deletion.
  const deleted = changes.filter(change => change.blob === null).map(change => change.path);
  const altered = rows.filter(row => row.blob !== null && row.dependency !== row.old);
  const graphReady = store.get("SELECT specifiers FROM index_graph WHERE workspace_id=? AND version=?", workspace, extractorVersion);
  const configs = () => store.all("SELECT dependency FROM index_file_cache WHERE workspace_id=? AND config=1", workspace)
    .map(row => JSON.parse(String(row.dependency)) as DependencyFile);
  const created = altered.filter(row => row.old === null).map(row => String(row.path));
  const keys = created.length ? aliasStems(configs(), created.flatMap(fileStems)) : [];
  const snapshot = !changes.length ? baseline! : `sha256:${createHash("sha256").update(JSON.stringify([baseline,
    changes.map(change => [change.path, change.blob]).sort((a, b) => a[0]! < b[0]! ? -1 : 1)])).digest("hex")}`;
  let graph: GraphPlan;
  if (!deleted.length && !altered.length) graph = { kind: "same" };
  else if (!graphReady || graphReady.specifiers !== 1 || !keys || [...deleted, ...altered.map(row => String(row.path))].some(isConfigPath)) {
    // Cached projections for unchanged files plus this job's new ones; no file is re-read.
    const files: DependencyFile[] = [];
    const budget = { bytes: 0 };
    const skip = new Set([...listed, ...deleted]);
    const cached = store.prepare("SELECT path,dependency FROM index_file_cache WHERE workspace_id=? AND path>? ORDER BY path LIMIT ?");
    let cursor = "";
    for (;;) {
      const batch = cached.all(workspace, cursor, manifestBatch * 4);
      if (!batch.length) break;
      cursor = String(batch.at(-1)!.path);
      collect(batch.filter(row => !skip.has(String(row.path))), files, budget);
      await yieldThread();
    }
    collect(rows.filter(row => row.blob !== null), files, budget);
    graph = { kind: "full", count: await stageFullGraph(store, job, save, files) };
  } else {
    const gone = new Set(deleted);
    const changed = new Map(altered.map(row => [String(row.path), JSON.parse(String(row.dependency)) as DependencyFile]));
    const has = store.prepare("SELECT 1 FROM index_file_cache WHERE workspace_id=? AND path=?");
    const indexed = new Set(rows.filter(row => row.blob !== null).map(row => String(row.path)));
    const present = (path: string) => indexed.has(path) || (!gone.has(path) && !listed.has(path) && Boolean(has.get(workspace, path)));
    const resolve = importResolver(configs(), present);
    const dependency = (path: string) => changed.get(path) ?? JSON.parse(String(cachedDependency.get(workspace, path)!.dependency)) as DependencyFile;
    const ids = (file: DependencyFile) => file.findings.map(finding => entityId(workspace, finding.key));
    const importers = store.prepare("SELECT source FROM index_imports WHERE workspace_id=? AND target=?");
    const byStem = store.prepare("SELECT source FROM index_specifiers WHERE workspace_id=? AND stem=?");
    const recompute = new Set(changed.keys());
    const remove: string[] = [], edges: { from: string; to: string; label: string }[] = [], imports: [string, string][] = [];
    for (const row of altered) if (row.old) remove.push(...ids(JSON.parse(String(row.old)) as DependencyFile));
    for (const stem of new Set([...created.flatMap(fileStems), ...keys!])) {
      for (const row of byStem.all(workspace, stem)) if (!gone.has(String(row.source))) recompute.add(String(row.source));
    }
    for (const path of deleted) {
      const old = cachedDependency.get(workspace, path)?.dependency;
      if (old) remove.push(...ids(JSON.parse(String(old)) as DependencyFile));
      for (const row of importers.all(workspace, path)) if (!gone.has(String(row.source))) recompute.add(String(row.source));
    }
    const outgoing: string[] = [];
    for (const path of recompute) {
      const next = dependency(path);
      if (!changed.has(path)) outgoing.push(...ids(next));
      for (const target of new Set(next.imports.map(specifier => resolve(path, specifier)).filter((item): item is string => Boolean(item)))) {
        imports.push([path, target]);
        edges.push(...importEdges(next, dependency(target)));
      }
    }
    // Importers of a modified file keep resolving to it, so only their edges to its new findings are restored.
    for (const path of changed.keys()) {
      for (const row of importers.all(workspace, path)) {
        const source = String(row.source);
        if (!recompute.has(source) && !gone.has(source)) edges.push(...importEdges(dependency(source), changed.get(path)!));
      }
    }
    graph = { kind: "incremental", remove, outgoing, sources: [...recompute, ...deleted], specifiers: [...changed.keys(), ...deleted], imports,
      edges: edges.map(edge => ({ ...edge, from: entityId(workspace, edge.from), to: entityId(workspace, edge.to) })) };
  }
  save(() => store.run("UPDATE index_jobs SET stage='publication' WHERE id=?", job.id));
  return { snapshot, graph, changes, deleted, paths: requested };
}

/** Applies changed observations and the file index for the given paths. Unchanged files are never read. */
function refreshFiles(store: Store, job: IndexJob, workspace: string, snapshot: string, changes: Change[], committed: boolean) {
  const write = store.entityWriter();
  const insert = store.prepare(`INSERT INTO file_index VALUES (?,?,?,?) ON CONFLICT(workspace_id,path)
    DO UPDATE SET blob=excluded.blob,data=excluded.data`);
  const before = store.prepare("SELECT data FROM file_index WHERE workspace_id=? AND path=?");
  const after = store.prepare("SELECT data FROM index_manifest WHERE job_id=? AND path=? AND blob IS NOT NULL");
  const remove = store.prepare("DELETE FROM file_index WHERE workspace_id=? AND path=?");
  for (const change of changes) {
    const old = before.get(workspace, change.path)?.data, now = after.get(job.id, change.path)?.data;
    const previous = old ? JSON.parse(String(old)) as IndexedFile : undefined;
    const current = now ? JSON.parse(String(now)) as IndexedFile : undefined;
    const paths = new Set([change.path]);
    const findings = new Map(current?.findings.map(finding => [finding.key, finding]));
    if (!committed) for (const finding of findings.values()) for (const source of finding.sources) source.snapshot = snapshot;
    for (const finding of previous?.findings ?? []) {
      const entity = store.extractedEntity(workspace, finding.key);
      if (entity) observeFinding(store, workspace, entity, findings.get(finding.key), store.pendingObservation(workspace, entity.id), snapshot, paths,
        () => previous?.printedCode && previous.printedCode === current?.printedCode ? previous.blob : undefined);
      findings.delete(finding.key);
    }
    for (const finding of findings.values()) {
      const entity = store.extractedEntity(workspace, finding.key);
      if (!entity) write(workspace, inferred(workspace, finding), "New repository finding", finding.key);
      else observeFinding(store, workspace, entity, finding, store.pendingObservation(workspace, entity.id), snapshot, paths, () => undefined);
    }
    if (current) insert.run(workspace, change.path, current.blob, JSON.stringify(current));
    else remove.run(workspace, change.path);
  }
}

/**
 * A new project is written in path-ordered batches under a hidden workspace row (`staging=1`, no location, not live),
 * so other connections never wait long for the write lock. It becomes visible, with its location, snapshot and sync
 * run, in one final short transaction. Cancellation, failure and resume purge the hidden rows.
 */
async function publishNew(store: Store, job: IndexJob, selection: IndexSelection, result: { snapshot: string; graph: GraphPlan },
  indexed: number, actor: string, save: Save, commit: string | null) {
  const workspace = job.id, encoded = JSON.stringify(selection), { snapshot } = result;
  // ZIP imports are independent snapshots; a folder or repository can be open in one place only.
  const location = isLive(selection) ? selection.files ? null : selection.root : selection.kind === "git" ? selection.repo : null;
  const locate = () => isLive(selection) && selection.files ? store.get("SELECT id,team_id FROM workspaces WHERE source_files=?", encoded)
    : location ? store.get("SELECT id,team_id FROM workspaces WHERE repo=?", location) : undefined;
  const sources = commit ? "json_extract(f.value,'$.sources')" : "json_set(json_extract(f.value,'$.sources'), '$[0].snapshot', ?)";
  const sourceArgs = commit ? [] : [snapshot];
  const taken = () => {
    const existing = locate();
    if (existing && existing.team_id !== job.team) throw new Error("This location is already open in another workspace.");
    if (!existing) return false;
    // Another job published this location first; keep its model.
    store.run("UPDATE index_jobs SET workspace_id=?,status='complete',lease=NULL,expires_at=NULL,finished_at=?,updated_at=? WHERE id=?",
      existing.id, Date.now(), Date.now(), job.id);
    clearIndexStage(store, job.id);
    return true;
  };
  let done = false;
  save(() => {
    scopedOperator(store, job.team, actor);
    if (store.get("SELECT 1 FROM workspaces WHERE id=? AND staging=1", workspace)) purgeWorkspace(store, workspace);
    if ((done = taken())) return;
    ensureQuota(store, job.team, "repositories", 0);
    createWorkspace(store, job.name, null, false, job.team, workspace);
    store.run("UPDATE workspaces SET staging=1 WHERE id=?", workspace);
  });
  if (done) return;
  const timestamp = new Date().toISOString();
  const range = "m.job_id=? AND m.blob IS NOT NULL AND m.path>? AND m.path<=?";
  const last = store.prepare(`SELECT max(path) AS last FROM (SELECT path FROM index_manifest WHERE job_id=? AND blob IS NOT NULL
    AND path>? ORDER BY path LIMIT ${publishBatch})`);
  for (let from = ""; ;) {
    const to = last.get(job.id, from)?.last;
    if (to === null || to === undefined) break;
    save(() => {
      // Entity IDs were computed by the parser workers, so no row is decoded here.
      store.run(`INSERT INTO entities (workspace_id,id,extractor_key,kind,name,description,expected,observed,sources,verification,parent_id,version,updated_at,category)
        SELECT ?, json_extract(m.entities, '$[' || f.key || ']'), json_extract(f.value,'$.key'), json_extract(f.value,'$.kind'),
          json_extract(f.value,'$.name'), '', '', json_extract(f.value,'$.observed'),
          ${sources}, 'inferred', NULL, 1, ?, NULL
        FROM index_manifest m, json_each(m.data, '$.findings') f WHERE ${range}`, workspace, ...sourceArgs, timestamp, job.id, from, to);
      store.run(`INSERT INTO revisions SELECT ?, json_extract(m.entities, '$[' || f.key || ']'), 1, 'Repository import', ?,
        json_object('id',json_extract(m.entities, '$[' || f.key || ']'),'kind',json_extract(f.value,'$.kind'),'name',json_extract(f.value,'$.name'),
          'observed',json_extract(f.value,'$.observed'),'sources',${sources},
          'expected','','description','','verification','inferred','parentId',NULL,'version',1,'updatedAt',?)
        FROM index_manifest m, json_each(m.data, '$.findings') f WHERE ${range}`, workspace, timestamp, ...sourceArgs, timestamp, job.id, from, to);
      const files = Number(store.run(`INSERT INTO file_index SELECT ?,m.path,m.blob,m.data FROM index_manifest m WHERE ${range}`, workspace, job.id, from, to).changes);
      store.run("UPDATE index_jobs SET published=published+? WHERE id=?", files, job.id);
      store.run(`INSERT OR IGNORE INTO source_blobs SELECT ?,b.blob,b.content FROM index_blobs b
        WHERE b.job_id=? AND b.blob IN (SELECT m.blob FROM index_manifest m WHERE ${range})`, workspace, job.id, job.id, from, to);
      store.run(`INSERT INTO index_file_cache SELECT ?,m.path,m.signature,m.size,?,m.dependency,m.concepts,
        json_extract(m.dependency,'$.config') IS NOT NULL FROM index_manifest m WHERE ${range}`, workspace, extractorVersion, job.id, from, to);
      store.run(`INSERT OR IGNORE INTO index_specifiers ${specifierKeys} AND c.path>? AND c.path<=?`, workspace, from, to);
    });
    from = String(to);
    await yieldThread();
  }
  // Relationships and imports in source-ordered batches. A batch ends at a source boundary, so none is split.
  for (const [table, column, insert] of [
    ["index_edges", "source_id", "INSERT INTO relationships SELECT ?,source_id,target_id,label,'observed' FROM index_edges"],
    ["index_job_imports", "source", "INSERT INTO index_imports SELECT ?,source,target FROM index_job_imports"],
  ] as const) {
    const bound = store.prepare(`SELECT ${column} AS bound FROM ${table} WHERE job_id=? AND ${column}>? ORDER BY ${column} LIMIT 1 OFFSET ${publishBatch * 4}`);
    for (let from = "", end = false; !end;) {
      const to = bound.get(job.id, from)?.bound;
      end = to === undefined;
      save(() => store.run(`${insert} WHERE job_id=? AND ${column}>?${end ? "" : ` AND ${column}<=?`}`, workspace, job.id, from, ...(end ? [] : [String(to)])));
      if (!end) from = String(to);
      await yieldThread();
    }
  }
  save(() => {
    scopedOperator(store, job.team, actor);
    if (taken()) { purgeWorkspace(store, workspace); return; }
    ensureQuota(store, job.team, "repositories", 0);
    // Committed repositories keep the historical convention: no source mode, a location and a commit.
    const mode = isLive(selection) ? "live" : selection.kind === "git" ? null : "archive";
    store.run("UPDATE workspaces SET staging=0, repo=?, commit_id=?, source_mode=?, source_files=?, source_snapshot=?, synced_at=? WHERE id=?",
      location, commit, mode, isLive(selection) && selection.files ? encoded : null, commit ? null : snapshot, timestamp, workspace);
    store.run("INSERT OR REPLACE INTO index_graph(workspace_id,version,specifiers) VALUES (?,?,1)", workspace, extractorVersion);
    audit(store, job.team, "local", "repository.imported", workspace);
    store.run(`INSERT INTO sync_runs(workspace_id,revision_id,changed,indexed,created_at,content_snapshot) VALUES (?,?,?,?,?,?)`,
      workspace, commit ?? snapshot, indexed, indexed, timestamp, commit ? 0 : 1);
    record(store, job.team, "analysis.files", indexed);
    store.run("INSERT OR REPLACE INTO index_preferences VALUES (?,?)", workspace, JSON.stringify(job.settings));
    const now = Date.now();
    checkedLocal(store, workspace, null);
    store.run(`UPDATE index_jobs SET workspace_id=?,status='complete',lease=NULL,expires_at=NULL,finished_at=?,updated_at=?,
      relationships=(SELECT count(*) FROM relationships WHERE workspace_id=? AND origin='observed') WHERE id=?`, workspace, now, now, workspace, job.id);
    clearIndexStage(store, job.id);
  });
}

/** Publishes a refresh of an existing project in one transaction; its size follows the changed files. */
function publish(store: Store, job: IndexJob, result: { snapshot: string; graph: GraphPlan; changes?: Change[]; deleted?: string[]; paths?: string[] },
  baseline: Workspace, commit: string | null, remote = false) {
  const timestamp = new Date().toISOString();
  const { graph } = result;
  let snapshot = result.snapshot;
  const workspace = job.workspace!;
  const current = store.workspace(workspace);
  if (current.team !== job.team || current.snapshot !== baseline.snapshot || current.commit !== baseline.commit || current.syncedAt !== baseline.syncedAt) throw new Error("Another index was published while this job was running. Retry against the latest snapshot.");
  ensureQuota(store, job.team, "sync.runs");
  const changes = result.changes ?? [
    ...store.all(`SELECT m.path, m.blob, f.blob AS before FROM index_manifest m
      LEFT JOIN file_index f ON f.workspace_id=? AND f.path=m.path
      LEFT JOIN index_file_cache c ON c.workspace_id=? AND c.path=m.path
      WHERE m.job_id=? AND m.blob IS NOT NULL AND (f.blob IS NOT m.blob OR c.version IS NOT ?)`, workspace, workspace, job.id, extractorVersion),
    ...store.all(`SELECT f.path, NULL AS blob, f.blob AS before FROM file_index f WHERE f.workspace_id=? AND NOT EXISTS
      (SELECT 1 FROM index_manifest m WHERE m.job_id=? AND m.path=f.path AND m.blob IS NOT NULL)`, workspace, job.id),
  ] as unknown as Change[];
  const changed = changes.length;
  const analyzed = remote ? changes.filter(change => change.blob !== null).length : changed;
  if (remote) ensureQuota(store, job.team, "analysis.files", analyzed);
  // A reconciliation that finds nothing new keeps the published revision rather than minting a new one.
  // A new commit is always recorded, even when no indexed file changed, so the index names the revision it reflects.
  if (!changed && !commit) snapshot = baseline.snapshot ?? snapshot;
  const moved = Boolean(commit && commit !== baseline.commit);
  refreshFiles(store, job, workspace, snapshot, changes, Boolean(commit));
  if (commit) store.run("UPDATE workspaces SET commit_id=?,synced_at=? WHERE id=?", commit, timestamp, workspace);
  else store.run("UPDATE workspaces SET source_snapshot=?,synced_at=? WHERE id=?", snapshot, timestamp, workspace);
  if (remote || changed || moved) record(store, job.team, "sync.runs");
  const deleted = result.deleted ?? changes.filter(change => change.blob === null).map(change => change.path);
  const dropCache = store.prepare("DELETE FROM index_file_cache WHERE workspace_id=? AND path=?");
  for (const path of deleted) dropCache.run(workspace, path);
  store.run(`INSERT OR IGNORE INTO source_blobs SELECT ?,blob,content FROM index_blobs
    WHERE job_id=? AND blob IN (SELECT blob FROM index_manifest WHERE job_id=? AND blob IS NOT NULL)`, workspace, job.id, job.id);
  if (graph.kind === "full") {
    store.run("DELETE FROM relationships WHERE workspace_id=? AND origin='observed'", workspace);
    store.run("INSERT INTO relationships SELECT ?,source_id,target_id,label,'observed' FROM index_edges WHERE job_id=?", workspace, job.id);
    store.run("DELETE FROM index_imports WHERE workspace_id=?", workspace);
    store.run("INSERT INTO index_imports SELECT ?,source,target FROM index_job_imports WHERE job_id=?", workspace, job.id);
    store.run("INSERT OR REPLACE INTO index_graph(workspace_id,version) VALUES (?,?)", workspace, extractorVersion);
  } else if (graph.kind === "incremental") {
    const bySource = store.prepare("DELETE FROM relationships WHERE workspace_id=? AND origin='observed' AND source_id=?");
    const byTarget = store.prepare("DELETE FROM relationships WHERE workspace_id=? AND origin='observed' AND target_id=?");
    for (const id of graph.remove) { bySource.run(workspace, id); byTarget.run(workspace, id); }
    for (const id of graph.outgoing) bySource.run(workspace, id);
    const dropImports = store.prepare("DELETE FROM index_imports WHERE workspace_id=? AND source=?");
    for (const path of graph.sources) dropImports.run(workspace, path);
    const link = store.prepare("INSERT OR IGNORE INTO relationships VALUES (?,?,?,?,'observed')");
    for (const edge of graph.edges) link.run(workspace, edge.from, edge.to, edge.label);
    const addImport = store.prepare("INSERT OR IGNORE INTO index_imports VALUES (?,?,?)");
    for (const [source, target] of graph.imports) addImport.run(workspace, source, target);
  }
  if (graph.kind !== "same") {
    store.run("UPDATE index_jobs SET relationships=? WHERE id=?",
      Number(store.get("SELECT count(*) AS total FROM relationships WHERE workspace_id=? AND origin='observed'", workspace)?.total), job.id);
  }
  if (changed || moved) {
    const total = Number(store.get("SELECT count(*) AS total FROM file_index WHERE workspace_id=?", workspace)?.total);
    store.run(`INSERT INTO sync_runs(workspace_id,revision_id,changed,indexed,created_at,content_snapshot) VALUES (?,?,?,?,?,?)`,
      workspace, snapshot, changed, total, timestamp, commit ? 0 : 1);
    record(store, job.team, "analysis.files", analyzed);
  }
  store.run("INSERT OR REPLACE INTO index_preferences VALUES (?,?)", workspace, JSON.stringify(job.settings));
  if (!result.changes) {
    store.run(`DELETE FROM index_file_cache WHERE workspace_id=? AND NOT EXISTS
      (SELECT 1 FROM index_manifest next WHERE next.job_id=? AND next.path=index_file_cache.path AND next.blob IS NOT NULL)`, workspace, job.id);
  }
  const cachedPaths = result.paths ? JSON.stringify(result.paths) : null;
  store.run(`INSERT INTO index_file_cache SELECT ?,path,signature,size,?,dependency,concepts,json_extract(dependency,'$.config') IS NOT NULL
    FROM index_manifest WHERE job_id=? AND blob IS NOT NULL ${cachedPaths ? "AND path IN (SELECT value FROM json_each(?))" : ""}
    ON CONFLICT(workspace_id,path) DO UPDATE SET signature=excluded.signature,size=excluded.size,version=excluded.version,
      dependency=excluded.dependency,concepts=excluded.concepts,config=excluded.config
    WHERE index_file_cache.signature<>excluded.signature OR index_file_cache.version<>excluded.version
      OR index_file_cache.dependency<>excluded.dependency`, workspace, extractorVersion, job.id, ...(cachedPaths ? [cachedPaths] : []));
  // Specifier keys follow the cache, so they are written after it.
  const keys = specifierKeys;
  if (graph.kind === "full") {
    store.run("DELETE FROM index_specifiers WHERE workspace_id=?", workspace);
    store.run(`INSERT OR IGNORE INTO index_specifiers ${keys}`, workspace);
    store.run("UPDATE index_graph SET specifiers=1 WHERE workspace_id=?", workspace);
  } else if (graph.kind === "incremental") {
    const drop = store.prepare("DELETE FROM index_specifiers WHERE workspace_id=? AND source=?");
    const add = store.prepare(`INSERT OR IGNORE INTO index_specifiers ${keys} AND c.path=?`);
    for (const path of graph.specifiers) { drop.run(workspace, path); add.run(workspace, path); }
  }
  const now = Date.now();
  if (!remote) checkedLocal(store, workspace, null);
  store.run("UPDATE index_jobs SET workspace_id=?,status='complete',lease=NULL,expires_at=NULL,finished_at=?,updated_at=? WHERE id=?",
    workspace, now, now, job.id);
  clearIndexStage(store, job.id);
}

/**
 * Whether a path list can be refreshed without walking the project. Cached files always can. In a folder project,
 * new or deleted files can too; a directory event (or a deleted directory with indexed files below it) needs a walk.
 */
function targetable(store: Store, workspace: string, selection: LocalSelection, paths: string[]) {
  const cached = store.prepare("SELECT 1 FROM index_file_cache WHERE workspace_id=? AND path=? AND version=?");
  const below = store.prepare("SELECT 1 FROM index_file_cache WHERE workspace_id=? AND path>? AND path<? LIMIT 1");
  return paths.every(path => {
    if (cached.get(workspace, path, extractorVersion)) return true;
    if (selection.files) return false;
    const kind = localPathKind(selection.root, path);
    return kind === "file" || (kind === "missing" && !below.get(workspace, `${path}/`, `${path}0`));
  });
}

/** A committed provider lists the whole tree. Only paths with a changed indexed blob need dependency invalidation. */
function committedChanges(store: Store, job: IndexJob) {
  const workspace = job.workspace!;
  if (!store.get("SELECT 1 FROM index_graph WHERE workspace_id=? AND version=? AND specifiers=1", workspace, extractorVersion)) return undefined;
  const rows = store.all(`SELECT next.path FROM index_manifest next LEFT JOIN index_file_cache old
    ON old.workspace_id=? AND old.path=next.path WHERE next.job_id=? AND next.blob IS NOT NULL
    AND (old.signature IS NOT next.signature OR old.version IS NOT ?)
    UNION ALL SELECT old.path FROM index_file_cache old WHERE old.workspace_id=? AND NOT EXISTS
      (SELECT 1 FROM index_manifest next WHERE next.job_id=? AND next.path=old.path AND next.blob IS NOT NULL) LIMIT 129`,
  workspace, job.id, extractorVersion, workspace, job.id);
  return rows.length <= 128 ? rows.map(row => String(row.path)) : undefined;
}

async function stageIndex(store: Store, database: string, job: IndexJob, provider: Provider, lease: string, save: Save,
  options: { root?: string; slots?: number; paths?: string[]; baseline?: Workspace | null; remote?: boolean } = {}) {
  const { root = "", slots = 1, baseline, remote } = options;
  let { paths } = options;
  let mark = performance.now();
  const trace = (stage: string) => {
    if (setting("INDEX_TRACE") !== "1") return;
    const now = performance.now();
    console.error(`index ${job.id.slice(0, 8)} ${paths ? "targeted " : ""}${stage}: ${Math.round(now - mark)} ms`);
    mark = now;
  };
  const scope = await discover(store, job, provider, save, lease, paths);
  trace("discovery");
  if (remote) {
    const remaining = Number(store.get("SELECT count(*) AS total FROM index_manifest WHERE job_id=? AND parsed=0", job.id)?.total);
    ensureQuota(store, job.team, "analysis.files", remaining);
  }
  const { indexed } = await analyze(store, database, job, root, scope, save, slots, provider);
  trace("analysis");
  if (provider.commit && job.workspace) paths = committedChanges(store, job);
  save(() => store.run("UPDATE index_jobs SET stage='dependencies' WHERE id=?", job.id));
  const result = paths ? await mapTargeted(store, job, save, paths, provider.commit ?? baseline?.snapshot ?? null) : await mapFull(store, job, save);
  save(() => store.run("UPDATE index_jobs SET stage='publication' WHERE id=?", job.id));
  trace("dependencies");
  diskBudget(database, 0);
  await yieldThread();
  if (provider.commit) result.snapshot = provider.commit;
  return { result, indexed, trace };
}

/** The GitHub queue owns the lease. Validate it at each checkpoint and publish both records in one transaction. */
export async function runGitHubIndex(store: Store, database: string, job: IndexJob, provider: Provider, lease: string,
  baseline: Workspace, check: () => void, finish: () => void) {
  const save: Save = update => store.transaction(() => { check(); update(); });
  diskBudget(database, 0);
  const { result, trace } = await stageIndex(store, database, job, provider, lease, save, { remote: true });
  save(() => {
    publish(store, job, result, baseline, provider.commit, true);
    finish();
  });
  trace("publication");
}

export async function runNextIndex(database: string, slots = 1) {
  const store = new Store(database);
  try {
    const claim = claimIndex(store, Date.now(), slots);
    if (!claim) return false;
    const { id, lease } = claim;
    const job = indexJob(store, id);
    const row = store.get("SELECT selection,actor,changed_paths AS paths,extracted_version AS version FROM index_jobs WHERE id=?", id)!;
    const save = (update: () => void) => checkpoint(store, id, lease, update);
    let provider: Provider | undefined;
    try {
      scopedOperator(store, job.team, String(row.actor));
      diskBudget(database, 0);
      save(() => {
        if (row.version !== extractorVersion) clearIndexStage(store, id);
        store.run("UPDATE index_jobs SET extracted_version=? WHERE id=?", extractorVersion, id);
      });
      const selection = JSON.parse(String(row.selection)) as IndexSelection;
      if (job.refresh && !job.workspace) throw new Error("This project was removed.");
      const baseline = job.workspace ? store.workspace(job.workspace) : null;
      const requested = row.paths ? JSON.parse(String(row.paths)) as string[] : undefined;
      const paths = job.workspace && requested && isLive(selection) && targetable(store, job.workspace, selection, requested) ? requested : undefined;
      provider = await openProvider(selection);
      const { result, indexed, trace } = await stageIndex(store, database, job, provider, lease, save,
        { root: isLive(selection) ? selection.root : "", slots, paths, baseline });
      const commit = provider.commit;
      if (job.workspace) save(() => {
        scopedOperator(store, job.team, String(row.actor));
        publish(store, job, result, baseline!, commit);
      });
      else await publishNew(store, job, selection, result, indexed, String(row.actor), save, commit);
      trace("publication");
    } catch (error) {
      if (!(error instanceof Interrupted)) {
        if (setting("INDEX_TRACE") === "1") console.error(error);
        const message = error instanceof Error && !(error as NodeJS.ErrnoException).code
          ? error.message : "Indexing could not read or save this project. Check that the source and database are available.";
        try {
          save(() => {
            store.run(`UPDATE index_jobs SET status='failed', lease=NULL, expires_at=NULL, error=? WHERE id=?`, message.slice(0, 600), id);
            // Rows of a new project that was being published are not reusable; a retry publishes again.
            if (store.get("SELECT 1 FROM workspaces WHERE id=? AND staging=1", id)) purgeWorkspace(store, id);
            if (job.workspace && store.get("SELECT 1 FROM workspaces WHERE id=?", job.workspace)) checkedLocal(store, job.workspace, message.slice(0, 600));
          });
        } catch (checkpointError) { if (!(checkpointError instanceof Interrupted)) throw checkpointError; }
      }
    }
    finally { provider?.close(); }
    return true;
  } finally { store.close(); }
}
