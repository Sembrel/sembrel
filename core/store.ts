import { randomUUID } from "node:crypto";
import { mkdirSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { setting } from "./env.ts";
import { GraphMap } from "./graph-delivery.ts";
import type { SQLInputValue } from "node:sqlite";
import { migrations, rebuild } from "./migrations.ts";
import { pendingReviewCounts } from "./review-records.ts";
import type { Entity, Proposal, Relationship, Revision, SyncRun, Workspace, WorkspaceData } from "./model.ts";

type Row = Record<string, string | number | null>;
const workspaceQuery = `SELECT id, name, repo, commit_id AS 'commit', demo, synced_at AS syncedAt, team_id AS team,
  source_snapshot AS snapshot, coalesce(source_mode, CASE WHEN demo=1 THEN 'sample' WHEN repo IS NOT NULL THEN 'committed'
    WHEN EXISTS (SELECT 1 FROM github_repositories WHERE workspace_id=workspaces.id) THEN 'remote' ELSE 'detached' END) AS sourceMode
  , (SELECT display_name FROM project_appearance WHERE workspace_id=workspaces.id) AS displayName
  , (SELECT icon_mode FROM project_appearance WHERE workspace_id=workspaces.id) AS iconMode
  , (SELECT emoji FROM project_appearance WHERE workspace_id=workspaces.id) AS emoji
  , (SELECT version FROM project_appearance WHERE workspace_id=workspaces.id) AS appearanceVersion
  , (SELECT checked_at FROM project_appearance WHERE workspace_id=workspaces.id) AS appearanceScan
  FROM workspaces`;
const entityQuery = `SELECT id, kind, name, description, expected, observed, sources, verification,
  parent_id AS parentId, version, updated_at AS updatedAt, category, archived_at AS archivedAt, merged_into AS mergedInto,
  extractor_key IS NOT NULL AS extracted FROM entities`;
const toEntity = (row: Row) => {
  const { category, archivedAt, mergedInto, extracted, ...rest } = row;
  return { ...rest, sources: JSON.parse(String(row.sources)), category: category ?? null, extracted: Boolean(extracted),
    ...(archivedAt ? { archivedAt, mergedInto } : {}) } as unknown as Entity;
};
const proposalQuery = `SELECT id, entity_id AS entityId, origin, status, summary, patch, base_version AS baseVersion,
  created_at AS createdAt, deferred_until AS deferredUntil, edit_version AS editVersion FROM proposals`;

// Next's page and route-handler bundles can evaluate this module separately in the same server process.
const graphGlobals = globalThis as typeof globalThis & { semaGraphCache?: Map<string, GraphMap> };
const graphCache = graphGlobals.semaGraphCache ??= new Map<string, GraphMap>();

export function databasePath(root = process.cwd()) {
  const configured = setting("DB");
  if (configured) return resolve(/* turbopackIgnore: true */ configured);

  const current = resolve(/* turbopackIgnore: true */ root, ".sembrel/sembrel.sqlite");
  const legacy = resolve(/* turbopackIgnore: true */ root, ".sema/sema.sqlite");
  const stat = (path: string) => statSync(/* turbopackIgnore: true */ path, { throwIfNoEntry: false });
  const present = (path: string) => {
    const file = stat(path);
    if (file && !file.isFile()) throw new Error(`The database path is not a file: ${path}`);
    if (!file && ["-wal", "-shm", "-journal"].some(suffix => stat(path + suffix))) {
      throw new Error(`SQLite recovery files exist without their database: ${path}. Restore the database before starting Sembrel.`);
    }
    return Boolean(file);
  };
  const hasCurrent = present(current), hasLegacy = present(legacy);
  if (hasCurrent && hasLegacy) throw new Error("Both default databases exist. Set SEMBREL_DB to the database you want to open.");
  if (hasLegacy) return legacy;
  if (hasCurrent) return current;
  // The browser key or downloaded models can predate the first database open.
  return stat(`${legacy}.key`) || stat(join(dirname(legacy), "models")) ? legacy : current;
}

export function localDirectory() {
  return dirname(databasePath());
}

export class Store {
  private db: DatabaseSync;
  readonly cacheNamespace: string;
  private graphNamespace: string | null;

  constructor(path = databasePath()) {
    this.graphNamespace = path === ":memory:" ? null : resolve(path);
    this.cacheNamespace = this.graphNamespace ?? randomUUID();
    if (path !== ":memory:") mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
    this.db = new DatabaseSync(path, { timeout: 5_000 });
    this.db.exec("PRAGMA busy_timeout=5000");
    const version = () => Number(this.get("PRAGMA user_version")?.user_version);
    if (version() > migrations.length) {
      this.close();
      throw new Error("This database was created by a newer version of Sembrel.");
    }
    try {
      for (let index = version(); index < migrations.length; index++) {
        const relaxed = migrations[index].startsWith(rebuild);
        // SQLite ignores foreign_keys changes inside a transaction, so toggle it around table rebuilds.
        if (relaxed) this.db.exec("PRAGMA foreign_keys=OFF");
        try {
          this.transaction(() => {
            if (version() !== index) return;
            this.db.exec(migrations[index]);
            if (relaxed && this.all("PRAGMA foreign_key_check").length) throw new Error("A database migration found inconsistent references.");
            this.db.exec(`PRAGMA user_version=${index + 1}`);
          });
        } finally {
          if (relaxed) this.db.exec("PRAGMA foreign_keys=ON");
        }
      }
    } catch (error) {
      this.close();
      throw error;
    }
  }

  close() { this.db.close(); }

  all(sql: string, ...values: SQLInputValue[]): Row[] {
    return this.db.prepare(sql).all(...values).map(row => ({ ...row })) as Row[];
  }

  get(sql: string, ...values: SQLInputValue[]): Row | undefined {
    const row = this.db.prepare(sql).get(...values);
    return row ? { ...row } as Row : undefined;
  }

  run(sql: string, ...values: SQLInputValue[]) {
    return this.db.prepare(sql).run(...values);
  }

  prepare(sql: string) { return this.db.prepare(sql); }

  private depth = 0;

  /** Exercises synchronous database mutations and discards them before returning their result. */
  preview<T>(callback: () => T): T {
    if (!this.depth) throw new Error("Preview requires an enclosing transaction.");
    this.db.exec("SAVEPOINT write_preview");
    try { return callback(); }
    finally { this.db.exec("ROLLBACK TO write_preview; RELEASE write_preview"); }
  }

  /** Runs callback atomically. Nested calls join the outer transaction, whose outcome decides both. */
  transaction<T>(callback: () => T, write = true): T {
    if (this.depth) {
      this.depth++;
      try { return callback(); } finally { this.depth--; }
    }
    this.db.exec(write ? "BEGIN IMMEDIATE" : "BEGIN");
    this.depth = 1;
    try {
      const result = callback();
      this.db.exec("COMMIT");
      return result;
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    } finally {
      this.depth = 0;
    }
  }

  workspaces() {
    return this.all(`${workspaceQuery} WHERE staging=0 ORDER BY demo, name COLLATE NOCASE, id`) as unknown as Workspace[];
  }

  teamWorkspaces(team: string) {
    return this.all(`${workspaceQuery} WHERE team_id=? AND staging=0 ORDER BY demo, name COLLATE NOCASE, id`, team) as unknown as Workspace[];
  }

  workspace(id: string) {
    const workspace = this.get(`${workspaceQuery} WHERE id=?`, id) as unknown as Workspace | undefined;
    if (!workspace) throw new Error("Workspace not found.");
    return workspace;
  }

  /** Active entities. Archived and merged entities are kept for history but excluded unless requested. */
  entities(workspace: string, includeArchived = false) {
    return this.all(`${entityQuery} WHERE workspace_id=? ${includeArchived ? "" : "AND archived_at IS NULL"}
      ORDER BY name COLLATE NOCASE, id`, workspace).map(toEntity);
  }

  entity(workspace: string, id: string, includeArchived = false) {
    const row = this.get(`${entityQuery} WHERE workspace_id=? AND id=? ${includeArchived ? "" : "AND archived_at IS NULL"}`, workspace, id);
    if (!row) throw new Error("Knowledge entity not found in this workspace.");
    return toEntity(row);
  }

  extractedEntity(workspace: string, key: string) {
    const row = this.get(`${entityQuery} WHERE workspace_id=? AND extractor_key=?`, workspace, key);
    return row && toEntity(row);
  }

  conceptReferences(workspace: string, ids: string[]) {
    if (!ids.length) return [];
    return this.all(`SELECT id, name, kind FROM entities
      WHERE workspace_id=? AND archived_at IS NULL AND id IN (SELECT value FROM json_each(?))`,
    workspace, JSON.stringify([...new Set(ids)])) as Pick<Entity, "id" | "name" | "kind">[];
  }

  /** The repository-only review inbox needs the touched concepts and their visible dependent previews. */
  repositoryReviewData(workspace: Workspace, proposals: Proposal[], includeRequirements: boolean): WorkspaceData {
    const ids = [...new Set(proposals.map(item => item.entityId))];
    const targets = JSON.stringify(ids);
    const relationships = this.all(`SELECT related.value AS entry FROM json_each(?) target
      JOIN json_each((SELECT json_group_array(json_object('from', source_id, 'to', target_id, 'label', label, 'origin', origin))
        FROM (SELECT edge.source_id, edge.target_id, edge.label, min(edge.origin) AS origin
          FROM relationships edge JOIN entities e ON e.workspace_id=edge.workspace_id AND e.id=edge.source_id
          WHERE edge.workspace_id=? AND edge.target_id=target.value AND e.archived_at IS NULL
          GROUP BY edge.source_id ORDER BY origin,edge.source_id LIMIT 5))) related`, targets, workspace.id)
      .map(row => JSON.parse(String(row.entry)) as Relationship);
    const requirements = !ids.length || !includeRequirements ? [] : this.all(`WITH targets(id) AS (SELECT value FROM json_each(?))
      SELECT requirement.id, NULL AS 'from', NULL AS 'to', NULL AS label FROM targets
      JOIN entities requirement ON requirement.workspace_id=? AND requirement.parent_id=targets.id
      WHERE requirement.kind='requirement' AND requirement.verification='verified' AND requirement.archived_at IS NULL
      UNION ALL
      SELECT requirement.id, edge.source_id, edge.target_id, edge.label FROM targets
      JOIN relationships edge ON edge.workspace_id=? AND edge.source_id=targets.id AND edge.origin='manual'
      JOIN entities requirement ON requirement.workspace_id=edge.workspace_id AND requirement.id=edge.target_id
      WHERE requirement.kind='requirement' AND requirement.verification='verified' AND requirement.archived_at IS NULL
      UNION ALL
      SELECT requirement.id, edge.source_id, edge.target_id, edge.label FROM targets
      JOIN relationships edge ON edge.workspace_id=? AND edge.target_id=targets.id AND edge.origin='manual'
      JOIN entities requirement ON requirement.workspace_id=edge.workspace_id AND requirement.id=edge.source_id
      WHERE requirement.kind='requirement' AND requirement.verification='verified' AND requirement.archived_at IS NULL`,
    targets, workspace.id, workspace.id, workspace.id);
    const displayed = JSON.stringify([...new Set([...ids, ...relationships.map(edge => edge.from), ...requirements.map(item => String(item.id))])]);
    const entities = this.all(`${entityQuery} WHERE workspace_id=? AND archived_at IS NULL
      AND id IN (SELECT value FROM json_each(?)) ORDER BY name COLLATE NOCASE, id`, workspace.id, displayed).map(toEntity);
    relationships.push(...requirements.flatMap(item => item.from === null ? [] : [
      { from: String(item.from), to: String(item.to), label: String(item.label), origin: "manual" as const },
    ]));
    return { workspace, entities, relationships, proposals, syncs: this.syncRuns(workspace.id), revisions: [] };
  }

  archivedEntities(workspace: string) {
    return this.all(`${entityQuery} WHERE workspace_id=? AND archived_at IS NOT NULL
      ORDER BY name COLLATE NOCASE, id LIMIT 200`, workspace).map(toEntity);
  }

  pendingObservation(workspace: string, id: string) {
    const row = this.get(`${proposalQuery} WHERE workspace_id=? AND entity_id=? AND origin='repository' AND status='pending' ORDER BY rowid DESC LIMIT 1`,
      workspace, id);
    return row ? { ...row, patch: JSON.parse(String(row.patch)) } as Proposal : undefined;
  }

  conceptsPage(workspace: string, query: string, offset = 0, limit = 40) {
    const terms = query.trim().toLowerCase().split(/\s+/).filter(Boolean).slice(0, 16);
    // instr treats wildcard characters literally. Rows are bounded before source metadata is decoded.
    const where = terms.map(() => `AND instr(lower(id || ' ' || kind || ' ' || name || ' ' || description || ' ' ||
      expected || ' ' || observed || ' ' || sources), ?) > 0`).join(" ");
    return this.all(`SELECT id,kind,name,verification, json_extract(sources,'$[0].path') AS path
      FROM entities WHERE workspace_id=? AND archived_at IS NULL ${where}
      ORDER BY extractor_key IS NOT NULL, name COLLATE NOCASE, id LIMIT ? OFFSET ?`,
    workspace, ...terms, limit, offset) as { id: string; kind: Entity["kind"]; name: string; verification: Entity["verification"]; path: string | null }[];
  }

  largeAtlas(workspace: string, query: string, page: number) {
    return this.transaction(() => {
      const size = 40;
      const results = this.conceptsPage(workspace, query, page * size, size + 1);
      const counts = this.all("SELECT kind,count(*) AS total FROM entities WHERE workspace_id=? AND archived_at IS NULL GROUP BY kind", workspace);
      return { results: results.slice(0, size), more: results.length > size, page, query,
        counts: counts.map(row => ({ kind: String(row.kind) as Entity["kind"], total: Number(row.total) })),
        approved: Number(this.get(`SELECT count(*) AS total FROM entities WHERE workspace_id=? AND kind='requirement'
          AND verification='verified' AND archived_at IS NULL`, workspace)?.total),
        pending: pendingReviewCounts(this, workspace).total,
        files: Number(this.get("SELECT indexed FROM sync_runs WHERE workspace_id=? ORDER BY id DESC LIMIT 1", workspace)?.indexed ?? 0),
      };
    }, false);
  }

  relationships(workspace: string) {
    // Most repositories have nothing archived; skipping the per-edge check then halves the cost on large graphs.
    const archived = this.get("SELECT 1 FROM entities WHERE workspace_id=? AND archived_at IS NOT NULL LIMIT 1", workspace);
    return this.all(`SELECT source_id AS 'from', target_id AS 'to', label, origin FROM relationships edge
      WHERE workspace_id=? ${archived ? `AND NOT EXISTS (SELECT 1 FROM entities e WHERE e.workspace_id=edge.workspace_id
        AND e.id IN (edge.source_id, edge.target_id) AND e.archived_at IS NOT NULL)` : ""}
      ORDER BY origin, source_id, target_id, label`, workspace) as unknown as Relationship[];
  }

  /** All proposals, or every pending one plus the most recent `recent` reviewed ones. */
  proposals(workspace: string, recent?: number) {
    const filter = recent === undefined ? "" : `AND (status='pending' OR rowid IN (SELECT rowid FROM proposals
      WHERE workspace_id=? AND status<>'pending' ORDER BY rowid DESC LIMIT ?))`;
    return this.all(`${proposalQuery} WHERE workspace_id=? ${filter} ORDER BY rowid DESC`,
      ...(recent === undefined ? [workspace] : [workspace, workspace, recent]))
      .map(row => ({ ...row, patch: JSON.parse(String(row.patch)) }) as Proposal);
  }

  proposal(workspace: string, id: string) {
    const row = this.get(`${proposalQuery} WHERE workspace_id=? AND id=?`, workspace, id);
    if (!row) throw new Error("Proposal not found.");
    return { ...row, patch: JSON.parse(String(row.patch)) } as Proposal;
  }

  data(workspace: string, entityId?: string): WorkspaceData {
    return this.transaction(() => ({
      workspace: this.workspace(workspace), entities: this.entities(workspace),
      relationships: this.relationships(workspace), proposals: this.proposals(workspace, 200),
      revisions: entityId === undefined ? [] : this.all(
        `SELECT entity_id AS entityId, version, reason, created_at AS createdAt, snapshot FROM revisions
        WHERE workspace_id=? AND entity_id=? ORDER BY version DESC`, workspace, entityId
      ).map(row => ({ ...row, snapshot: JSON.parse(String(row.snapshot)) }) as Revision),
      syncs: this.syncRuns(workspace),
    }), false);
  }

  syncRuns(workspace: string) {
    return this.all(`SELECT CASE WHEN content_snapshot=0 THEN revision_id END AS 'commit',
        CASE WHEN content_snapshot=1 THEN revision_id END AS snapshot, changed, indexed, created_at AS createdAt FROM sync_runs
        WHERE workspace_id=? ORDER BY id DESC LIMIT 20`, workspace) as unknown as SyncRun[];
  }

  graphData(workspace: string): WorkspaceData {
    return this.transaction(() => ({ workspace: this.workspace(workspace), entities: [], relationships: [], proposals: [], revisions: [], syncs: [],
      graphOverview: this.graphMap(workspace)!.overview }), false);
  }

  /** Read in the same transaction as repository authorization. A stale client gets no slice from a different layout. */
  graphMap(workspace: string, expected?: number) {
    const row = this.get("SELECT graph_version FROM workspaces WHERE id=? AND staging=0", workspace);
    const version = Number(row?.graph_version);
    if (!row || (expected !== undefined && expected !== version)) return null;
    const key = this.graphNamespace && JSON.stringify([this.graphNamespace, workspace]);
    const cached = key ? graphCache.get(key) : undefined;
    if (key) graphCache.delete(key);
    const graph = cached?.overview.version === version ? cached : new GraphMap(version, this.graphEntities(workspace), this.relationships(workspace));
    if (key) {
      let retained = graph.overview.concepts;
      for (const model of graphCache.values()) retained += model.overview.concepts;
      while (graphCache.size && (graphCache.size >= 4 || retained > 160_000)) {
        const oldest = graphCache.keys().next().value!;
        retained -= graphCache.get(oldest)!.overview.concepts;
        graphCache.delete(oldest);
      }
      graphCache.set(key, graph);
    }
    return graph;
  }

  private graphEntities(workspace: string): Entity[] {
    return this.all(`SELECT id,kind,name,parent_id AS parentId,verification,extractor_key IS NOT NULL AS extracted,
      substr(coalesce(nullif(description,''),observed),1,161) AS observed,
      json_array(json_extract(sources,'$[0]'),json_extract(sources,'$[1]'),json_extract(sources,'$[2]')) AS sources
      FROM entities WHERE workspace_id=? AND archived_at IS NULL ORDER BY name COLLATE NOCASE,id`, workspace)
      .map(row => ({ ...row, extracted: Boolean(row.extracted), sources: JSON.parse(String(row.sources)).filter(Boolean),
        expected: "", description: "", updatedAt: "", version: 0 } as Entity));
  }

  writeEntity(workspace: string, entity: Entity, reason: string, key?: string) {
    this.entityWriter()(workspace, entity, reason, key);
  }

  entityWriter() {
    const write = this.prepare(`INSERT INTO entities (workspace_id, id, extractor_key, kind, name, description, expected, observed, sources,
      verification, parent_id, version, updated_at, category) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)
      ON CONFLICT(workspace_id,id) DO UPDATE SET name=excluded.name, description=excluded.description,
      expected=excluded.expected, observed=excluded.observed, sources=excluded.sources, verification=excluded.verification,
      parent_id=excluded.parent_id, version=excluded.version, updated_at=excluded.updated_at, category=excluded.category`);
    const revision = this.prepare("INSERT INTO revisions VALUES (?,?,?,?,?,?)");
    return (workspace: string, entity: Entity, reason: string, key?: string) => {
      write.run(workspace, entity.id, key ?? null, entity.kind, entity.name, entity.description, entity.expected, entity.observed,
        JSON.stringify(entity.sources), entity.verification, entity.parentId, entity.version, entity.updatedAt, entity.category ?? null);
      const snapshot = { ...entity };
      delete snapshot.extracted;
      delete snapshot.archivedAt;
      delete snapshot.mergedInto;
      revision.run(workspace, entity.id, entity.version, reason, entity.updatedAt, JSON.stringify(snapshot));
    };
  }

  queue(workspace: string, entity: Entity, origin: Proposal["origin"], summary: string, patch: Proposal["patch"]) {
    const id = randomUUID();
    this.run("INSERT INTO proposals (workspace_id,id,entity_id,origin,status,summary,patch,base_version,created_at) VALUES (?,?,?,?,?,?,?,?,?)",
      workspace, id, entity.id, origin, "pending", summary, JSON.stringify(patch), entity.version, new Date().toISOString());
    return this.proposal(workspace, id);
  }
}

export function withStore<T>(callback: (store: Store) => T, path?: string) {
  const store = new Store(path);
  let pending = false;
  try {
    const result = callback(store);
    if (result instanceof Promise) {
      pending = true;
      return result.finally(() => store.close()) as T;
    }
    return result;
  } finally { if (!pending) store.close(); }
}
