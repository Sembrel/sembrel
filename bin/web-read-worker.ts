import { parentPort } from "node:worker_threads";
import { AccessError, authorizeRepository } from "../core/accounts.ts";
import type { GraphMap } from "../core/graph-delivery.ts";
import { withStore } from "../core/store.ts";
import type { WebReadRequest } from "../core/web-read-worker.ts";

type Filters = Parameters<GraphMap["concept"]>[1];
type Query = { kind: "overview" }
  | { kind: "scope"; id: string; page: number; filters: Filters; reveal?: string }
  | { kind: "concept"; id: string; filters: Filters }
  | { kind: "between"; from: string; to: string; filters: Filters; offset: number }
  | { kind: "dependencies"; id: string; hops: 1 | 2 | 3; direction: "in" | "out" | "both"; filters: Filters }
  | { kind: "path"; from: string; to: string; filters: Filters }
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
      // Reads happen inside the authorized transaction; a scope's layout runs after it, on the immutable map of that version.
      switch (query.kind) {
        case "overview": return { data: graph.overview, later: () => graph.scope("", 0, { kind: "all", label: null, origin: "all" }) };
        case "scope": return { later: () => graph.scope(query.id, query.page, query.filters, query.reveal) };
        case "concept": return { data: graph.concept(query.id, query.filters) };
        case "between": return { data: graph.between(query.from, query.to, query.filters, query.offset) };
        case "dependencies": return { data: graph.dependencies(query.id, query.hops, query.direction, query.filters) };
        case "path": return { data: graph.path(query.from, query.to, query.filters) };
        case "relationship": return { data: graph.relationship(query.edge) };
      }
        }, false), database);
    if (data && typeof data === "object" && "later" in data) {
      const { later, ...rest } = data as { later: () => Promise<unknown>; data?: unknown };
      const view = await later();
      parentPort?.postMessage({ id, data: "data" in rest ? { data: { ...(rest.data as object), scope: view } } : { data: view } });
      return;
    }
    parentPort?.postMessage({ id, data });
  } catch (error) {
    const internal = error instanceof Error && typeof (error as NodeJS.ErrnoException).code === "string";
    if (internal) console.error("[web-read-worker]", error);
    parentPort?.postMessage({
      id,
      error: error instanceof AccessError
        ? { message: error.message, status: error.status }
        : internal
          ? { message: "Sembrel could not complete the request. The error has been logged.", internal: true }
          : { message: error instanceof Error ? error.message : "The repository could not be read. Try again." },
    });
  }
});
