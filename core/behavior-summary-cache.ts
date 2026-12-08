import { createHash } from "node:crypto";
import ts from "typescript";
import type { BehaviorSummary, Reference } from "./behavior-summary.ts";
import { analyzerVersion } from "./code-analysis.ts";
import { derivedDisclosure, discloseDerived, discloseSummary, type DisclosedSummary } from "./derived-disclosure.ts";
import { intelligenceState } from "./intelligence-state.ts";
import type { Store } from "./store.ts";

// Bump the corresponding component when lowering, transfer rules, serialization or assumptions change.
export const summaryProfile = { format: 2, compiler: `typescript@${ts.version}`, analyzer: analyzerVersion,
  adapter: "published-lexical-1", rules: "bounded-effects-1", contractPack: "none", assumptions: "synchronous-entry-1",
  disclosure: derivedDisclosure };
export type SummaryProfile = typeof summaryProfile;
export type SummaryRevision = { revision: number; sourceRevision: string | null; generation: number };
type Change = { path: string; previous: string | null; current: string | null; unavailable: boolean };
type Rejection = { reason: "semantic-profile"; changed: string[] } | { reason: "invalid-artifact" } | { reason: "dependencies"; changes: Change[] };

const limit = 128;
const maxPayload = 65_536;
const artifactId = (profile: string, payload: string) => createHash("sha256").update(profile).update("\0").update(payload).digest("hex");

/** Check the current published view inside the caller's SQLite snapshot. */
export function summaryRevision(store: Store, workspace: string): SummaryRevision | undefined {
  const job = intelligenceState(store, workspace, false);
  const state = store.get("SELECT generation FROM intel_state WHERE workspace_id=?", workspace);
  return job.freshness === "current" && typeof state?.generation === "number" ?
    { revision: job.revision, sourceRevision: typeof job.sourceRevision === "string" ? job.sourceRevision : null, generation: state.generation } : undefined;
}

function dependencyChanges(store: Store, workspace: string, dependencies: BehaviorSummary["dependencies"]): Change[] {
  return store.all(`SELECT d.path,d.blob AS previous,f.blob AS current,
      CASE WHEN (f.path IS NOT NULL AND (f.unavailable<>0 OR i.path IS NULL)) OR (f.path IS NULL AND i.path IS NOT NULL) THEN 1 ELSE 0 END AS inaccessible
    FROM (SELECT json_extract(value,'$.path') AS path,json_extract(value,'$.blob') AS blob FROM json_each(?)) d
    LEFT JOIN intel_files f ON f.workspace_id=? AND f.path=d.path
    LEFT JOIN file_index i ON i.workspace_id=? AND i.path=d.path AND (f.path IS NULL OR i.blob=f.blob)
    WHERE d.blob IS NOT f.blob OR inaccessible=1`, JSON.stringify(dependencies), workspace, workspace).map(row => ({
    path: String(row.path), previous: row.previous === null ? null : String(row.previous),
    current: row.current === null ? null : String(row.current), unavailable: row.inaccessible === 1,
  }));
}

export function loadSummary(store: Store, workspace: string, ref: Reference, profile = summaryProfile):
  { summary: DisclosedSummary; id: string; derivedRevision: number; derivedSource: string | null } | Rejection | undefined {
  const row = store.get(`SELECT profile,artifact_id,derived_revision,derived_source,payload FROM intel_behavior_summaries
    WHERE workspace_id=? AND path=? AND name=?`, workspace, ref.path, ref.name);
  if (!row) return;
  const encoded = JSON.stringify(profile);
  if (row.profile !== encoded) {
    try {
      const previous = JSON.parse(String(row.profile));
      return { reason: "semantic-profile", changed: Object.entries(profile).filter(([key, value]) => previous?.[key] !== value).map(([key]) => key) };
    } catch { return { reason: "invalid-artifact" }; }
  }
  const payload = String(row.payload);
  if (row.artifact_id !== artifactId(encoded, payload)) return { reason: "invalid-artifact" };
  let summary: DisclosedSummary;
  try {
    summary = JSON.parse(payload);
    if (summary?.procedure?.path !== ref.path || summary.procedure?.name !== ref.name ||
        !Array.isArray(summary.paths) || !Array.isArray(summary.dependencies) ||
        !summary.dependencies.some(dep => dep.path === ref.path && dep.blob && dep.blob === summary.source?.blob) ||
        JSON.stringify(discloseDerived(discloseSummary(summary))) !== payload) return { reason: "invalid-artifact" };
  } catch { return { reason: "invalid-artifact" }; }
  const changes = dependencyChanges(store, workspace, summary.dependencies);
  return changes.length ? { reason: "dependencies", changes } : { summary, id: String(row.artifact_id),
    derivedRevision: Number(row.derived_revision), derivedSource: typeof row.derived_source === "string" ? row.derived_source : null };
}

/** Publish only while the originating revision is current. A row holds the payload and complete dependency vector. */
export function saveSummary(store: Store, workspace: string, expected: SummaryRevision, summary: BehaviorSummary | DisclosedSummary, profile = summaryProfile) {
  if (!summary.source.blob || !summary.paths.length || summary.paths.some(path => path.exit.kind === "unresolved" &&
      /budget|fixed point|is unavailable/.test(path.exit.reason))) return { status: "unsupported" } as const;
  let serializable = true;
  const projected = discloseSummary(summary);
  const payload = JSON.stringify(projected, (_key, value: unknown) => {
    if (typeof value === "number" && (!Number.isFinite(value) || Object.is(value, -0))) serializable = false;
    return value;
  });
  // If metadata needs redaction, keep the answer transient. The cache depends on exact paths
  // and symbol identities. Rewriting those would make its dependency checks unreliable.
  if (!serializable || Buffer.byteLength(payload) > maxPayload || JSON.stringify(discloseDerived(projected)) !== payload)
    return { status: "unsupported" } as const;
  const encoded = JSON.stringify(profile), id = artifactId(encoded, payload);
  const write = () => store.transaction(() => {
    const current = summaryRevision(store, workspace);
    if (current?.revision !== expected.revision || current.generation !== expected.generation || current.sourceRevision !== expected.sourceRevision ||
        dependencyChanges(store, workspace, summary.dependencies).length) return { status: "superseded" } as const;
    store.run(`INSERT INTO intel_behavior_summaries VALUES (?,?,?,?,?,?,?,?)
      ON CONFLICT(workspace_id,path,name) DO UPDATE SET profile=excluded.profile,artifact_id=excluded.artifact_id,
        derived_revision=excluded.derived_revision,derived_source=excluded.derived_source,payload=excluded.payload
      WHERE intel_behavior_summaries.artifact_id<>excluded.artifact_id`,
    workspace, summary.procedure.path, summary.procedure.name, encoded, id, expected.revision, expected.sourceRevision, payload);
    store.run(`DELETE FROM intel_behavior_summaries WHERE workspace_id=? AND (path,name) IN
      (SELECT path,name FROM intel_behavior_summaries WHERE workspace_id=? AND (path,name)<>(?,?)
        ORDER BY derived_revision DESC,path,name LIMIT -1 OFFSET ?)`,
    workspace, workspace, summary.procedure.path, summary.procedure.name, limit - 1);
    return { status: "stored", id } as const;
  });
  try { return write(); } catch (error) {
    // A derived cache write may lose a race with a publication. The request must never return that snapshot as current.
    if (error instanceof Error && "errcode" in error && [5, 6].includes(Number(error.errcode) & 255)) return { status: "busy" } as const;
    throw error;
  }
}
