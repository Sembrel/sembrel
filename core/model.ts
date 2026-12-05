import type { ProjectAppearance } from "./project-identity.ts";
export const kinds = ["feature", "system", "requirement", "decision"] as const;
export type Kind = (typeof kinds)[number];
export type Verification = "inferred" | "unverified" | "verified";

export interface Source {
  path: string;
  line: number;
  blob: string;
  commit: string | null;
  snapshot?: string;
}

export type SourceMode = "live" | "committed" | "remote" | "sample" | "detached" | "archive";
export const sourceModeLabel: Record<SourceMode, string> = {
  live: "Live files", committed: "Committed Git", remote: "Remote repository",
  sample: "Sample", detached: "Detached snapshot", archive: "ZIP snapshot",
};
export const sourceRevisionLabel = ({ commit, snapshot }: { commit?: string | null; snapshot?: string | null }, length = 10) =>
  snapshot ? `Snapshot ${snapshot.replace(/^sha256:/, "").slice(0, length)}` : commit?.slice(0, length);

export const claimCategories = ["capability", "business rule", "journey", "boundary", "data model", "access control",
  "API contract", "dependency", "invariant", "decision", "discrepancy"] as const;
export const confidenceLabels = ["low", "medium", "high"] as const;
export interface Finding {
  key: string;
  kind: Kind;
  name: string;
  observed: string;
  sources: Source[];
}

/**
 * What a piece of knowledge is about, independent of its kind. Lets people and agents navigate by concern
 * ("every authorization rule") instead of by file.
 */
export const concerns = ["journey", "business-rule", "invariant", "authorization", "api-contract", "data-ownership",
  "error-handling", "boundary", "dependency", "limit"] as const;
export type Concern = (typeof concerns)[number];
export const concernLabels: Record<Concern, string> = {
  journey: "User journey", "business-rule": "Business rule", invariant: "Invariant", authorization: "Authorization",
  "api-contract": "API contract", "data-ownership": "Data ownership & lifecycle", "error-handling": "Error handling & edge cases",
  boundary: "Architectural boundary", dependency: "Cross-system dependency", limit: "Limit or quota",
};

export interface Entity extends Omit<Finding, "key"> {
  id: string;
  description: string;
  expected: string;
  verification: Verification;
  parentId: string | null;
  updatedAt: string;
  version: number;
  category?: Concern | null;
  /** True when the entity is maintained by the repository extractor rather than written by a person or agent. */
  extracted?: boolean;
  archivedAt?: string | null;
  mergedInto?: string | null;
}

export interface Workspace extends Partial<ProjectAppearance> {
  id: string;
  name: string;
  repo: string | null;
  commit: string | null;
  demo: number;
  syncedAt: string | null;
  team: string | null;
  sourceMode?: SourceMode;
  snapshot?: string | null;
}

export interface Relationship {
  from: string;
  to: string;
  label: string;
  origin: "observed" | "manual";
}

export interface Proposal {
  id: string;
  entityId: string;
  origin: "repository" | "agent";
  status: "pending" | "accepted" | "dismissed" | "superseded";
  summary: string;
  patch: { observed?: string; sources?: Source[]; expected?: string; description?: string; revision?: string };
  baseVersion: number;
  createdAt: string;
  deferredUntil: number | null;
  editVersion: number;
}

export function evidenceOnly(proposal: Proposal, entity: Entity) {
  return proposal.origin === "repository" && Boolean(proposal.patch.sources?.length) &&
    proposal.patch.description === undefined && proposal.patch.expected === undefined &&
    (proposal.patch.observed === undefined || proposal.patch.observed === entity.observed);
}

export interface Revision {
  entityId: string;
  version: number;
  reason: string;
  createdAt: string;
  snapshot: Entity;
}

export interface SyncRun {
  commit: string | null;
  snapshot?: string | null;
  changed: number;
  indexed: number;
  createdAt: string;
}

export interface WorkspaceData {
  workspace: Workspace;
  entities: Entity[];
  relationships: Relationship[];
  proposals: Proposal[];
  revisions: Revision[];
  syncs: SyncRun[];
  /** The graph view's columnar payload; `entities` and `relationships` are then empty until the client unpacks it. */
  graphOverview?: import("./graph-delivery.ts").GraphMapOverview;
}

export function possibleDiscrepancy(proposal: Proposal, entity: Entity, expected = entity.expected) {
  if (proposal.status !== "pending" || proposal.origin !== "repository" || proposal.patch.observed === undefined) return null;
  const intent = /\b(?:returns?|respond(?:s)?(?:\s+with)?)\s+HTTP\s+([1-5]\d\d)\b/i.exec(expected)?.[1];
  if (!intent) return null;
  const explicit = (observation: string) => /Explicit response statuses in the handler: ([\d, ]+)\./.exec(observation)?.[1].split(", ") ?? [];
  const before = explicit(entity.observed);
  const after = explicit(proposal.patch.observed);
  if (before.includes(intent) && after.length && !after.includes(intent)) {
    return `Possible discrepancy: the documented HTTP ${intent} is no longer an explicit status in this handler.`;
  }
  return null;
}

export const isTestPath = (path: string) => /(?:^|\/)(?:tests?|__tests__|spec)\/|\.(?:test|spec)\.[^./]+$/i.test(path);

/** Word tokens used for similarity checks: lowercase, split camelCase, drop very common words and trailing plurals. */
export function tokens(value: string) {
  const common = new Set(["the", "a", "an", "of", "to", "and", "or", "for", "in", "on", "is", "are", "be", "with", "by", "when", "it", "its", "that", "this"]);
  return new Set((value.replace(/([a-z\d])([A-Z])/g, "$1 $2").toLowerCase().match(/[a-z0-9]+/g) ?? [])
    .filter(word => !common.has(word)).map(word => word.length > 3 && word.endsWith("s") && !word.endsWith("ss") ? word.slice(0, -1) : word));
}

export function similarity(a: string, b: string) {
  return tokenSimilarity(tokens(a), tokens(b));
}

export function tokenSimilarity(left: Set<string>, right: Set<string>) {
  if (!left.size || !right.size) return 0;
  let shared = 0;
  for (const word of left) if (right.has(word)) shared++;
  return shared / (left.size + right.size - shared);
}

export function searchKnowledge(entities: Entity[], query: string) {
  const terms = query.toLowerCase().trim().split(/\s+/).filter(Boolean);
  return entities.filter(entity => {
    const text = [entity.id, entity.kind, entity.name, entity.description, entity.expected,
      entity.observed, ...entity.sources.map(source => source.path)].join(" ").toLowerCase();
    return terms.every(term => text.includes(term));
  }).sort((a, b) =>
    Number(!a.name.toLowerCase().includes(query.toLowerCase())) -
    Number(!b.name.toLowerCase().includes(query.toLowerCase())) || a.name.localeCompare(b.name));
}
