import { randomUUID } from "node:crypto";
import { requirementCoverage, isTestEntity } from "./coverage.ts";
import { reach } from "./milestones.ts";
import { concernLabels, concerns } from "./model.ts";
import type { Store } from "./store.ts";

export interface EnrichmentRun {
  id: string; status: "open" | "closed"; focus: string | null; createdBy: string; createdAt: number; closedAt: number | null;
  counts: { pending: number; accepted: number; dismissed: number; duplicates: number };
}

/** The steps an agent follows. Kept as data so the UI shows exactly what the agent was asked to do. */
export const enrichmentSteps = [
  "Call get_knowledge_gaps to see what Sembrel already knows and what is missing.",
  "Read the code for each gap. Prefer entry points: routes, handlers, jobs, schema, permission checks, and tests.",
  "For each user-facing capability, propose a feature (category journey) describing what a user can do, citing the route or UI file.",
  "For rules the code enforces, propose requirements with a precise expected behavior: authorization, business rules, invariants, limits, error handling and edge cases, API contracts (status codes, shapes), and data ownership and lifecycle.",
  "For cross-system dependencies and architectural boundaries, propose systems or decisions and link them with propose_link.",
  "Link requirements to the tests that check them (label \"tested by\"). Report code that contradicts approved intent with report_discrepancy.",
  "Cite indexed paths and lines for every claim. State only what the code shows; put uncertainty in the rationale. If something already exists, use propose_knowledge_update instead.",
  "Finish with record_work summarizing what you covered and what you could not determine.",
];

function counts(store: Store, workspace: string, run: string) {
  const row = store.get(`SELECT SUM(status='pending') AS pending, SUM(status='accepted') AS accepted, SUM(status='dismissed') AS dismissed,
    SUM(duplicate_of IS NOT NULL AND status='pending') AS duplicates FROM capture_proposals WHERE workspace_id=? AND run_id=?`, workspace, run);
  return { pending: Number(row?.pending ?? 0), accepted: Number(row?.accepted ?? 0), dismissed: Number(row?.dismissed ?? 0),
    duplicates: Number(row?.duplicates ?? 0) };
}

export function enrichmentRuns(store: Store, workspace: string, limit = 10): EnrichmentRun[] {
  return store.all(`SELECT id, status, focus, created_by AS createdBy, created_at AS createdAt, closed_at AS closedAt FROM enrichment_runs
    WHERE workspace_id=? ORDER BY created_at DESC LIMIT ?`, workspace, limit)
    .map(row => ({ ...row, counts: counts(store, workspace, String(row.id)) }) as unknown as EnrichmentRun);
}

/** Concrete gaps in the product model, as lists an agent or person can work through. */
export function knowledgeGaps(store: Store, workspace: string, limit = 12) {
  const entities = store.entities(workspace);
  const coverage = requirementCoverage(store, workspace).requirements;
  const features = entities.filter(entity => entity.kind === "feature");
  const present = new Set(entities.map(entity => entity.category).filter(Boolean));
  const children = new Map<string, number>();
  for (const entity of entities) if (entity.parentId) children.set(entity.parentId, (children.get(entity.parentId) ?? 0) + 1);
  const covered = new Set(coverage.map(item => item.feature?.id).filter(Boolean));
  return {
    totals: { entities: entities.length, authored: entities.filter(entity => !entity.extracted).length, features: features.length,
      requirements: coverage.length, approved: coverage.filter(item => item.approved).length },
    featuresWithoutRequirements: features.filter(feature => !covered.has(feature.id)).slice(0, limit)
      .map(feature => ({ id: feature.id, name: feature.name, path: feature.sources[0]?.path ?? null })),
    requirementsWithoutTests: coverage.filter(item => !item.tests.length).slice(0, limit).map(item => ({ id: item.id, name: item.name })),
    requirementsWithoutImplementation: coverage.filter(item => !item.implementation.length).slice(0, limit)
      .map(item => ({ id: item.id, name: item.name })),
    undescribedSystems: entities.filter(entity => entity.kind === "system" && !isTestEntity(entity) && !entity.description && !entity.expected)
      .sort((a, b) => (children.get(b.id) ?? 0) - (children.get(a.id) ?? 0)).slice(0, limit)
      .map(entity => ({ id: entity.id, name: entity.name, path: entity.sources[0]?.path ?? null })),
    missingConcerns: concerns.filter(concern => !present.has(concern)).map(concern => ({ concern, label: concernLabels[concern] })),
    decisionsWithoutContext: entities.filter(entity => entity.kind === "decision" && !entity.description).slice(0, limit)
      .map(entity => ({ id: entity.id, name: entity.name })),
  };
}

/** Opens an enrichment run, closing any previous one. Proposals submitted while it is open are grouped under it. */
export function startEnrichment(store: Store, workspace: string, actor: string, focus?: string, delegated = false) {
  return store.transaction(() => {
    if (delegated && store.get("SELECT 1 FROM enrichment_runs WHERE workspace_id=? AND status='open' AND created_by<>?", workspace, actor.slice(0,160))) {
      throw new Error("Another reviewer or agent owns the open enrichment run.");
    }
    closeEnrichment(store, workspace);
    const id = randomUUID();
    store.run("INSERT INTO enrichment_runs VALUES (?,?, 'open', ?, ?, ?, NULL)", workspace, id, focus?.trim().slice(0, 300) || null,
      actor.slice(0, 160), Date.now());
    reach(store, workspace, "enrichment.started", actor);
    // Authored knowledge and extracted features, so the agent can avoid proposing what already exists.
    const existing = store.entities(workspace).filter(entity => !entity.extracted || entity.kind === "feature")
      .slice(0, 150).map(entity => `${entity.kind}: ${entity.name}`);
    const gaps = knowledgeGaps(store, workspace);
    if (delegated) store.run("INSERT INTO enrichment_progress(workspace_id,run_id,before_coverage) VALUES (?,?,?)",
      workspace, id, JSON.stringify(gaps.totals));
    return { run: id, focus: focus ?? null, steps: delegated ? [
      "Inspect existing concepts and the current indexed source.",
      "Use manage_knowledge with this run ID to preview and apply focused changes. Pause for human judgment when intent conflicts.",
      "Connect implementation and tests, report actual results, and save a handoff for unfinished work.",
      "Finish with manage_enrichment and record remaining uncertainties.",
    ] : enrichmentSteps, gaps, existing,
      note: delegated ? "Delegated knowledge is recorded in History. Test reports and verification retain their own provenance."
        : "Everything you submit is a proposal. People review it in Sembrel before it becomes part of the product model." };
  });
}

export function closeEnrichment(store: Store, workspace: string) {
  store.run("UPDATE enrichment_runs SET status='closed', closed_at=? WHERE workspace_id=? AND status='open'", Date.now(), workspace);
}

export function finishDelegatedEnrichment(store: Store, workspace: string, actor: string, run: string, summary: string, uncertainties: string[]) {
  const row = store.get(`SELECT p.before_coverage FROM enrichment_progress p JOIN enrichment_runs r
    ON p.workspace_id=r.workspace_id AND p.run_id=r.id WHERE r.workspace_id=? AND r.id=? AND r.created_by=? AND r.status='open'`,
  workspace, run, actor.slice(0,160));
  if (!row) throw new Error("Open delegated enrichment run not found for this agent.");
  const after = knowledgeGaps(store, workspace).totals;
  store.run("UPDATE enrichment_progress SET after_coverage=?, summary=?, uncertainties=? WHERE workspace_id=? AND run_id=?",
    JSON.stringify(after), summary, JSON.stringify(uncertainties), workspace, run);
  store.run("UPDATE enrichment_runs SET status='closed', closed_at=? WHERE workspace_id=? AND id=?", Date.now(), workspace, run);
  return { run, before: JSON.parse(String(row.before_coverage)), after, auditBatches: Number(store.get(
    "SELECT count(*) AS count FROM knowledge_operations WHERE workspace_id=? AND run_id=?", workspace, run)?.count), summary, uncertainties };
}

/** A prompt a person pastes into their coding agent to start a full understanding pass. */
export function enrichmentPrompt(repository: string, focus?: string) {
  return [`Use the Sembrel MCP server to build a product model of ${repository}${focus ? `, focusing on ${focus}` : ""}.`,
    "Call start_enrichment first and follow the steps it returns. Submit findings with propose_entity, record_decision, propose_link and report_discrepancy, citing files and lines.",
    "Prefer a few precise, well-evidenced requirements over many vague ones. Stop after about 40 proposals and summarize with record_work."].join(" ");
}
