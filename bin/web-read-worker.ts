import { parentPort } from "node:worker_threads";
import { AccessError, authorizeRepository } from "../core/accounts.ts";
import type { GraphMap } from "../core/graph-delivery.ts";
import { withStore } from "../core/store.ts";
import type { WebReadRequest } from "../core/web-read-worker.ts";

type Query = { kind: "overview" }
  | { kind: "tiles"; tiles: Parameters<GraphMap["tiles"]>[0] }
  | { kind: "area"; id: string; page: number; filter: Parameters<GraphMap["area"]>[2] }
  | { kind: "bundles"; filters: Parameters<GraphMap["bundles"]>[0] }
  | { kind: "concept"; id: string; filters: Parameters<GraphMap["concept"]>[1] }
  | { kind: "focus"; id: string; hops: 1 | 2; direction: Parameters<GraphMap["focus"]>[2]; expanded: string[]; filters: Parameters<GraphMap["focus"]>[4] }
  | { kind: "path"; from: string; to: string; filters: Parameters<GraphMap["path"]>[2] }
  | { kind: "relationship"; edge: Parameters<GraphMap["relationship"]>[0] };

parentPort?.on("message", async (request: WebReadRequest & { id: number; database: string }) => {
  const { id, database, workspace, principal } = request;
  try {
    const taskContext = request.action === "task" ? (await import("../core/task-context.ts")).workspaceTaskContext : undefined;
    const impact = request.action === "change-impact" ? (await import("../core/change-impact.ts")).changeImpact : undefined;
    const inspect = request.action === "code-intelligence" ? (await import("../core/intelligence-synthesis.ts")).inspectIntelligence : undefined;
    const coverage = request.action === "view-details" || request.action === "knowledge-coverage" ? await import("../core/coverage.ts") : undefined;
    const maintenance = request.action === "view-details" && request.view === "maintenance" ? await import("../core/lifecycle.ts") : undefined;
    const data = withStore(store => store.transaction(() => {
      authorizeRepository(store, principal, workspace, "viewer");
      if (request.action === "task") {
        if (request.sibling) authorizeRepository(store, principal, request.sibling, "viewer");
        const result = taskContext!(store, workspace, request.task,
          { budget: request.budget, explain: request.explain, semantic: request.semantic }, request.sibling);
        return { ...result, references: store.conceptReferences(workspace, [
          ...result.discrepancies.map(item => item.entity), ...result.constraints.map(item => item.entity),
          ...result.tests.flatMap(item => item.covers), ...result.impact.flatMap(item => [item.id, item.dependsOn]),
        ]) };
      }
      if (request.action === "change-impact") return impact!(store, workspace, request.value, request.type);
      if (request.action === "code-intelligence") return inspect!(store, workspace, request.query);
      if (request.action === "knowledge-coverage") return request.focus
        ? coverage!.workspaceInvestigationRequest(store, workspace, request.focus) : coverage!.workspaceKnowledgeCoverage(store, workspace);
      if (request.action === "view-details") {
        if (request.view === "coverage") {
          const result = coverage!.requirementCoverage(store, workspace);
          return { coverage: result, references: store.conceptReferences(workspace, result.requirements.flatMap(item => item.implementation.map(impl => impl.id))) };
        }
        const entities = store.entities(workspace);
        const duplicates = maintenance!.duplicates(entities);
        const intent = entities.filter(entity => (entity.kind === "requirement" || entity.kind === "decision") && entity.expected.trim());
        const conflicts = intent.length < 2 ? [] : maintenance!.conflicts(intent, coverage!.requirementCoverage(store, workspace).requirements);
        const ids = new Set([...duplicates.flatMap(pair => [pair.keep.id, pair.other.id]), ...conflicts.flatMap(pair => [pair.a.id, pair.b.id])]);
        return { duplicates, conflicts, entities: entities.filter(entity => ids.has(entity.id)).map(({ id, kind, expected }) => ({ id, kind, expected })) };
      }
      const query = request.query as Query;
      const graph = store.graphMap(workspace, query.kind === "overview" ? undefined : request.version);
      if (!graph) return { stale: true };
      switch (query.kind) {
        case "overview": return { data: graph.overview };
        case "tiles": return { data: graph.tiles(query.tiles) };
        case "area": return { data: graph.area(query.id, query.page, query.filter) };
        case "bundles": return { data: graph.bundles(query.filters) };
        case "concept": return { data: graph.concept(query.id, query.filters) };
        case "focus": return { data: graph.focus(query.id, query.hops, query.direction, query.expanded, query.filters) };
        case "path": return { data: graph.path(query.from, query.to, query.filters) };
        case "relationship": return { data: graph.relationship(query.edge) };
      }
    }, false), database);
    parentPort?.postMessage({ id, data });
  } catch (error) {
    parentPort?.postMessage({ id, error: error instanceof AccessError ? { message: error.message, status: error.status }
      : { message: error instanceof Error ? error.message : "The repository could not be read. Try again." } });
  }
});
