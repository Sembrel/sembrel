import { pendingReviewCounts } from "./review-records.ts";
import { createHash } from "node:crypto";
import { z } from "zod";
import { isTestPath } from "./model.ts";
import type { Entity, Source, WorkspaceData } from "./model.ts";
import type { Store } from "./store.ts";

const minBudget = 500;
const maxBudget = 12_000;
export const briefingBudgetInput = z.union([
  z.enum(["compact", "standard", "expanded"]),
  z.number().int().min(minBudget).max(maxBudget),
]);

export type BriefingBudget = "compact" | "standard" | "expanded" | number;

export interface ProjectBriefingOptions {
  budget?: BriefingBudget;
}

export interface BriefingSource {
  path: string;
  line: number;
  blob: string;
  commit: string | null;
  snapshot?: string;
}

export interface BriefingEntry {
  id: string;
  title: string;
  classification: "observation" | "approved-knowledge" | "unreviewed-knowledge" | "unreviewed-proposal" | "freshness" | "open-question";
  parentId?: string;
  kind?: Entity["kind"] | "source";
  verification?: Entity["verification"];
  description?: string;
  observed?: string;
  expected?: string;
  summary?: string;
  status?: "current" | "potentially-stale" | "unknown";
  sources?: BriefingSource[];
  sourcesOmitted?: number;
}

export interface BriefingSection {
  id: string;
  title: string;
  items: BriefingEntry[];
}

export interface ProjectBriefing {
  project: {
    id: string;
    name: string;
    repository: string | null;
    sourceMode: string | null;
    revision: { commit: string | null; snapshot: string | null };
  };
  budget: {
    target: number;
    estimatedTokens: number;
    serializedCharacters: number;
    complete: boolean;
    omittedCount: number;
    omittedIds: string[];
  };
  sections: BriefingSection[];
}

type BriefingSnapshot = WorkspaceData & {
  briefing?: {
    pendingProposalCount?: number;
    checks?: BriefingEntry[];
    indexedBlobs?: Record<string, string>;
    omittedRecords?: Array<{ id: string; count: number }>;
  };
};

const presetBudgets = { compact: 500, standard: 1_500, expanded: 3_000 } as const;
const omittedIdLimit = 24;
const rowsPerKind = 120;
const pendingProposalLimit = 80;
const briefingCacheLimit = 24;
const briefingCache = new Map<string, ProjectBriefing>();

function resolveBudget(budget: BriefingBudget | undefined) {
  if (budget === undefined) return presetBudgets.standard;
  if (typeof budget === "string") return presetBudgets[budget];
  if (!Number.isFinite(budget)) throw new Error("Briefing budget must be a finite number.");
  return Math.max(minBudget, Math.min(maxBudget, Math.round(budget)));
}

function shorten(value: string, limit: number) {
  const text = value.trim();
  return text.length > limit ? `${text.slice(0, Math.max(0, limit - 1)).trimEnd()}…` : text;
}

function sourceOf(source: Source): BriefingSource {
  return {
    path: source.path,
    line: source.line,
    blob: shorten(source.blob, 128),
    commit: source.commit,
    ...(source.snapshot ? { snapshot: shorten(source.snapshot, 128) } : {}),
  };
}

function sourceLimit(target: number) {
  return target <= 500 ? 2 : target <= 1_500 ? 6 : 16;
}

function detailLimit(target: number) {
  return target <= 500 ? 180 : target <= 1_500 ? 520 : 1_200;
}

function entityEntry(entity: Entity, target: number): BriefingEntry {
  const maxDetail = detailLimit(target);
  const sources = entity.sources.slice(0, sourceLimit(target)).map(sourceOf);
  const result: BriefingEntry = {
    id: entity.id,
    title: shorten(entity.name, 160),
    classification: entity.verification === "verified" ? "approved-knowledge" : entity.extracted ? "observation" : "unreviewed-knowledge",
    ...(entity.parentId ? { parentId: entity.parentId } : {}),
    kind: entity.kind,
    verification: entity.verification,
    ...(entity.description.trim() ? { description: shorten(entity.description, maxDetail) } : {}),
    ...(entity.observed.trim() && entity.sources.length ? { observed: shorten(entity.observed, maxDetail) } : {}),
    ...(entity.expected.trim() && !entity.extracted ? { expected: shorten(entity.expected, maxDetail) } : {}),
    ...(sources.length ? { sources } : {}),
    ...(entity.sources.length > sources.length ? { sourcesOmitted: entity.sources.length - sources.length } : {}),
  };
  return result;
}

function freshness(data: WorkspaceData): BriefingEntry {
  const workspace = data.workspace;
  const latest = data.syncs.slice().sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0];
  const workspaceRevision = workspace.snapshot ?? workspace.commit;
  const indexedRevision = latest?.snapshot ?? latest?.commit ?? null;
  const status: BriefingEntry["status"] = workspaceRevision && indexedRevision
    ? workspaceRevision === indexedRevision ? "current" : "potentially-stale"
    : "unknown";
  const details = [
    workspaceRevision ? `Workspace revision: ${shorten(workspaceRevision, 128)}` : "Workspace revision is not recorded.",
    indexedRevision ? `Latest indexed revision: ${shorten(indexedRevision, 128)}` : "No indexed revision is recorded.",
    latest?.createdAt ? `Last sync: ${shorten(latest.createdAt, 80)}` : "Sync time is not recorded.",
  ];
  return {
    id: `freshness:${workspace.id}`,
    title: "Knowledge freshness",
    classification: "freshness",
    status,
    summary: details.join(" "),
  };
}

function questions(data: BriefingSnapshot, entities: Entity[]): BriefingEntry[] {
  const active = entities.filter(entity => !entity.archivedAt);
  const questions: BriefingEntry[] = [
    ["entry-points", "No primary entry points are designated; cited paths are not necessarily entry points."],
  ].map(([id, summary]) => ({
    id: `gap:${id}`,
    title: "Information not represented in this snapshot",
    classification: "open-question",
    summary,
  }));

  if (!active.some(entity => entity.sources.some(source => /^readme\.md$/i.test(source.path)) && entity.observed.startsWith("README:"))) {
    questions.push({ id: "gap:project-purpose", title: "Project purpose needs investigation", classification: "open-question",
      summary: "No explicit purpose or root README summary is present in the loaded knowledge." });
  }
  if (!data.briefing?.checks?.length) {
    questions.push({ id: "gap:verification-results", title: "No test-execution results included", classification: "open-question",
      summary: "Use get_verification with a relevant requirement to inspect its associated tests and recorded outcomes." });
  }
  if (!active.some(entity => entity.kind === "system" || entity.kind === "feature")) {
    questions.push({ id: "gap:systems-features", title: "No described systems or features", classification: "open-question",
      summary: "No system or feature entities are available to establish responsibilities." });
  }
  if (!active.some(entity => entity.kind === "requirement" && entity.verification === "verified" && entity.expected.trim())) {
    questions.push({ id: "gap:requirements", title: "No approved requirements", classification: "open-question",
      summary: "No human-verified requirement with an expected behavior is present in the loaded knowledge." });
  }
  if (!active.some(entity => entity.kind === "decision" && entity.verification === "verified" && entity.expected.trim())) {
    questions.push({ id: "gap:decisions", title: "No approved architectural decisions", classification: "open-question",
      summary: "No human-verified decision with an expected outcome is present in the loaded knowledge." });
  }
  if (!active.some(entity => entity.sources.some(source => isTestPath(source.path)))) {
    questions.push({ id: "gap:test-references", title: "No test paths cited", classification: "open-question",
      summary: "No source reference points to a test path; this is not a claim that the project has no tests." });
  }
  const pending = data.briefing?.pendingProposalCount ?? data.proposals.filter(proposal => proposal.status === "pending").length;
  if (pending) {
    questions.push({ id: "gap:pending-proposals", title: "Knowledge awaiting human review", classification: "open-question",
      summary: `${pending} pending proposal${pending === 1 ? " is" : "s are"} present in the loaded proposal set; proposals are not approved knowledge.` });
  }
  return questions;
}

function serializeSize(briefing: ProjectBriefing) {
  const serializedCharacters = JSON.stringify(briefing).length;
  return { serializedCharacters, estimatedTokens: Math.ceil(serializedCharacters / 4) };
}

/** Build a deterministic, bounded orientation from one already-authorized workspace snapshot. */
export function buildProjectBriefing(data: BriefingSnapshot, options: ProjectBriefingOptions = {}, reserveTokens = 0): ProjectBriefing {
  const target = resolveBudget(options.budget) - reserveTokens;
  const workspace = data.workspace;
  const active = data.entities.filter(entity => !entity.archivedAt && !entity.mergedInto);
  const sort = (a: Entity, b: Entity) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id);
  const systemsAndFeatures = active.filter(entity => entity.kind === "system" || entity.kind === "feature").sort(sort);
  const isProjectDocument = (entity: Entity) => entity.sources.some(source =>
    /^(?:readme\.md|package\.json)$/i.test(source.path)) && /^(README:|Package manifest)/.test(entity.observed);
  const documentation = systemsAndFeatures.filter(isProjectDocument);
  const components = systemsAndFeatures.filter(entity => !isProjectDocument(entity));
  const requirements = active.filter(entity => entity.kind === "requirement" && entity.verification === "verified" && entity.expected.trim()).sort(sort);
  const decisions = active.filter(entity => entity.kind === "decision" && entity.verification === "verified" && entity.expected.trim()).sort(sort);
  const proposals = data.proposals.filter(proposal => proposal.status === "pending")
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id))
    .map(proposal => ({
      id: proposal.id,
      title: shorten(proposal.summary, 160),
      classification: "unreviewed-proposal" as const,
      summary: shorten(proposal.summary, detailLimit(target)),
    }));
  const candidates: Array<{ section: string; item: BriefingEntry }> = [
    ...requirements.slice(0, 1).map(entity => ({ section: "requirements", item: entityEntry(entity, target) })),
    ...documentation.map(entity => ({ section: "project-evidence", item: entityEntry(entity, target) })),
    ...components.slice(0, target <= 500 ? 1 : target <= 1_500 ? 3 : 6)
      .map(entity => ({ section: "orientation", item: entityEntry(entity, target) })),
    { section: "freshness", item: freshness(data) },
    ...decisions.slice(0, 1).map(entity => ({ section: "decisions", item: entityEntry(entity, target) })),
    ...requirements.slice(1).map(entity => ({ section: "requirements", item: entityEntry(entity, target) })),
    ...decisions.slice(1).map(entity => ({ section: "decisions", item: entityEntry(entity, target) })),
    ...(data.briefing?.checks ?? []).map(item => ({ section: "verification", item })),
    ...proposals.map(item => ({ section: "proposals", item })),
    ...active.filter(entity => (entity.kind === "requirement" || entity.kind === "decision") && entity.verification === "unverified")
      .map(entity => ({ section: "unreviewed-knowledge", item: entityEntry(entity, target) })),
    ...questions(data, active).map(item => ({ section: "open-questions", item })),
    ...components.slice(target <= 500 ? 1 : target <= 1_500 ? 3 : 6)
      .map(entity => ({ section: "orientation", item: entityEntry(entity, target) })),
  ];

  const indexed = data.briefing?.indexedBlobs;
  if (indexed && !workspace.demo) {
    for (const { item } of candidates) {
      if (item.sources?.length) item.status = item.sources.every(source => indexed[source.path] === source.blob) ? "current" : "potentially-stale";
    }
  }
  const selected: Array<{ section: string; item: BriefingEntry }> = [];
  const selectedSet = new Set<{ section: string; item: BriefingEntry }>();
  const selectedPerSection = new Map<string, number>();
  let roughCharacters = 0;
  const fixed = {
    project: {
      id: shorten(workspace.id, 96),
      name: shorten(workspace.name, 160),
      repository: null,
      sourceMode: workspace.sourceMode ?? null,
      revision: { commit: workspace.commit ? shorten(workspace.commit, 128) : null,
        snapshot: workspace.snapshot ? shorten(workspace.snapshot, 128) : null },
    },
  };
  const fixedCharacters = JSON.stringify({ ...fixed, budget: { target, estimatedTokens: 0, serializedCharacters: 0,
    complete: false, omittedCount: candidates.length, omittedIds: [] }, sections: [] }).length;
  const roughCharacterBudget = target * 4 - fixedCharacters - 180;
  for (const candidate of candidates) {
    const cost = JSON.stringify(candidate.item).length + (selectedPerSection.has(candidate.section) ? 1 : 28);
    if (roughCharacters + cost > roughCharacterBudget) continue;
    roughCharacters += cost;
    selected.push(candidate);
    selectedSet.add(candidate);
    selectedPerSection.set(candidate.section, (selectedPerSection.get(candidate.section) ?? 0) + 1);
  }

  const omitted = () => candidates.filter(candidate => !selectedSet.has(candidate)).map(candidate => candidate.item.id);
  const sectionsFromSelected = (): BriefingSection[] => {
    const titles: Record<string, string> = {
      orientation: "Systems and features",
      "project-evidence": "Project documentation and technology declarations",
      verification: "Recorded checks (verify freshness before relying on them)",
      requirements: "Approved requirements",
      decisions: "Approved decisions",
      proposals: "Unreviewed proposals",
      "unreviewed-knowledge": "Unverified requirements and decisions",
      freshness: "Freshness",
      "open-questions": "Unresolved questions",
    };
    const sections: BriefingSection[] = [];
    for (const candidate of selected) {
      let section = sections.find(item => item.id === candidate.section);
      if (!section) {
        section = { id: candidate.section, title: titles[candidate.section]!, items: [] };
        sections.push(section);
      }
      section.items.push(candidate.item);
    }
    return sections;
  };
  const buildResult = (): ProjectBriefing => {
    const omittedIds = omitted();
    const result: ProjectBriefing = {
      ...fixed,
      budget: {
        target,
        estimatedTokens: 0,
        serializedCharacters: 0,
        complete: omittedIds.length === 0 && !(data.briefing?.omittedRecords ?? []).length,
        omittedCount: omittedIds.length + (data.briefing?.omittedRecords ?? []).reduce((sum, record) => sum + record.count, 0),
        omittedIds: [...(data.briefing?.omittedRecords ?? []).map(record => record.id), ...omittedIds].slice(0, omittedIdLimit),
      },
      sections: sectionsFromSelected(),
    };
    for (let attempt = 0; attempt < 4; attempt++) {
      const size = serializeSize(result);
      if (result.budget.serializedCharacters === size.serializedCharacters && result.budget.estimatedTokens === size.estimatedTokens) break;
      result.budget.serializedCharacters = size.serializedCharacters;
      result.budget.estimatedTokens = size.estimatedTokens;
    }
    return result;
  };

  let result = buildResult();
  while (result.budget.estimatedTokens > target && selected.length) {
    const removed = selected.pop()!;
    selectedSet.delete(removed);
    const remaining = (selectedPerSection.get(removed.section) ?? 1) - 1;
    if (remaining) selectedPerSection.set(removed.section, remaining);
    else selectedPerSection.delete(removed.section);
    result = buildResult();
  }
  while (result.budget.estimatedTokens > target && result.budget.omittedIds.length) {
    result.budget.omittedIds.pop();
    for (let attempt = 0; attempt < 4; attempt++) {
      const size = serializeSize(result);
      result.budget.serializedCharacters = size.serializedCharacters;
      result.budget.estimatedTokens = size.estimatedTokens;
    }
  }
  return result;
}

export function projectBriefing(store: Store, workspace: string, options: ProjectBriefingOptions = {}, reserveTokens = 0) {
  return store.transaction(() => readBriefing(store, workspace, options, reserveTokens), false);
}

function readBriefing(store: Store, workspace: string, options: ProjectBriefingOptions, reserveTokens: number) {
  const target = resolveBudget(options.budget);
  const workspaceRow = store.get(`SELECT id, name, commit_id AS "commit", demo, synced_at AS syncedAt,
      source_snapshot AS snapshot, source_mode AS sourceMode, graph_version AS graphVersion
    FROM workspaces WHERE id=? AND staging=0`, workspace);
  if (!workspaceRow) throw new Error("Workspace not found.");

  const workspaceInfo: WorkspaceData["workspace"] = {
    id: String(workspaceRow.id),
    name: String(workspaceRow.name),
    repo: null,
    commit: workspaceRow.commit == null ? null : String(workspaceRow.commit),
    snapshot: workspaceRow.snapshot == null ? null : String(workspaceRow.snapshot),
    sourceMode: workspaceRow.sourceMode == null ? undefined : String(workspaceRow.sourceMode) as WorkspaceData["workspace"]["sourceMode"],
    demo: Number(workspaceRow.demo),
    syncedAt: workspaceRow.syncedAt == null ? null : String(workspaceRow.syncedAt),
    team: null,
  };

  const entityRows = (["system", "feature", "requirement", "decision"] as const).flatMap(kind => store.all(`
    SELECT id, kind, substr(name,1,320) AS name, substr(description,1,1800) AS description,
      substr(expected,1,1800) AS expected, substr(observed,1,1800) AS observed,
      verification, parent_id AS parentId, updated_at AS updatedAt, version,
      category, extractor_key IS NOT NULL AS extracted,
      (SELECT coalesce(json_group_array(json_object(
        'path', json_extract(source.value,'$.path'),
        'line', json_extract(source.value,'$.line'),
        'blob', substr(json_extract(source.value,'$.blob'),1,128),
        'commit', substr(json_extract(source.value,'$.commit'),1,128),
        'snapshot', substr(json_extract(source.value,'$.snapshot'),1,128)
      )), '[]') FROM (SELECT value FROM json_each(entities.sources) ORDER BY key LIMIT 3) AS source) AS sources
    FROM entities
    WHERE workspace_id=? AND kind=? AND archived_at IS NULL AND merged_into IS NULL
      AND (? NOT IN ('requirement','decision') OR (extractor_key IS NULL AND length(trim(expected))>0))
    ORDER BY CASE WHEN kind='system' AND lower(json_extract(sources,'$[0].path')) IN ('readme.md','package.json') THEN -1
      WHEN kind IN ('requirement','decision') AND verification='verified' THEN 0 ELSE 1 END,
      name COLLATE NOCASE,id LIMIT ?`, workspace, kind, kind, rowsPerKind).map(row => ({
      ...row,
      sources: JSON.parse(String(row.sources)),
      extracted: Boolean(row.extracted),
      expected: String(row.expected ?? ""),
      description: String(row.description ?? ""),
      observed: String(row.observed ?? ""),
    } as unknown as Entity)));

  const counts = store.all(`SELECT kind, count(*) AS count FROM entities
    WHERE workspace_id=? AND archived_at IS NULL AND merged_into IS NULL
      AND (kind IN ('feature','system') OR (kind IN ('requirement','decision') AND extractor_key IS NULL AND length(trim(expected))>0))
    GROUP BY kind`, workspace);
  const omittedRecords = counts.flatMap(row => {
    const kind = String(row.kind);
    const count = Number(row.count);
    return count > rowsPerKind ? [{ id: `more:${kind}`, count: count - rowsPerKind }] : [];
  });
  const pendingCount = pendingReviewCounts(store, workspace).total;
  const proposals = store.all(`SELECT id, origin, status, substr(summary,1,1800) AS summary,
      created_at AS createdAt, edit_version AS editVersion
    FROM proposals WHERE workspace_id=? AND status='pending'
    UNION ALL SELECT id,'agent',status,substr(summary,1,1800),datetime(created_at/1000,'unixepoch'),0
    FROM capture_proposals WHERE workspace_id=? AND status='pending'
    UNION ALL SELECT id,'agent',state,substr(claim,1,450),created_at,0
    FROM semantic_claims WHERE workspace_id=? AND state='pending'
    ORDER BY createdAt,id LIMIT ?`, workspace, workspace, workspace, pendingProposalLimit).map(row => ({
      id: String(row.id),
      entityId: "",
      origin: row.origin as "repository" | "agent",
      status: "pending" as const,
      summary: String(row.summary ?? ""),
      patch: {},
      baseVersion: 0,
      createdAt: String(row.createdAt),
      deferredUntil: null,
      editVersion: Number(row.editVersion),
    }));
  if (pendingCount > pendingProposalLimit) omittedRecords.push({ id: "more:pending-proposals", count: pendingCount - pendingProposalLimit });
  const syncRows = store.all(`SELECT CASE WHEN content_snapshot=0 THEN revision_id END AS "commit",
      CASE WHEN content_snapshot=1 THEN revision_id END AS snapshot, changed, indexed, created_at AS createdAt
    FROM sync_runs WHERE workspace_id=? ORDER BY id DESC LIMIT 1`, workspace);
  const checks = store.all(`SELECT DISTINCT entity.id, substr(entity.name,1,160) AS name
    FROM verification_records record JOIN entities entity ON entity.workspace_id=record.workspace_id AND entity.id=record.requirement_id
    WHERE record.workspace_id=? AND entity.archived_at IS NULL ORDER BY entity.id LIMIT 8`, workspace).map(row => ({
      id: String(row.id), title: String(row.name), classification: "observation" as const,
      summary: "Recorded verification exists. Retrieve it by requirement with get_verification to check outcome and freshness.",
    }));
  const paths = [...new Set(entityRows.flatMap(entity => entity.sources.map(source => source.path)))];
  const indexedBlobs = paths.length ? Object.fromEntries(store.all(`SELECT path,blob FROM file_index WHERE workspace_id=?
    AND path IN (${paths.map(() => "?").join(",")})`, workspace, ...paths).map(row => [String(row.path), String(row.blob)])) : {};
  const data: BriefingSnapshot = {
    workspace: workspaceInfo,
    entities: entityRows,
    relationships: [],
    proposals,
    revisions: [],
    syncs: syncRows.map(row => ({
      commit: row.commit == null ? null : String(row.commit),
      snapshot: row.snapshot == null ? null : String(row.snapshot),
      changed: Number(row.changed),
      indexed: Number(row.indexed),
      createdAt: String(row.createdAt),
    })),
    briefing: { pendingProposalCount: pendingCount, omittedRecords, checks, indexedBlobs },
  };
  const cacheKey = createHash("sha256").update(JSON.stringify({ target, reserveTokens, graphVersion: workspaceRow.graphVersion,
    pendingCount, data })).digest("hex");
  const cached = briefingCache.get(cacheKey);
  if (cached) {
    briefingCache.delete(cacheKey);
    briefingCache.set(cacheKey, cached);
    return structuredClone(cached);
  }
  const result = buildProjectBriefing(data, { budget: target }, reserveTokens);
  result.budget.target = target;
  briefingCache.set(cacheKey, result);
  while (briefingCache.size > briefingCacheLimit) briefingCache.delete(briefingCache.keys().next().value!);
  return structuredClone(result);
}
