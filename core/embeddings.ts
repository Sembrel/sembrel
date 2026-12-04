import { setting } from "./env.ts";
import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { availableParallelism } from "node:os";
import { join, relative } from "node:path";
import { readBlobs } from "./git.ts";
import type { Entity } from "./model.ts";
import { localDirectory, Store } from "./store.ts";

/**
 * Optional local semantic intelligence. Models run on this machine through ONNX Runtime (via Transformers.js); nothing is
 * sent to a provider. Vectors are derived data: one per active concept, keyed by model and a hash of what was embedded,
 * so they are regenerated only when that concept, its cited source location or the model changes. Structural indexing,
 * search and task context never depend on them.
 */
export const semanticModels = {
  "bge-small-en-v1.5": {
    repo: "Xenova/bge-small-en-v1.5", upstream: "https://huggingface.co/BAAI/bge-small-en-v1.5", license: "MIT", dims: 384, dtype: "q8",
    pooling: "cls", query: "Represent this sentence for searching relevant passages: ", downloadMiB: 34,
    summary: "General English retrieval model, small and fast on CPU.",
  },
  "all-minilm-l6-v2": {
    repo: "Xenova/all-MiniLM-L6-v2", upstream: "https://huggingface.co/sentence-transformers/all-MiniLM-L6-v2", license: "Apache-2.0", dims: 384,
    dtype: "q8", pooling: "mean", query: "", downloadMiB: 23, summary: "The smallest option; weaker on code.",
  },
  "jina-embeddings-v2-base-code": {
    repo: "jinaai/jina-embeddings-v2-base-code", upstream: "https://huggingface.co/jinaai/jina-embeddings-v2-base-code", license: "Apache-2.0",
    dims: 768, dtype: "q8", pooling: "mean", query: "", downloadMiB: 157, summary: "Trained on code and documentation; about four times slower.",
  },
} as const;
export type SemanticModel = keyof typeof semanticModels;
export type Backend = "cpu" | "dml" | "webgpu";
export type DeviceSetting = "auto" | Backend;
export const defaultModel: SemanticModel = "bge-small-en-v1.5";
/** Bump when the embedded text or vector encoding changes; every stored vector is then regenerated. */
const encodingVersion = 2;
export const modelKey = (model: SemanticModel) => `${model}@${semanticModels[model].dtype}#${encodingVersion}`;

export interface SemanticSettings {
  enabled: boolean; model: SemanticModel; device: DeviceSetting; threads: number;
  calibration: { model: string; at: number; results: Partial<Record<Backend, number | string>> } | null;
  downloads: Partial<Record<SemanticModel, { at: number; bytes: number; files: { path: string; bytes: number; sha256: string }[] }>>;
}

export function semanticSettings(store: Store): SemanticSettings {
  const row = store.get("SELECT * FROM semantic_settings WHERE id=1");
  const model = row && String(row.model) in semanticModels ? String(row.model) as SemanticModel : defaultModel;
  return {
    enabled: row?.enabled === 1, model, device: (row?.device as DeviceSetting | undefined) ?? "auto", threads: Number(row?.threads ?? 0),
    calibration: typeof row?.calibration === "string" ? JSON.parse(row.calibration) : null,
    downloads: typeof row?.downloads === "string" ? JSON.parse(row.downloads) : {},
  };
}

export function saveSemanticSettings(store: Store, next: Partial<SemanticSettings>) {
  const current = { ...semanticSettings(store), ...next };
  store.run(`INSERT INTO semantic_settings(id,enabled,model,device,threads,calibration,downloads,updated_at) VALUES (1,?,?,?,?,?,?,?)
    ON CONFLICT(id) DO UPDATE SET enabled=excluded.enabled, model=excluded.model, device=excluded.device, threads=excluded.threads,
      calibration=excluded.calibration, downloads=excluded.downloads, updated_at=excluded.updated_at`,
  Number(current.enabled), current.model, current.device, current.threads, current.calibration ? JSON.stringify(current.calibration) : null,
  JSON.stringify(current.downloads), Date.now());
  return current;
}

export const modelDirectory = () => setting("MODEL_DIR") || join(localDirectory(), "models");
const modelPath = (model: SemanticModel) => join(modelDirectory(), ...semanticModels[model].repo.split("/"));
export function modelInstalled(model: SemanticModel) {
  const root = modelPath(model);
  return ["config.json", "tokenizer.json", `onnx/model${semanticModels[model].dtype === "q8" ? "_quantized" : ""}.onnx`]
    .every(file => existsSync(join(root, file)));
}

function files(root: string): string[] {
  if (!existsSync(root)) return [];
  return readdirSync(root, { withFileTypes: true }).flatMap(entry => entry.isDirectory() ? files(join(root, entry.name)) : [join(root, entry.name)]);
}
export function modelStorage() {
  return Object.fromEntries(Object.keys(semanticModels).map(model => [model,
    files(modelPath(model as SemanticModel)).reduce((sum, file) => sum + statSync(file).size, 0)])) as Record<SemanticModel, number>;
}

type Transformers = typeof import("@huggingface/transformers");
let runtime: Promise<Transformers | null> | undefined;
/** The optional runtime. Sembrel installs and runs without it; semantic features then report themselves unavailable. */
export function semanticRuntime() {
  return runtime ??= import("@huggingface/transformers").catch(() => null);
}
export async function availableBackends(): Promise<Backend[]> {
  try {
    const ort = await import("onnxruntime-node");
    const names = new Set(ort.listSupportedBackends().map(backend => backend.name));
    return (["cpu", "dml", "webgpu"] as const).filter(name => names.has(name));
  } catch { return []; }
}

/** Downloads a model into Sembrel's model directory and records file sizes and SHA-256 digests. Callers obtain consent first. */
export async function downloadModel(store: Store, model: SemanticModel) {
  const transformers = await semanticRuntime();
  if (!transformers) throw new Error("The local inference runtime is not installed. Run npm install to add optional dependencies.");
  const spec = semanticModels[model];
  transformers.env.cacheDir = modelDirectory();
  transformers.env.allowRemoteModels = true;
  try {
    const extractor = await transformers.pipeline("feature-extraction", spec.repo, { dtype: spec.dtype, device: "cpu" });
    await extractor.dispose();
  } finally { transformers.env.allowRemoteModels = false; }
  const root = modelPath(model);
  const listed = files(root).map(file => {
    const bytes = readFileSync(file);
    return { path: relative(root, file).replaceAll("\\", "/"), bytes: bytes.length, sha256: createHash("sha256").update(bytes).digest("hex") };
  });
  const settings = semanticSettings(store);
  saveSemanticSettings(store, { downloads: { ...settings.downloads, [model]: { at: Date.now(), bytes: listed.reduce((s, f) => s + f.bytes, 0), files: listed } } });
  return listed;
}

export function removeModel(store: Store, model: SemanticModel) {
  rmSync(modelPath(model), { recursive: true, force: true });
  store.run("DELETE FROM embeddings WHERE model=?", modelKey(model));
  store.run("DELETE FROM semantic_state WHERE model=?", modelKey(model));
  const { [model]: _removed, ...downloads } = semanticSettings(store).downloads;
  void _removed;
  saveSemanticSettings(store, { downloads, ...(semanticSettings(store).model === model ? { enabled: false } : {}) });
  for (const key of [...embedders.keys()]) if (key.startsWith(`${model}|`)) embedders.delete(key);
}

export interface Embedder {
  model: SemanticModel; key: string; backend: Backend; threads: number;
  embed(texts: string[], kind: "query" | "passage"): Promise<Float32Array[]>;
}
const embedders = new Map<string, Promise<Embedder>>();
export const defaultThreads = () => Math.max(1, Math.floor(availableParallelism() / 2));

/** Loads a model for one backend. Only local files are used; a missing model is an error, never a download. */
export function embedder(model: SemanticModel, backend: Backend = "cpu", threads = defaultThreads()): Promise<Embedder> {
  const id = `${model}|${backend}|${threads}`;
  let pending = embedders.get(id);
  if (!pending) {
    pending = (async () => {
      const transformers = await semanticRuntime();
      if (!transformers) throw new Error("The local inference runtime is not installed.");
      if (!modelInstalled(model)) throw new Error("This model has not been downloaded.");
      const spec = semanticModels[model];
      transformers.env.cacheDir = modelDirectory();
      transformers.env.allowRemoteModels = false;
      const extractor = await transformers.pipeline("feature-extraction", spec.repo, {
        dtype: spec.dtype, device: backend, local_files_only: true,
        session_options: { intraOpNumThreads: threads, interOpNumThreads: 1 },
      } as Parameters<typeof transformers.pipeline>[2]);
      return {
        model, key: modelKey(model), backend, threads,
        async embed(texts, kind) {
          if (!texts.length) return [];
          const input = kind === "query" && spec.query ? texts.map(text => spec.query + text) : texts;
          const output = await extractor(input, { pooling: spec.pooling, normalize: true });
          const data = output.data as Float32Array;
          return texts.map((_, index) => data.slice(index * spec.dims, (index + 1) * spec.dims));
        },
      } satisfies Embedder;
    })();
    pending.catch(() => embedders.delete(id));
    embedders.set(id, pending);
  }
  return pending;
}

/**
 * The backend a setting resolves to. Auto chooses an accelerator only when this machine's calibration measured it at
 * least 25% faster than CPU for the selected model; otherwise CPU.
 */
export function resolveBackend(settings: SemanticSettings, available: Backend[]): { backend: Backend; reason: string } {
  if (settings.device !== "auto") {
    return available.includes(settings.device) ? { backend: settings.device, reason: "Selected in settings" }
      : { backend: "cpu", reason: `${settings.device} is unavailable in this runtime; using CPU` };
  }
  const results = settings.calibration?.model === settings.model ? settings.calibration.results : undefined;
  const cpu = typeof results?.cpu === "number" ? results.cpu : undefined;
  let best: { backend: Backend; ms: number } | undefined;
  for (const backend of ["dml", "webgpu"] as const) {
    const ms = results?.[backend];
    if (cpu && typeof ms === "number" && available.includes(backend) && ms <= cpu * 0.75 && (!best || ms < best.ms)) best = { backend, ms };
  }
  return best ? { backend: best.backend, reason: `Measured ${Math.round(cpu! / best.ms * 10) / 10}× faster than CPU on this machine` }
    : { backend: "cpu", reason: results ? "No accelerator measured at least 25% faster than CPU" : "Not calibrated; CPU is the reliable default" };
}

/** The embedder a setting resolves to, falling back to CPU when an accelerator cannot start. */
export async function activeEmbedder(settings: SemanticSettings) {
  const threads = settings.threads || defaultThreads();
  const choice = resolveBackend(settings, await availableBackends());
  try {
    let active = await embedder(settings.model, choice.backend, threads);
    const result = { embedder: active, reason: choice.reason };
    if (choice.backend === "cpu") return result;
    result.embedder = {
      ...active,
      get backend() { return active.backend; },
      async embed(texts, kind) {
        try { return await active.embed(texts, kind); }
        catch (error) {
          if (active.backend === "cpu") throw error;
          active = await embedder(settings.model, "cpu", threads);
          result.reason = `${choice.backend} failed during inference; using CPU`;
          return active.embed(texts, kind);
        }
      },
    };
    return result;
  }
  catch (error) {
    if (choice.backend === "cpu") throw error;
    return { embedder: await embedder(settings.model, "cpu", threads), reason: `${choice.backend} failed to start (${(error as Error).message.slice(0, 120)}); using CPU` };
  }
}

const calibrationText = (index: number) => `export async function handler${index}(request: Request, store: Store) {
  const user = await authorize(request, "billing:${index}");
  const invoices = store.all("SELECT * FROM invoices WHERE team_id=? AND status=?", user.team, "open");
  for (const invoice of invoices) if (invoice.total > limit(user)) throw new Error("Invoice exceeds the approved limit.");
  return Response.json({ queued: invoices.length });
}`;

/** Measures milliseconds per passage for each available backend with the selected model, on this machine. */
export async function calibrate(store: Store) {
  const settings = semanticSettings(store);
  const results: Partial<Record<Backend, number | string>> = {};
  const texts = Array.from({ length: 32 }, (_, index) => calibrationText(index));
  for (const backend of await availableBackends()) {
    try {
      const model = await embedder(settings.model, backend, settings.threads || defaultThreads());
      await model.embed(texts.slice(0, 4), "passage");
      const started = performance.now();
      await model.embed(texts, "passage");
      results[backend] = Math.round((performance.now() - started) / texts.length * 100) / 100;
    } catch (error) { results[backend] = `Failed: ${(error as Error).message.slice(0, 160)}`; }
  }
  return saveSemanticSettings(store, { calibration: { model: settings.model, at: Date.now(), results } }).calibration!;
}

/* Vectors are normalized, so they are stored as int8 with one float scale (388 bytes for 384 dimensions). */
function encode(vector: Float32Array) {
  let max = 0;
  for (const value of vector) max = Math.max(max, Math.abs(value));
  const buffer = Buffer.alloc(4 + vector.length);
  buffer.writeFloatLE(max || 1, 0);
  for (let index = 0; index < vector.length; index++) buffer.writeInt8(Math.round(vector[index] / (max || 1) * 127), 4 + index);
  return buffer;
}
function decodeInto(buffer: Uint8Array, target: Float32Array, offset: number, dims: number) {
  const view = new DataView(buffer.buffer, buffer.byteOffset, buffer.byteLength);
  const scale = view.getFloat32(0, true) / 127;
  for (let index = 0; index < dims; index++) target[offset + index] = view.getInt8(4 + index) * scale;
}

/** What is embedded for a concept: its name, kind, intent and observation, location, and an excerpt of the cited source. */
export function conceptText(entity: Entity, excerpt = "") {
  const source = entity.sources[0];
  return [`${entity.kind}: ${entity.name}`, source ? `${source.path}` : "", entity.expected, entity.description, entity.observed, excerpt]
    .filter(Boolean).join("\n").slice(0, 1_000);
}
const conceptHash = (entity: Entity, key: string) => createHash("sha256").update(JSON.stringify([key, entity.kind, entity.name, entity.expected,
  entity.description, entity.observed, entity.sources[0]?.path, entity.sources[0]?.blob, entity.sources[0]?.line])).digest("hex");

/** Source excerpts for a batch, from retained content or the repository's immutable Git objects. */
function excerpts(store: Store, workspace: string, batch: Entity[]) {
  const project = store.workspace(workspace);
  const text = new Map<string, string>();
  const committed: { path: string; blob: string; size: number }[] = [];
  for (const entity of batch) {
    const source = entity.sources[0];
    if (!source || text.has(source.blob)) continue;
    const kept = store.get("SELECT content FROM source_blobs WHERE workspace_id=? AND blob=?", workspace, source.blob)?.content;
    if (typeof kept === "string") text.set(source.blob, kept);
    else if (project.repo && source.commit && /^[a-f0-9]{40,64}$/.test(source.blob)) {
      const size = store.get("SELECT json_extract(data,'$.size') AS size FROM file_index WHERE workspace_id=? AND blob=? LIMIT 1", workspace, source.blob)?.size;
      if (typeof size === "number") committed.push({ path: source.path, blob: source.blob, size });
    }
  }
  if (committed.length && project.repo) {
    try { for (const [blob, content] of readBlobs(project.repo, committed)) text.set(blob, content); }
    catch { /* The repository moved or lost objects; embed without an excerpt. */ }
  }
  return (entity: Entity) => {
    const source = entity.sources[0], content = source && text.get(source.blob);
    if (!content) return "";
    const lines = content.split("\n");
    return lines.slice(Math.max(0, source.line - 2), source.line + 16).join("\n").slice(0, 600);
  };
}

const stampOf = (store: Store, workspace: string) => {
  const row = store.get("SELECT count(*) AS n, max(updated_at) AS at FROM entities WHERE workspace_id=? AND archived_at IS NULL", workspace);
  return `${row?.n}:${row?.at}`;
};

export interface SemanticProgress { model: string; status: string; total: number; done: number; error: string | null;
  startedAt: number | null; updatedAt: number | null; backend: Backend | null }
export function semanticProgress(store: Store, workspace: string, model: SemanticModel): SemanticProgress | null {
  const row = store.get("SELECT * FROM semantic_state WHERE workspace_id=? AND model=?", workspace, modelKey(model));
  if (!row) return null;
  // A pass that stopped updating (the worker was closed) is waiting, not running.
  const fresh = row.status === "ready" && row.stamp !== stampOf(store, workspace) ? "pending"
    : row.status === "running" && Number(row.updated_at) < Date.now() - 30_000 ? "pending" : String(row.status);
  return { model, status: fresh, total: Number(row.total), done: Number(row.done), error: row.error === null ? null : String(row.error),
    startedAt: row.started_at === null ? null : Number(row.started_at), updatedAt: Number(row.updated_at),
    backend: row.backend as Backend | null };
}

export function retrySemantic(store: Store, workspace: string) {
  const settings = semanticSettings(store);
  if (!settings.enabled || !modelInstalled(settings.model)) throw new Error("Enable an installed model before retrying.");
  store.run("UPDATE semantic_state SET status='pending',error=NULL WHERE workspace_id=? AND model=? AND status='failed'",
    workspace, modelKey(settings.model));
}

/**
 * Brings one repository's vectors up to date, a bounded batch at a time. Returns when everything is current, when the
 * time budget is spent, or when `keepGoing` says to stop (settings changed, structural work arrived). Safe to interrupt:
 * progress is the stored vectors themselves.
 */
export async function indexSemantic(store: Store, workspace: string, model: Embedder,
  options: { budgetMs?: number; batch?: number; keepGoing?: () => boolean } = {}) {
  const { budgetMs = Infinity, batch = 32, keepGoing = () => true } = options;
  const started = performance.now(), key = model.key, stamp = stampOf(store, workspace);
  const state = store.get("SELECT stamp,status,started_at FROM semantic_state WHERE workspace_id=? AND model=?", workspace, key);
  if (state?.status === "ready" && state.stamp === stamp) return { complete: true, embedded: 0 };
  const total = Number(store.get("SELECT count(*) AS n FROM entities WHERE workspace_id=? AND archived_at IS NULL", workspace)?.n);
  const now = Date.now();
  store.run(`INSERT INTO semantic_state(workspace_id,model,stamp,total,done,status,error,started_at,updated_at,backend) VALUES (?,?,NULL,?,0,'running',NULL,?,?,?)
    ON CONFLICT(workspace_id,model) DO UPDATE SET total=excluded.total, status='running', error=NULL,
      started_at=coalesce(semantic_state.started_at, excluded.started_at), updated_at=excluded.updated_at, backend=excluded.backend`,
  workspace, key, total, now, now, model.backend);
  const existing = store.prepare("SELECT hash FROM embeddings WHERE workspace_id=? AND model=? AND entity_id=?");
  const write = store.prepare("INSERT OR REPLACE INTO embeddings VALUES (?,?,?,?,?)");
  let done = 0, embedded = 0, cursor = "";
  const page = store.prepare(`SELECT id FROM entities WHERE workspace_id=? AND archived_at IS NULL AND id>? ORDER BY id LIMIT 256`);
  for (;;) {
    const ids = page.all(workspace, cursor).map(row => String(row.id));
    if (!ids.length) break;
    cursor = ids.at(-1)!;
    const entities = ids.map(id => store.entity(workspace, id));
    const stale: { entity: Entity; hash: string }[] = [];
    for (const entity of entities) {
      const hash = conceptHash(entity, key);
      if (existing.get(workspace, key, entity.id)?.hash === hash) done++;
      else stale.push({ entity, hash });
    }
    // Batches of similar length waste little work on padding, which dominates the cost of mixed-length batches.
    const excerpt = stale.length ? excerpts(store, workspace, stale.map(item => item.entity)) : () => "";
    const texts = stale.map(item => ({ ...item, text: conceptText(item.entity, excerpt(item.entity)) })).sort((a, b) => a.text.length - b.text.length);
    for (let offset = 0; offset < texts.length; offset += batch) {
      if (!keepGoing() || performance.now() - started > budgetMs) {
        store.run("UPDATE semantic_state SET done=?, status='pending', updated_at=? WHERE workspace_id=? AND model=?", done, Date.now(), workspace, key);
        return { complete: false, embedded };
      }
      const slice = texts.slice(offset, offset + batch);
      const vectors = await model.embed(slice.map(item => item.text), "passage");
      if (!keepGoing()) {
        store.run("UPDATE semantic_state SET status='pending', updated_at=? WHERE workspace_id=? AND model=?", Date.now(), workspace, key);
        return { complete: false, embedded };
      }
      store.transaction(() => {
        slice.forEach((item, index) => write.run(workspace, key, item.entity.id, item.hash, encode(vectors[index])));
        done += slice.length; embedded += slice.length;
        store.run("UPDATE semantic_state SET done=?, updated_at=?, backend=? WHERE workspace_id=? AND model=?",
          done, Date.now(), model.backend, workspace, key);
      });
    }
  }
  store.transaction(() => {
    store.run(`DELETE FROM embeddings WHERE workspace_id=? AND model=? AND entity_id NOT IN
      (SELECT id FROM entities WHERE workspace_id=? AND archived_at IS NULL)`, workspace, key, workspace);
    store.run("UPDATE semantic_state SET stamp=?, done=?, total=?, status='ready', updated_at=? WHERE workspace_id=? AND model=?",
      stamp, done, done, Date.now(), workspace, key);
  });
  vectorCache.delete(JSON.stringify([store.cacheNamespace, workspace, key]));
  return { complete: true, embedded };
}

const vectorCache = new Map<string, { version: string; ids: string[]; vectors: Float32Array; dims: number }>();
/** Cosine similarity against every stored concept vector of one repository, best first. */
export function semanticSearch(store: Store, workspace: string, model: SemanticModel, query: Float32Array, limit = 60) {
  const key = modelKey(model), dims = semanticModels[model].dims, id = JSON.stringify([store.cacheNamespace, workspace, key]);
  const version = String(store.get("SELECT updated_at FROM semantic_state WHERE workspace_id=? AND model=?", workspace, key)?.updated_at ?? "");
  let cached = vectorCache.get(id);
  if (!cached || cached.version !== version) {
    const rows = store.all("SELECT entity_id, vector FROM embeddings WHERE workspace_id=? AND model=?", workspace, key);
    const vectors = new Float32Array(rows.length * dims);
    rows.forEach((row, index) => decodeInto(row.vector as unknown as Uint8Array, vectors, index * dims, dims));
    cached = { version, ids: rows.map(row => String(row.entity_id)), vectors, dims };
  }
  vectorCache.delete(id);
  vectorCache.set(id, cached);
  while (vectorCache.size > 4) vectorCache.delete(vectorCache.keys().next().value!);
  const scores: { id: string; similarity: number }[] = [];
  for (let row = 0; row < cached.ids.length; row++) {
    let dot = 0;
    for (let index = 0, base = row * dims; index < dims; index++) dot += cached.vectors[base + index] * query[index];
    scores.push({ id: cached.ids[row], similarity: dot });
  }
  return scores.sort((a, b) => b.similarity - a.similarity).slice(0, limit);
}

/** Everything the Performance and Intelligence settings show: configuration, installed models, storage and real backends. */
export async function intelligenceStatus(store: Store, workspace?: string) {
  const settings = semanticSettings(store);
  const backends = await availableBackends();
  const runtime = Boolean(await semanticRuntime());
  const storage = modelStorage();
  const vectors = store.get("SELECT count(*) AS n, coalesce(sum(length(vector)),0) AS bytes FROM embeddings WHERE model=?", modelKey(settings.model));
  return {
    settings: { ...settings, downloads: undefined }, runtime, backends,
    preferred: runtime && settings.enabled && modelInstalled(settings.model) ? resolveBackend(settings, backends) : null,
    defaultThreads: defaultThreads(), directory: modelDirectory(),
    models: Object.entries(semanticModels).map(([id, spec]) => ({ id: id as SemanticModel, ...spec, installed: modelInstalled(id as SemanticModel),
      storage: storage[id as SemanticModel], download: settings.downloads[id as SemanticModel] ?? null })),
    vectors: { count: Number(vectors?.n), bytes: Number(vectors?.bytes) },
    progress: workspace ? semanticProgress(store, workspace, settings.model) : null,
  };
}

export type SemanticQuery = { model: SemanticModel; vector: Float32Array; backend: Backend };
/**
 * The task's vector, when semantic intelligence is enabled, its model is present and this repository has vectors.
 * Returns null otherwise, and on any inference failure, so retrieval falls back to lexical and structural ranking.
 */
export async function semanticQuery(store: Store, workspace: string, task: string): Promise<SemanticQuery | null> {
  try {
    const settings = semanticSettings(store);
    if (!settings.enabled || !modelInstalled(settings.model)) return null;
    if (semanticProgress(store, workspace, settings.model)?.status !== "ready") return null;
    if (!store.get("SELECT 1 FROM embeddings WHERE workspace_id=? AND model=? LIMIT 1", workspace, modelKey(settings.model))) return null;
    const { embedder: model } = await activeEmbedder(settings);
    const [vector] = await model.embed([task], "query");
    if (semanticProgress(store, workspace, settings.model)?.status !== "ready") return null;
    return { model: settings.model, vector, backend: model.backend };
  } catch { return null; }
}

/** One background pass for the local worker: the next repository with stale vectors, within a time budget. */
export async function runSemanticWork(database: string, budgetMs = 4_000, idle: () => boolean = () => true) {
  const store = new Store(database);
  try {
    const settings = semanticSettings(store);
    if (!settings.enabled || !modelInstalled(settings.model)) return false;
    const key = modelKey(settings.model);
    const candidates = store.all(`SELECT w.id FROM workspaces w LEFT JOIN semantic_state s ON s.workspace_id=w.id AND s.model=?
      WHERE w.staging=0 ORDER BY s.status='ready', s.updated_at`, key).map(row => String(row.id));
    for (const workspace of candidates) {
      const state = semanticProgress(store, workspace, settings.model);
      // A failed repository is retried after ten minutes rather than on every idle tick.
      if (state?.status === "ready" || (state?.status === "failed" && (state.updatedAt ?? 0) > Date.now() - 600_000)) continue;
      const still = () => {
        const current = semanticSettings(store);
        return idle() && current.enabled && current.model === settings.model && modelInstalled(settings.model);
      };
      try {
        const { embedder: model } = await activeEmbedder(settings);
        if (still()) await indexSemantic(store, workspace, model, { budgetMs, keepGoing: still });
      }
      catch (error) {
        if (still()) store.run(`INSERT INTO semantic_state(workspace_id,model,total,done,status,error,updated_at)
          VALUES (?,?,0,0,'failed',?,?) ON CONFLICT(workspace_id,model) DO UPDATE SET
          status='failed',error=excluded.error,updated_at=excluded.updated_at,backend=NULL`, workspace, key,
        (error as Error).message.slice(0, 400), Date.now());
      }
      return true;
    }
    return false;
  } finally { store.close(); }
}
