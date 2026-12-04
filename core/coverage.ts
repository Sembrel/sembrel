import { isTestPath, possibleDiscrepancy } from "./model.ts";
import type { Entity, Proposal, Relationship } from "./model.ts";
import type { Store } from "./store.ts";
import { summarize as summarizeVerification, verificationRecords } from "./verification.ts";
import type { VerificationRecord, VerificationSummary } from "./verification.ts";

export type CoverageStatus = "discrepancy" | "stale" | "evidence" | "no-evidence";

export interface RequirementCoverage {
  id: string;
  name: string;
  approved: boolean;
  expected: string;
  feature: { id: string; name: string } | null;
  implementation: { id: string; name: string; path: string | null }[];
  tests: { id: string; name: string; path: string; basis: "linked" | "imports" }[];
  status: CoverageStatus;
  signals: string[];
  verification: VerificationSummary;
}

const intentKinds = new Set(["requirement", "decision"]);
export const isTestEntity = (entity: Entity) => entity.sources.length > 0 && entity.sources.every(source => isTestPath(source.path));

/**
 * Relates each requirement to cited implementation, statically associated tests, review signals and freshness.
 * "Evidence" means source is linked, not that the behavior was executed or proven correct.
 */
/** Coverage for every requirement. Callers that already hold the repository's rows can pass them to avoid reloading. */
export function requirementCoverage(store: Store, workspace: string, loaded?: { entities: Entity[]; relationships: Relationship[];
  proposals: Proposal[]; indexed: Map<string, string> }) {
  const entities = loaded?.entities ?? store.entities(workspace);
  const relationships = loaded?.relationships ?? store.relationships(workspace);
  const proposals = loaded?.proposals ?? store.proposals(workspace).filter(item => item.status === "pending" && item.origin === "repository");
  const indexed = loaded?.indexed ?? new Map(store.all("SELECT path, blob FROM file_index WHERE workspace_id=?", workspace).map(row => [String(row.path), String(row.blob)]));
  const discrepancyClaims = store.all(`SELECT entity_id, claim, state FROM semantic_claims WHERE workspace_id=? AND category='discrepancy'
    AND state IN ('pending','accepted')`, workspace);
  const records = new Map<string, VerificationRecord[]>();
  for (const record of verificationRecords(store, workspace, undefined, 5_000)) {
    const list = records.get(record.requirement);
    if (list) list.push(record); else records.set(record.requirement, [record]);
  }
  return computeCoverage(entities, relationships, proposals, indexed,
    discrepancyClaims.map(row => ({ entity: String(row.entity_id),
      text: row.state === "accepted" ? String(row.claim) : `(unreviewed agent report) ${String(row.claim).slice(0, 160)}` })), records);
}

export function computeCoverage(entities: Entity[], relationships: Relationship[], pending: Proposal[], indexed: Map<string, string>,
  reported: { entity: string; text: string }[], records = new Map<string, VerificationRecord[]>()) {
  const byId = new Map(entities.map(entity => [entity.id, entity]));
  const neighbors = new Map<string, { other: string; edge: Relationship }[]>();
  for (const edge of relationships) {
    for (const [self, other] of [[edge.from, edge.to], [edge.to, edge.from]]) {
      const list = neighbors.get(self);
      if (list) list.push({ other, edge }); else neighbors.set(self, [{ other, edge }]);
    }
  }
  const proposalFor = new Map(pending.map(item => [item.entityId, item]));
  const staleSource = (entity: Entity) => indexed.size > 0 && entity.sources.some(source => indexed.get(source.path) !== source.blob);
  const featureOf = (entity: Entity) => {
    let parent = entity.parentId ? byId.get(entity.parentId) : undefined;
    for (let depth = 0; parent && depth < 8; depth++) {
      if (parent.kind === "feature") return parent;
      parent = parent.parentId ? byId.get(parent.parentId) : undefined;
    }
    const linked = (neighbors.get(entity.id) ?? []).map(item => byId.get(item.other)).find(item => item?.kind === "feature");
    return linked;
  };

  const requirements = entities.filter(entity => entity.kind === "requirement").map(requirement => {
    const implementation = new Map<string, Entity>();
    if (requirement.sources.length) implementation.set(requirement.id, requirement);
    const parent = requirement.parentId ? byId.get(requirement.parentId) : undefined;
    if (parent && !intentKinds.has(parent.kind) && !isTestEntity(parent)) implementation.set(parent.id, parent);
    for (const { other, edge } of neighbors.get(requirement.id) ?? []) {
      const entity = byId.get(other);
      if (entity && edge.origin === "manual" && !intentKinds.has(entity.kind) && !isTestEntity(entity)) implementation.set(entity.id, entity);
    }
    const tests = new Map<string, RequirementCoverage["tests"][number]>();
    for (const { other } of neighbors.get(requirement.id) ?? []) {
      const entity = byId.get(other);
      if (entity && isTestEntity(entity)) tests.set(entity.id, { id: entity.id, name: entity.name, path: entity.sources[0].path, basis: "linked" });
    }
    for (const implementer of implementation.values()) {
      for (const { other, edge } of neighbors.get(implementer.id) ?? []) {
        const entity = byId.get(other);
        if (entity && edge.to === implementer.id && isTestEntity(entity) && !tests.has(entity.id)) {
          tests.set(entity.id, { id: entity.id, name: entity.name, path: entity.sources[0].path, basis: "imports" });
        }
      }
    }
    const signals: string[] = [];
    let discrepancy = false;
    let stale = false;
    for (const entity of [requirement, ...implementation.values()]) {
      const proposal = proposalFor.get(entity.id);
      if (proposal) {
        stale = true;
        signals.push(`Source update pending review for ${entity.name}.`);
        const warning = possibleDiscrepancy(proposal, entity, requirement.expected);
        if (warning) { discrepancy = true; signals.push(warning); }
      } else if (staleSource(entity)) {
        stale = true;
        signals.push(`${entity.name} cites an older version of its source.`);
      }
      for (const item of reported.filter(report => report.entity === entity.id)) {
        discrepancy = true;
        signals.push(`Reported discrepancy: ${item.text}`);
      }
    }
    const feature = featureOf(requirement);
    const status: CoverageStatus = discrepancy ? "discrepancy" : stale ? "stale" : implementation.size ? "evidence" : "no-evidence";
    const approved = requirement.verification === "verified";
    const item = {
      id: requirement.id, name: requirement.name, approved, expected: requirement.expected,
      feature: feature ? { id: feature.id, name: feature.name } : null,
      implementation: [...implementation.values()].flatMap<RequirementCoverage["implementation"][number]>(item => {
        const paths = [...new Set(item.sources.map(source => source.path).filter(path => !isTestPath(path)))];
        return paths.length ? paths.map(path => ({ id: item.id, name: item.name, path })) : [{ id: item.id, name: item.name, path: null }];
      }),
      tests: [...tests.values()], status, signals,
    };
    const verification = summarizeVerification(records.get(requirement.id) ?? [], item);
    if (verification.state === "failing") signals.push(`${verification.failed} recorded test result${verification.failed === 1 ? "" : "s"} failing.`);
    if (verification.stale) signals.push("Some results no longer match the current implementation or requirement.");
    return { ...item, signals: [...new Set(signals)], verification } satisfies RequirementCoverage;
  });

  const summarize = (items: RequirementCoverage[]) => ({
    total: items.length,
    approved: items.filter(item => item.approved).length,
    withEvidence: items.filter(item => item.implementation.length).length,
    withTests: items.filter(item => item.tests.length).length,
    noEvidence: items.filter(item => item.status === "no-evidence").length,
    stale: items.filter(item => item.status === "stale").length,
    discrepancies: items.filter(item => item.status === "discrepancy").length,
    executed: items.filter(item => !["untested", "associated"].includes(item.verification.state)).length,
    passing: items.filter(item => ["passing", "verified"].includes(item.verification.state)).length,
    failing: items.filter(item => item.verification.state === "failing").length,
    verificationStale: items.filter(item => item.verification.state === "stale").length,
    verified: items.filter(item => item.verification.state === "verified").length,
  });
  const features = new Map<string, { id: string | null; name: string; items: RequirementCoverage[] }>();
  for (const item of requirements) {
    const key = item.feature?.id ?? "";
    const group = features.get(key) ?? { id: item.feature?.id ?? null, name: item.feature?.name ?? "Not linked to a feature", items: [] };
    group.items.push(item);
    features.set(key, group);
  }
  return {
    summary: summarize(requirements),
    features: [...features.values()].map(group => ({ id: group.id, name: group.name, summary: summarize(group.items) }))
      .sort((a, b) => Number(a.id === null) - Number(b.id === null) || a.name.localeCompare(b.name)),
    requirements: requirements.sort((a, b) => Number(b.verification.state === "failing") - Number(a.verification.state === "failing") ||
      order[a.status] - order[b.status] || Number(b.approved) - Number(a.approved) || a.name.localeCompare(b.name)),
  };
}

const order: Record<CoverageStatus, number> = { discrepancy: 0, stale: 1, "no-evidence": 2, evidence: 3 };
