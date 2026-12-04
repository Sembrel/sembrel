import { requirementCoverage } from "./coverage.ts";
import { contextForPath, impact, locate } from "./service.ts";
import type { Store } from "./store.ts";

export function changeImpact(store: Store, workspace: string, value: string, type: "path" | "entity") {
  const project = store.workspace(workspace);
  const start = type === "path" ? contextForPath(store, workspace, value) : [locate(store, workspace, value)];
  const affected = impact(store, workspace, start.map(entity => entity.id));
  const ids = new Set(affected.map(item => item.entity.id));
  const indexed = new Map(store.all("SELECT path, blob FROM file_index WHERE workspace_id=?", workspace)
    .map(row => [String(row.path), String(row.blob)]));
  const requirements = requirementCoverage(store, workspace).requirements.filter(item =>
    ids.has(item.id) || (item.feature && ids.has(item.feature.id)) ||
    item.implementation.some(source => ids.has(source.id)) || item.tests.some(test => ids.has(test.id)));
  const linked = new Set(ids);
  for (const item of requirements) linked.add(item.id);
  const decisions = new Set(affected.filter(item => item.entity.kind === "decision").map(item => item.entity.id));
  const decisionIds = new Set(store.entities(workspace).filter(item => item.kind === "decision").map(item => item.id));
  for (const edge of store.relationships(workspace)) {
    if (decisionIds.has(edge.from) && linked.has(edge.to)) decisions.add(edge.from);
    if (decisionIds.has(edge.to) && linked.has(edge.from)) decisions.add(edge.to);
  }
  const summary = (id: string, sourceCount = 3) => {
    const entity = store.entity(workspace, id);
    return { id, name: entity.name, kind: entity.kind, approved: entity.verification === "verified",
      sources: entity.sources.slice(0, sourceCount).map(({ path, line, blob }) => ({ path, line, blob })) };
  };
  return {
    revision: project.snapshot ?? project.commit,
    reference: { value, type },
    mapped: affected.slice(0, 40).map(({ entity, distance }) => ({
      ...summary(entity.id), distance,
      staleEvidence: !project.demo && entity.sources.some(source => indexed.get(source.path) !== source.blob),
    })),
    requirements: requirements.slice(0, 20).map(item => ({
      id: item.id, name: item.name, approved: item.approved, tests: item.tests.slice(0, 6),
      testsOmitted: Math.max(0, item.tests.length - 6),
      verification: item.verification.state, staleResults: item.verification.stale,
      signal: item.status === "discrepancy" ? "potential-drift" : item.status === "stale" ? "stale-evidence" : "review-impact",
      details: item.signals.slice(0, 3).map(signal => signal.slice(0, 200)),
    })),
    decisions: [...decisions].slice(0, 12).map(id => summary(id)),
    totals: { mapped: affected.length, requirements: requirements.length, decisions: decisions.size },
    note: affected.length
      ? "Mapped impact follows indexed relationships. Review linked intent and tests for behavioral impact. Reported discrepancies need source review."
      : "No mapped concepts cite this reference in the published index. Check the path or index the source first.",
  };
}
