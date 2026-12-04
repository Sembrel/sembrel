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
  classification: "observation" | "approved-knowledge" | "unreviewed-proposal" | "freshness" | "open-question";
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
    purpose: null;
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

const presetBudgets = { compact: 500, standard: 1_500, expanded: 3_000 } as const;
const omittedIdLimit = 24;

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
    path: shorten(source.path, 300),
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
    classification: entity.extracted ? "observation" : "approved-knowledge",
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
    workspaceRevision ? `Workspace revision: ${workspaceRevision}` : "Workspace revision is not recorded.",
    indexedRevision ? `Latest indexed revision: ${indexedRevision}` : "No indexed revision is recorded.",
    latest?.createdAt ? `Last sync: ${latest.createdAt}` : "Sync time is not recorded.",
  ];
  return {
    id: `freshness:${workspace.id}`,
    title: "Knowledge freshness",
    classification: "freshness",
    status,
    summary: details.join(" "),
  };
}

function questions(data: WorkspaceData, entities: Entity[]): BriefingEntry[] {
  const active = entities.filter(entity => !entity.archivedAt);
  const questions: BriefingEntry[] = [
    ["project-purpose", "No explicit project-purpose field is stored."],
    ["technology-stack", "No structured technology-stack field is stored; do not infer it from file or directory names."],
    ["entry-points", "No primary entry points are designated; cited paths are not necessarily entry points."],
    ["verification-results", "No test-execution results are included in this snapshot."],
  ].map(([id, summary]) => ({
    id: `gap:${id}`,
    title: "Information not represented in this snapshot",
    classification: "open-question",
    summary,
  }));

  if (!active.some(entity => entity.kind === "system" || entity.kind === "feature")) {
    questions.push({ id: "gap:systems-features", title: "No described systems or features", classification: "open-question",
      summary: "No system or feature entities are available to establish responsibilities." });
  }
  if (!active.some(entity => entity.kind === "requirement" && !entity.extracted && entity.expected.trim())) {
    questions.push({ id: "gap:requirements", title: "No approved requirements", classification: "open-question",
      summary: "No authored requirement with an expected behavior is present in the loaded knowledge." });
  }
  if (!active.some(entity => entity.kind === "decision" && !entity.extracted && entity.expected.trim())) {
    questions.push({ id: "gap:decisions", title: "No approved architectural decisions", classification: "open-question",
      summary: "No authored decision with an expected outcome is present in the loaded knowledge." });
  }
  if (!active.some(entity => entity.sources.some(source => isTestPath(source.path)))) {
    questions.push({ id: "gap:test-references", title: "No test paths cited", classification: "open-question",
      summary: "No source reference points to a test path; this is not a claim that the project has no tests." });
  }
  const pending = data.proposals.filter(proposal => proposal.status === "pending").length;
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
export function buildProjectBriefing(data: WorkspaceData, options: ProjectBriefingOptions = {}): ProjectBriefing {
  const target = resolveBudget(options.budget);
  const workspace = data.workspace;
  const active = data.entities.filter(entity => !entity.archivedAt && !entity.mergedInto);
  const sort = (a: Entity, b: Entity) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id);
  const systemsAndFeatures = active.filter(entity => entity.kind === "system" || entity.kind === "feature").sort(sort);
  const requirements = active.filter(entity => entity.kind === "requirement" && !entity.extracted && entity.expected.trim()).sort(sort);
  const decisions = active.filter(entity => entity.kind === "decision" && !entity.extracted && entity.expected.trim()).sort(sort);
  const proposals = data.proposals.filter(proposal => proposal.status === "pending")
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id))
    .map(proposal => ({
      id: proposal.id,
      title: shorten(proposal.summary, 160),
      classification: "unreviewed-proposal" as const,
      summary: shorten(proposal.summary, detailLimit(target)),
    }));
  const candidates: Array<{ section: string; item: BriefingEntry }> = [
    ...systemsAndFeatures.slice(0, target <= 500 ? 1 : target <= 1_500 ? 3 : 6)
      .map(entity => ({ section: "orientation", item: entityEntry(entity, target) })),
    ...requirements.map(entity => ({ section: "requirements", item: entityEntry(entity, target) })),
    ...decisions.map(entity => ({ section: "decisions", item: entityEntry(entity, target) })),
    ...proposals.map(item => ({ section: "proposals", item })),
    { section: "freshness", item: freshness(data) },
    ...questions(data, active).map(item => ({ section: "open-questions", item })),
    ...systemsAndFeatures.slice(target <= 500 ? 1 : target <= 1_500 ? 3 : 6)
      .map(entity => ({ section: "orientation", item: entityEntry(entity, target) })),
  ];

  const selected: Array<{ section: string; item: BriefingEntry }> = [];
  const selectedSet = new Set<{ section: string; item: BriefingEntry }>();
  const selectedPerSection = new Map<string, number>();
  let roughCharacters = 0;
  const fixed = {
    project: {
      id: shorten(workspace.id, 96),
      name: shorten(workspace.name, 160),
      repository: workspace.repo ? shorten(workspace.repo, 300) : null,
      sourceMode: workspace.sourceMode ?? null,
      revision: { commit: workspace.commit ? shorten(workspace.commit, 128) : null,
        snapshot: workspace.snapshot ? shorten(workspace.snapshot, 128) : null },
      purpose: null,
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
      requirements: "Approved requirements",
      decisions: "Approved decisions",
      proposals: "Unreviewed proposals",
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
        complete: omittedIds.length === 0,
        omittedCount: omittedIds.length,
        omittedIds: omittedIds.slice(0, omittedIdLimit),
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

export function projectBriefing(store: Store, workspace: string, options: ProjectBriefingOptions = {}) {
  return buildProjectBriefing(store.data(workspace), options);
}
