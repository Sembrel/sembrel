import { degree, groupEntities, indexGraph } from "./graph.ts";
import type { GraphIndex, Group } from "./graph.ts";
import { dependencyView, pathView, placeScope, relationshipsBetween, ScopeModel, scopeMembers } from "./graph-scope.ts";
import type { FocusView, ScopeFilters, ScopeView } from "./graph-scope.ts";
import { kinds } from "./model.ts";
import type { Entity, Kind, Relationship } from "./model.ts";

export type GraphFilters = ScopeFilters;
export const graphDefaults: GraphFilters = { kind: "all", label: null, origin: "all" };
export interface GraphMapOverview {
  version: number; concepts: number; relationships: number; areas: number; labels: string[];
  counts: Record<Kind, number>; origins: Record<Relationship["origin"], number>;
}
export type GraphRelation = { edge: Relationship; other: GraphConceptRef };
export type GraphConceptRef = Pick<Entity, "id" | "name" | "kind" | "verification"> & { path?: string };
export type GraphConcept = {
  entity: Entity; area: string; scope: string | null; page: number;
  incoming: GraphRelation[]; outgoing: GraphRelation[]; incomingCount: number; outgoingCount: number;
};
export const graphEdgeKey = (edge: Relationship) => JSON.stringify([edge.from, edge.to, edge.label, edge.origin]);
const matches = (edge: Relationship, filters: GraphFilters) =>
  (filters.label === null || edge.label === filters.label) && (filters.origin === "all" || edge.origin === filters.origin);

/**
 * One map per published graph version: the index, the grouping and the scope model, built once. Scope layouts are computed
 * on demand and kept in a small cache, so a version never sends more than one bounded scope at a time.
 */
export class GraphMap {
  readonly overview: GraphMapOverview;
  private index: GraphIndex;
  private groups: Map<string, Group>;
  private groupOf: Map<string, string>;
  private model: ScopeModel;
  private views = new Map<string, Promise<ScopeView | null>>();

  constructor(version: number, entities: Entity[], relationships: Relationship[]) {
    this.index = indexGraph(entities, relationships);
    const { groups, groupOf } = groupEntities(this.index);
    this.groupOf = groupOf;
    this.groups = new Map(groups.map(group => [group.id, group]));
    this.model = new ScopeModel(this.index, groups, groupOf);
    const counts = Object.fromEntries(kinds.map(kind => [kind, 0])) as Record<Kind, number>;
    for (const entity of entities) counts[entity.kind]++;
    const origins = { observed: 0, manual: 0 };
    for (const edge of relationships) origins[edge.origin]++;
    this.overview = { version, concepts: entities.length, relationships: relationships.length, areas: groups.length,
      labels: [...new Set(relationships.map(edge => edge.label))].sort(), counts, origins };
  }

  /** A scope, placed. With `reveal`, the scope and page that show that concept as itself. Results are cached per version. */
  scope(id: string, page: number, filters: GraphFilters, reveal?: string): Promise<ScopeView | null> {
    if (reveal) {
      const found = this.model.locate(reveal);
      if (!found) return Promise.resolve(null);
      ({ scope: id, page } = found);
    }
    const key = JSON.stringify([id, page, filters]);
    let view = this.views.get(key);
    if (view) { this.views.delete(key); this.views.set(key, view); return view; }
    const built = this.model.build(id, page, filters);
    view = built ? placeScope(built) : Promise.resolve(null);
    if (this.views.size >= 48) this.views.delete(this.views.keys().next().value!);
    this.views.set(key, view);
    return view;
  }

  concept(id: string, filters: GraphFilters): GraphConcept | null {
    const entity = this.index.byId.get(id);
    if (!entity) return null;
    const incoming = (this.index.into.get(id) ?? []).filter(edge => matches(edge, filters));
    const outgoing = (this.index.out.get(id) ?? []).filter(edge => matches(edge, filters));
    const preview = (edges: Relationship[], field: "to" | "from") => edges.toSorted((a, b) => degree(this.index, b[field]) - degree(this.index, a[field]))
      .slice(0, 12).map(edge => ({ edge, other: this.ref(edge[field]) }));
    const found = this.model.locate(id);
    return { entity, area: this.groups.get(this.groupOf.get(id)!)!.name, scope: found?.scope ?? null, page: found?.page ?? 0,
      incoming: preview(incoming, "from"), outgoing: preview(outgoing, "to"), incomingCount: incoming.length, outgoingCount: outgoing.length };
  }

  private ref(id: string): GraphConceptRef {
    const { name, kind, verification, sources } = this.index.byId.get(id)!;
    return { id, name, kind, verification, path: sources[0]?.path };
  }

  relationship(edge: Relationship) {
    if (!(this.index.out.get(edge.from) ?? []).some(candidate => graphEdgeKey(candidate) === graphEdgeKey(edge))) return null;
    return { from: this.index.byId.get(edge.from)!, to: this.index.byId.get(edge.to)! };
  }

  /** The relationships an edge of a view stands for. */
  between(from: string, to: string, filters: GraphFilters, offset: number) {
    return relationshipsBetween(this.index, id => scopeMembers(this.index, this.groups, id), from, to, filters, offset);
  }

  dependencies(id: string, hops: 1 | 2 | 3, direction: "in" | "out" | "both", filters: GraphFilters): FocusView | null {
    return dependencyView(this.index, id, hops, direction, filters);
  }

  path(from: string, to: string, filters: GraphFilters) {
    return pathView(this.index, from, to, filters);
  }
}
