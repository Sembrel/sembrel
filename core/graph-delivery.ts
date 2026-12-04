import { bundle, groupEntities, indexGraph, mapLayout, neighbourhood, neighbourhoodLayout, NODE, summarizeMap } from "./graph.ts";
import type { Box, GraphOverview, Group, GroupBox, MapLayout, Point } from "./graph.ts";
import type { Entity, Kind, Relationship } from "./model.ts";

export const graphCell = 1200;
export const graphTileLimit = 24;
export const graphAreaPageSize = 20;
export type GraphFilters = { kind: Kind | "all"; label: string | null; origin: Relationship["origin"] | "all" };
export const graphDefaults: GraphFilters = { kind: "all", label: null, origin: "all" };
export type GraphPoint = Point & Pick<Entity, "id" | "name" | "kind"> & { area: string };
export type GraphTile = { key: string; points: GraphPoint[]; edges: Relationship[] };
export type GraphMapOverview = GraphOverview & { version: number };
export type GraphFocus = { points: GraphPoint[]; edges: Relationship[]; total: number; truncated: boolean };
export type GraphRelation = { edge: Relationship; other: GraphPoint };
export type GraphConcept = { entity: Entity; point: GraphPoint;
  incoming: GraphRelation[]; outgoing: GraphRelation[]; incomingCount: number; outgoingCount: number };
/** A tile: cell (x, y) of area `a` (its index in the overview), measured from the area's card in steps of graphCell × the area's scale. */
export type Cell = { a: number; x: number; y: number };
export const graphKey = (a: number, x: number, y: number) => `${a}:${x}:${y}`;
const cellSize = (box: GroupBox) => graphCell * box.scale;

/**
 * The tiles covering `visible` in the areas `include` selects, nearest the middle of the view first. Each area has its own grid,
 * so a tile holds about the same number of concepts whether the area is a 40-concept card or a card of 11,000.
 */
export function graphCells(visible: Box, boxes: GroupBox[], include: (index: number) => boolean = () => true): Cell[] {
  const found: (Cell & { distance: number })[] = [];
  const cx = visible.x + visible.width / 2, cy = visible.y + visible.height / 2;
  boxes.forEach((box, a) => {
    if (!include(a) || box.x > visible.x + visible.width || box.x + box.width < visible.x ||
      box.y > visible.y + visible.height || box.y + box.height < visible.y) return;
    const size = cellSize(box), margin = NODE.width * box.scale;
    const left = Math.max(0, Math.floor((visible.x - box.x - margin) / size)), right = Math.floor((visible.x + visible.width - box.x) / size);
    const top = Math.max(0, Math.floor((visible.y - box.y - margin) / size)), bottom = Math.floor((visible.y + visible.height - box.y) / size);
    const last = Math.floor(box.width / size), lastRow = Math.floor(box.height / size);
    for (let x = left; x <= Math.min(right, last); x++) for (let y = top; y <= Math.min(bottom, lastRow); y++) {
      found.push({ a, x, y, distance: (box.x + (x + 0.5) * size - cx) ** 2 + (box.y + (y + 0.5) * size - cy) ** 2 });
    }
  });
  return found.sort((p, q) => p.distance - q.distance).slice(0, graphTileLimit).map(({ a, x, y }) => ({ a, x, y }));
}

export const graphEdgeKey = (edge: Relationship) => JSON.stringify([edge.from, edge.to, edge.label, edge.origin]);
export const graphMatches = (edge: Relationship, filters: GraphFilters) =>
  (filters.label === null || edge.label === filters.label) && (filters.origin === "all" || edge.origin === filters.origin);

/** One deterministic map per published graph version. Retain a few small maps or one very large map. */
export class GraphMap {
  readonly overview: GraphMapOverview;
  private index: ReturnType<typeof indexGraph>;
  private layout: MapLayout;
  private groupOf: Map<string, string>;
  private groups: Map<string, Group>;
  private cells = new Map<string, string[]>();
  private focusPositions = new Map<string, Map<string, Point>>();

  constructor(version: number, entities: Entity[], relationships: Relationship[]) {
    this.index = indexGraph(entities, relationships);
    const { groups, groupOf } = groupEntities(this.index);
    this.groupOf = groupOf;
    this.groups = new Map(groups.map(group => [group.id, group]));
    this.layout = mapLayout(this.index, groups, groupOf);
    this.overview = { ...summarizeMap(this.index, groups, groupOf, this.layout), version };
    const areas = new Map(this.layout.groups.map((box, a) => [box.id, a]));
    for (const [id, point] of this.layout.positions) {
      const a = areas.get(groupOf.get(id)!)!, box = this.layout.groups[a], size = cellSize(box);
      const key = graphKey(a, Math.floor((point.x - box.x) / size), Math.floor((point.y - box.y) / size));
      const occupants = this.cells.get(key);
      if (occupants) occupants.push(id); else this.cells.set(key, [id]);
    }
  }

  private point(id: string, position = this.layout.positions.get(id)!): GraphPoint {
    const { name, kind } = this.index.byId.get(id)!;
    return { id, name, kind, ...position, area: this.groupOf.get(id)! };
  }

  tiles(tiles: Cell[]): GraphTile[] {
    return tiles.map(({ a, x, y }) => {
      const key = graphKey(a, x, y);
      const ids = this.cells.get(key) ?? [];
      const edges = new Map<string, Relationship>();
      for (const id of ids) {
        for (const edge of (this.index.out.get(id) ?? []).slice(0, 8).concat((this.index.into.get(id) ?? []).slice(0, 8))) {
          if (edges.size >= 256) break;
          edges.set(graphEdgeKey(edge), edge);
        }
      }
      return { key, points: ids.map(id => this.point(id)), edges: [...edges.values()] };
    });
  }

  area(id: string, page: number, kind: GraphFilters["kind"]) {
    const group = this.groups.get(id);
    if (!group) return null;
    const members = kind === "all" ? group.members : group.members.filter(member => this.index.byId.get(member)?.kind === kind);
    const start = page * graphAreaPageSize;
    return { total: members.length, members: members.slice(start, start + graphAreaPageSize).map(member => this.point(member)) };
  }

  bundles(filters: GraphFilters) {
    return bundle(this.index.edges.filter(edge => graphMatches(edge, filters) && (filters.kind === "all" ||
      (this.index.byId.get(edge.from)?.kind === filters.kind && this.index.byId.get(edge.to)?.kind === filters.kind))), this.groupOf);
  }

  concept(id: string, filters: GraphFilters): GraphConcept | null {
    const entity = this.index.byId.get(id);
    if (!entity) return null;
    const incoming = (this.index.into.get(id) ?? []).filter(edge => graphMatches(edge, filters));
    const outgoing = (this.index.out.get(id) ?? []).filter(edge => graphMatches(edge, filters));
    const preview = (edges: Relationship[], field: "to" | "from") => edges.slice(0, 12).map(edge => ({ edge, other: this.point(edge[field]) }));
    return { entity, point: this.point(id), incoming: preview(incoming, "from"), outgoing: preview(outgoing, "to"),
      incomingCount: incoming.length, outgoingCount: outgoing.length };
  }

  relationship(edge: Relationship) {
    if (!(this.index.out.get(edge.from) ?? []).some(candidate => graphEdgeKey(candidate) === graphEdgeKey(edge))) return null;
    return { from: this.index.byId.get(edge.from)!, to: this.index.byId.get(edge.to)! };
  }

  focus(id: string, hops: 1 | 2, direction: "in" | "out" | "both", expanded: string[], filters: GraphFilters): GraphFocus | null {
    if (!this.index.byId.has(id)) return null;
    const options = { labels: filters.label === null ? undefined : new Set([filters.label]), origin: filters.origin === "all" ? undefined : filters.origin };
    const visible = neighbourhood(this.index, id, { hops, direction, ...options, limit: 180 });
    let positions = this.focusPositions.get(id);
    if (!positions) {
      const canonical = neighbourhood(this.index, id, { hops: 2, direction: "both", limit: 260 });
      positions = neighbourhoodLayout(this.index, canonical, id);
      if (this.focusPositions.size >= 12) this.focusPositions.delete(this.focusPositions.keys().next().value!);
      this.focusPositions.set(id, positions);
    }
    const points = new Map<string, GraphPoint>();
    let right = Math.max(0, ...[...positions.values()].map(point => point.x)) + NODE.column + 130;
    const add = (other: string, offset: number, anchor: number) => {
      const placed = positions.get(other);
      const point = placed ?? { x: right + Math.floor(offset / 12) * NODE.column, y: anchor + (offset % 12) * NODE.row };
      if (!placed && positions.size < 720) positions.set(other, point);
      points.set(other, this.point(other, point));
    };
    const initial = [...visible.distance.keys()].filter(other => other === id || filters.kind === "all" || this.index.byId.get(other)?.kind === filters.kind);
    initial.forEach((other, i) => add(other, i, 0));
    right += Math.ceil(initial.length / 12) * NODE.column;
    for (const parent of expanded) {
      const anchor = points.get(parent);
      if (!anchor) continue;
      const local = neighbourhood(this.index, parent, { hops: 1, direction, ...options, limit: 24 });
      const fresh = [...local.distance.keys()].filter(other => !points.has(other) && (filters.kind === "all" || this.index.byId.get(other)?.kind === filters.kind));
      fresh.forEach((other, i) => add(other, i, anchor.y));
      right += Math.ceil(fresh.length / 12) * NODE.column + 80;
    }
    const edges: Relationship[] = [];
    for (const point of points.values()) {
      for (const edge of this.index.out.get(point.id) ?? []) if (points.has(edge.to) && graphMatches(edge, filters) && edges.length < 480) edges.push(edge);
    }
    return { points: [...points.values()], edges, total: visible.total, truncated: visible.truncated };
  }

  path(from: string, to: string, filters: GraphFilters): GraphFocus | null {
    if (!this.index.byId.has(from) || !this.index.byId.has(to)) return null;
    const previous = new Map<string, Relationship>();
    const seen = new Set([from]);
    let frontier = [from];
    search: for (let depth = 0; depth < 10 && frontier.length && !seen.has(to); depth++) {
      const next: string[] = [];
      for (const id of frontier) for (const edge of this.index.out.get(id) ?? []) {
        if (seen.has(edge.to) || !graphMatches(edge, filters) || (filters.kind !== "all" && edge.to !== to && this.index.byId.get(edge.to)?.kind !== filters.kind)) continue;
        seen.add(edge.to); previous.set(edge.to, edge); next.push(edge.to);
        if (edge.to === to || seen.size >= 10_000) break search;
      }
      if (seen.size >= 10_000) break;
      frontier = next;
    }
    if (!seen.has(to)) return { points: [], edges: [], total: 0, truncated: seen.size >= 10_000 || frontier.length > 0 };
    const edges: Relationship[] = [];
    for (let id = to; id !== from;) { const edge = previous.get(id)!; edges.unshift(edge); id = edge.from; }
    return { points: [from, ...edges.map(edge => edge.to)].map((id, i) => this.point(id, { x: i * (NODE.column + 36), y: 0 })),
      edges, total: edges.length, truncated: false };
  }
}
