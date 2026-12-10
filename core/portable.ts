import { z } from "zod";
import { atLeast, members, teamsFor } from "./accounts.ts";
import type { User } from "./accounts.ts";
import type { Store } from "./store.ts";

/**
 * Portable bundle of product knowledge. Rows are copied column-for-column so stable IDs, revisions, provenance and
 * review state survive moving between installations or storage engines. Credentials, sessions, queue state and
 * provider billing are deliberately excluded.
 */
const tables = ["entities", "relationships", "revisions", "proposals", "file_index", "sync_runs", "semantic_claims",
  "capture_proposals", "proposal_reviews", "work_records", "verification_records", "enrichment_runs", "enrichment_progress", "knowledge_protection", "knowledge_operations", "knowledge_undos", "issue_links", "issue_changes", "source_blobs"] as const;
export const bundleFormat = "sema-export";
export const bundleVersion = 1;

type Row = Record<string, string | number | null>;
export interface RepositoryBundle { workspace: Row; github: Row | null; tables: Record<string, Row[]> }
export interface Bundle {
  format: typeof bundleFormat; version: number; exportedAt: string; schema: number;
  team: { id: string; name: string } | null; repositories: RepositoryBundle[];
}

function repositoryBundle(store: Store, workspace: string, team: string): RepositoryBundle {
  const row = store.get("SELECT id, name, NULL AS repo, commit_id, demo, synced_at, source_snapshot FROM workspaces WHERE id=? AND team_id=? AND staging=0", workspace, team);
  if (!row) throw new Error("Repository not found.");
  const github = store.get(`SELECT installation_id, repository_id, full_name, branch, private, state, connected_by, reason
    FROM github_repositories WHERE workspace_id=?`, workspace) ?? null;
  return { workspace: row, github, tables: Object.fromEntries(tables.map(table => [table,
    store.all(`SELECT * FROM ${table} WHERE workspace_id=? ORDER BY rowid`, workspace)])) };
}

export function exportTeam(store: Store, team: string, repository?: string): Bundle {
  return store.transaction(() => {
    const row = store.get("SELECT id, name FROM teams WHERE id=?", team);
    if (!row) throw new Error("Workspace not found.");
    const ids = repository ? [repository] : store.all("SELECT id FROM workspaces WHERE team_id=? AND staging=0 ORDER BY name", team).map(item => String(item.id));
    return {
      format: bundleFormat, version: bundleVersion, exportedAt: new Date().toISOString(),
      schema: Number(store.get("PRAGMA user_version")?.user_version), team: { id: String(row.id), name: String(row.name) },
      repositories: ids.map(id => repositoryBundle(store, id, team)),
    };
  }, false);
}

export function exportAccount(store: Store, principal: User) {
  return {
    format: "sema-account-export", version: 1, exportedAt: new Date().toISOString(),
    account: { id: principal.id, login: principal.login, name: principal.name, githubId: principal.githubId },
    workspaces: teamsFor(store, principal.id).map(team => ({
      ...team, members: members(store, team.id).map(member => ({ login: member.login, role: member.role })),
      // Knowledge export follows the same minimum role as team export; viewers get membership only.
      knowledge: atLeast(team.role, "member") ? exportTeam(store, team.id) : null,
    })),
  };
}

const bundleSchema = z.object({
  format: z.literal(bundleFormat), version: z.literal(bundleVersion), schema: z.number().int().positive(),
  repositories: z.array(z.object({ workspace: z.record(z.string(), z.unknown()), github: z.record(z.string(), z.unknown()).nullable(),
    tables: z.record(z.string(), z.array(z.record(z.string(), z.unknown()))) })).max(200),
}).passthrough();

const value = z.union([z.string(), z.number(), z.null()]);

/** Imports repositories into a workspace, keeping their IDs. Refuses to overwrite anything that already exists. */
export function importBundle(store: Store, team: string, input: unknown) {
  const bundle = bundleSchema.parse(input);
  const current = Number(store.get("PRAGMA user_version")?.user_version);
  if (bundle.schema > current) throw new Error("This export comes from a newer Sembrel version. Upgrade before importing.");
  return store.transaction(() => {
    if (!store.get("SELECT 1 FROM teams WHERE id=?", team)) throw new Error("Workspace not found.");
    const columns = new Map(tables.map(table => [table, new Set(store.all(`PRAGMA table_info(${table})`).map(row => String(row.name)))]));
    const imported: string[] = [];
    for (const repo of bundle.repositories) {
      const id = z.string().min(1).max(100).parse(repo.workspace.id);
      if (store.get("SELECT 1 FROM workspaces WHERE id=?", id)) throw new Error(`Repository ${id} already exists here. Remove it before importing.`);
      store.run("INSERT INTO workspaces (id, name, repo, commit_id, demo, synced_at, team_id, source_snapshot) VALUES (?,?,NULL,?,?,?,?,?)",
        id, z.string().min(1).max(120).parse(repo.workspace.name), value.parse(repo.workspace.commit_id ?? null),
        repo.workspace.demo ? 1 : 0, value.parse(repo.workspace.synced_at ?? null), team, value.parse(repo.workspace.source_snapshot ?? null));
      // Entities reference their parents; insert them without parents first, then restore the hierarchy.
      const ordered = ["entities", ...tables.filter(table => table !== "entities")] as const;
      const parents: [string, string][] = [];
      for (const table of ordered) {
        const allowed = columns.get(table)!;
        // Sync-run ids are installation-local row ids. Portable provenance uses
        // revision_id; no bundled row references the numeric sync-run id.
        const rows = table === "sync_runs" ? [...(repo.tables[table] ?? [])].sort((a,b) => Number(a.id) - Number(b.id)) : repo.tables[table] ?? [];
        for (const raw of rows) {
          const row = Object.fromEntries(Object.entries(raw).filter(([key]) => allowed.has(key))) as Record<string, unknown>;
          row.workspace_id = id;
          if (table === "sync_runs" && row.revision_id === undefined) row.revision_id = raw.commit_id;
          if (table === "sync_runs") delete row.id;
          if (table === "entities" && row.parent_id) { parents.push([String(row.id), String(row.parent_id)]); row.parent_id = null; }
          const keys = Object.keys(row);
          store.run(`INSERT INTO ${table} (${keys.join(",")}) VALUES (${keys.map(() => "?").join(",")})`, ...keys.map(key => value.parse(row[key] ?? null)));
        }
      }
      for (const [child, parent] of parents) store.run("UPDATE entities SET parent_id=? WHERE workspace_id=? AND id=?", parent, id, child);
      imported.push(id);
    }
    return { imported };
  });
}

/** Writes a consistent copy of the live database using SQLite's VACUUM INTO. */
export function backup(store: Store, target: string) {
  store.run("VACUUM INTO ?", target);
}
