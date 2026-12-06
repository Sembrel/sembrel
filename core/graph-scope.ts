/**
 * Scoped architecture views: Project → area → section → block → concept, each a bounded graph with its own deterministic
 * layout. A scope's children are the next level down; relationships between members of different children are counted
 * into one edge per pair; relationships that leave the scope are counted into a few external neighbours. Grouping comes from
 * `groupEntities` (authored parents first, then repository paths) and is presentation only: nothing here changes a concept,
 * its relationships or its approval.
 */
import { degree } from "./graph.ts";
import type { GraphIndex, Group } from "./graph.ts";
import { architectureLayout } from "./graph-elk.ts";
import { layout } from "./graph-layout.ts";
import type { Layout, Point } from "./graph-layout.ts";
import { kinds } from "./model.ts";
import type { Entity, Kind, Relationship, Verification } from "./model.ts";

export interface ScopeFilters { kind: "all" | Kind; label: string | null; origin: "all" | Relationship["origin"] }
export const scopeDefaults: ScopeFilters = { kind: "all", label: null, origin: "all" };
export type ScopeType = "project" | "area" | "section" | "block";
export type NodeType = "area" | "section" | "block" | "concept" | "external";

export interface ScopeNode {
  id: string; type: NodeType; name: string; x: number; y: number; width: number; height: number; layer: number;
  /** Containers: concepts inside and their kinds. Concepts: kind, approval and where the evidence lives. */
  total?: number; counts?: Record<Kind, number>; kind?: Kind; verification?: Verification; extracted?: boolean; path?: string;
  /** Relationships of this node with anything (in the whole repository), so a quiet node in this scope is not mistaken for an isolated one. */
  inbound: number; outbound: number; cyclic?: boolean; shelved?: boolean;
  /** Container and external nodes: the scope they open. */
  scope?: string;
  /** Dependency and path views: hops from the focus (negative for what points at it). */
  distance?: number;
}
export interface ScopeEdge {
  id: string; from: string; to: string; count: number; labels: Record<string, number>; authored: number; observed: number;
  cyclic: boolean; reversed: boolean; points: Point[];
  /** A single underlying relationship, when the edge stands for exactly one. */
  relationship?: Relationship;
}
export interface ScopeConnection { from: string; to: string; count: number; authored: number; observed: number }
export interface ScopeCrumb { id: string; name: string; type: ScopeType }
export interface ScopeView {
  id: string; type: ScopeType; name: string; trail: ScopeCrumb[]; basis: string; total: number;
  nodes: ScopeNode[]; edges: ScopeEdge[]; width: number; height: number; shelf: { y: number; count: number } | null;
  page: number; pages: number; children: number; childType: NodeType;
  /** Connections not drawn because the level is dense: counted, listed, and shown in the inspector. */
  connections: ScopeConnection[];
  limits: { externalShown: number; externalTotal: number; externalRelationships: number; hiddenByFilter: number; selfLoops: number; hiddenEdges: number; hiddenRelationships: number };
  /** Which engine placed this view. */
  engine: "elk" | "sembrel";
  layoutMs: number;
}

/** Nodes per page: about what a laptop canvas shows at a readable zoom. */
export const scopePageSize = 30;
/** At or below this many concepts a scope lists its concepts instead of containers. */
export const conceptThreshold = 40;
const externalLimit = 6;
export const SIZE = {
  container: { width: 232, height: 62 }, concept: { width: 228, height: 44 }, external: { width: 196, height: 38 },
} as const;

type Resolved = { id: string; type: ScopeType; members: string[]; children: Child[] };
type Child = { id: string; type: Exclude<NodeType, "external">; name: string; members: string[]; scope?: string };

const emptyCounts = () => Object.fromEntries(kinds.map(kind => [kind, 0])) as Record<Kind, number>;
const matches = (edge: Relationship, filters: ScopeFilters) =>
  (filters.label === null || edge.label === filters.label) && (filters.origin === "all" || edge.origin === filters.origin);

/** Scope ids are paths: "" is the project, "a:<area>", "a:<area>/s:<section>", "a:<area>/b:<block>". */
export function parseScope(id: string) {
  const parts = id ? id.split("/") : [];
  const area = parts[0]?.startsWith("a:") ? parts[0].slice(2) : undefined;
  const second = parts[1];
  return { area, section: second?.startsWith("s:") ? Number(second.slice(2)) : undefined, block: second?.startsWith("b:") ? Number(second.slice(2)) : undefined };
}

export class ScopeModel {
  private groups: Map<string, Group>;
  private order: Group[];
  private blockOf = new Map<string, number>();
  private sectionIndex = new Map<string, Map<string, number>>();

  private index: GraphIndex;
  private groupOf: Map<string, string>;

  constructor(index: GraphIndex, groups: Group[], groupOf: Map<string, string>) {
    this.index = index;
    this.groupOf = groupOf;
    this.order = groups;
    this.groups = new Map(groups.map(group => [group.id, group]));
    for (const group of groups) {
      group.subgroups.forEach((block, i) => { for (const id of block.members) this.blockOf.set(id, i); });
      this.sectionIndex.set(group.id, new Map(group.sections.map((section, i) => [section.name, i])));
    }
  }

  private conceptOrder = (a: string, b: string) =>
    degree(this.index, b) - degree(this.index, a) || this.index.byId.get(a)!.name.localeCompare(this.index.byId.get(b)!.name) || a.localeCompare(b);

  /** Members and the children a scope shows, after the rules that keep every level useful. */
  private resolve(id: string): Resolved | null {
    const { area, section, block } = parseScope(id);
    const group = area ? this.groups.get(area) : undefined;
    if (area && !group) return null;
    if (!group) {
      // A project with one area opens straight into it.
      if (this.order.length === 1) return { ...this.resolve(`a:${this.order[0].id}`)!, id: "", type: "project" as const };
      return { id, type: "project" as const, members: [...this.index.byId.keys()],
        children: this.order.map(item => ({ id: `a:${item.id}`, type: "area" as const, name: item.name, members: item.members, scope: `a:${item.id}` })) };
    }
    if (section !== undefined) {
      const name = group.sections[section]?.name;
      if (name === undefined) return null;
      const blocks = group.subgroups.map((item, i) => ({ item, i })).filter(({ item }) => item.section === name);
      const members = blocks.flatMap(({ item }) => item.members);
      return { id, type: "section" as const, members, children: this.containers(blocks.map(({ item, i }) => ({ id: `a:${group.id}/b:${i}`, name: item.label || item.name || "Other", members: item.members })), members) };
    }
    if (block !== undefined) {
      const item = group.subgroups[block];
      if (!item) return null;
      return { id, type: "block" as const, members: item.members, children: this.concepts(item.members) };
    }
    const members = group.members;
    if (group.sections.length >= 2 && members.length > conceptThreshold) {
      return { id, type: "area" as const, members, children: group.sections.map((item, i) => ({ id: `a:${group.id}/s:${i}`, type: "section" as const, name: item.name,
        members: item.members, scope: `a:${group.id}/s:${i}` })) };
    }
    return { id, type: "area" as const, members, children: this.containers(group.subgroups.map((item, i) => ({ id: `a:${group.id}/b:${i}`, name: item.label || item.name || "Other", members: item.members })), members) };
  }

  /** Blocks become containers; a block of one is shown as its concept; a small scope lists its concepts. */
  private containers(blocks: { id: string; name: string; members: string[] }[], members: string[]): Child[] {
    if (members.length <= conceptThreshold || blocks.length < 2) return this.concepts(members);
    return blocks.map(item => item.members.length === 1
      ? this.concept(item.members[0])
      : { id: item.id, type: "block" as const, name: item.name, members: item.members, scope: item.id });
  }

  private concept(id: string): Child { return { id, type: "concept", name: this.index.byId.get(id)!.name, members: [id] }; }
  private concepts(members: string[]): Child[] { return members.toSorted(this.conceptOrder).map(id => this.concept(id)); }

  trail(id: string): ScopeCrumb[] {
    const { area, section, block } = parseScope(id);
    const crumbs: ScopeCrumb[] = [{ id: "", name: "Project", type: "project" }];
    const group = area ? this.groups.get(area) : undefined;
    if (!group || this.order.length === 1 && section === undefined && block === undefined) return crumbs;
    if (this.order.length > 1) crumbs.push({ id: `a:${group.id}`, name: group.name, type: "area" });
    const blockItem = block !== undefined ? group.subgroups[block] : undefined;
    const sectionAt = section ?? (blockItem && group.sections.length >= 2 && group.members.length > conceptThreshold ? this.sectionIndex.get(group.id)!.get(blockItem.section) : undefined);
    if (sectionAt !== undefined && group.sections[sectionAt]) crumbs.push({ id: `a:${group.id}/s:${sectionAt}`, name: group.sections[sectionAt].name, type: "section" });
    if (blockItem) crumbs.push({ id, name: blockItem.label || blockItem.name || "Other", type: "block" });
    return crumbs;
  }

  /** Where a concept is shown as itself: the shallowest scope listing it (most context), and the page it is on. */
  locate(conceptId: string) {
    if (!this.index.byId.has(conceptId)) return null;
    const area = this.groupOf.get(conceptId)!;
    const candidates = [`a:${area}/b:${this.blockOf.get(conceptId)}`, ...this.groups.get(area)!.sections.map((_, i) => `a:${area}/s:${i}`), `a:${area}`, ""];
    for (const scope of candidates.reverse()) {
      const resolved = this.resolve(scope);
      if (!resolved) continue;
      const at = resolved.children.findIndex(child => child.type === "concept" && child.id === conceptId);
      if (at >= 0) return { scope: resolved.id, page: Math.floor(at / scopePageSize) };
    }
    return null;
  }

  /** The view laid out by the built-in engine (tests, tools and the fallback). The server uses `build` and `placeScope`. */
  view(id: string, page: number, filters: ScopeFilters): ScopeView | null {
    const started = performance.now();
    const view = this.build(id, page, filters);
    if (!view) return null;
    const placed = finish(view.nodes, view.edges, layout(view.nodes.map(node => ({ id: node.id, width: node.width, height: node.height })), view.edges));
    return { ...view, ...placed, limits: { ...view.limits, selfLoops: placed.selfLoops }, engine: "sembrel", layoutMs: Math.round((performance.now() - started) * 10) / 10 };
  }

  /** A scope's nodes and counted edges, not yet placed. */
  build(id: string, page: number, filters: ScopeFilters): ScopeView | null {
    const resolved = this.resolve(id);
    if (!resolved) return null;
    const visibleChildren = filters.kind === "all" ? resolved.children
      : resolved.children.filter(child => child.type !== "concept" || this.index.byId.get(child.id)!.kind === filters.kind);
    const pages = Math.max(1, Math.ceil(visibleChildren.length / scopePageSize));
    const at = Math.min(Math.max(0, page), pages - 1);
    const shown = visibleChildren.slice(at * scopePageSize, (at + 1) * scopePageSize);
    const memberSet = new Set(resolved.members);
    const childOf = new Map<string, string>();
    for (const child of shown) for (const member of child.members) childOf.set(member, child.id);
    const inScope = (member: string) => memberSet.has(member);

    // Relationships between shown children, and to the outside, counted once per pair.
    const pairs = new Map<string, ScopeEdge>();
    const outside = new Map<string, { id: string; name: string; scope: string; inbound: number; outbound: number; members: Set<string> }>();
    let externalRelationships = 0, hiddenByFilter = 0;
    const count = (from: string, to: string, edge: Relationship) => {
      const key = `${from}\u0000${to}`;
      let item = pairs.get(key);
      if (!item) pairs.set(key, item = { id: key, from, to, count: 0, labels: {}, authored: 0, observed: 0, cyclic: false, reversed: false, points: [], relationship: edge });
      item.count++;
      item.labels[edge.label] = (item.labels[edge.label] ?? 0) + 1;
      if (edge.origin === "manual") item.authored++; else item.observed++;
      if (item.count > 1) delete item.relationship;
    };
    for (const child of shown) for (const member of child.members) {
      for (const edge of this.index.out.get(member) ?? []) {
        if (!matches(edge, filters)) { hiddenByFilter++; continue; }
        const target = childOf.get(edge.to);
        if (target) { if (target !== child.id) count(child.id, target, edge); continue; }
        if (inScope(edge.to)) continue; // to a member on another page
        externalRelationships++;
        const other = this.outsideScope(id, edge.to);
        const entry = outside.get(other.scope) ?? outside.set(other.scope, { ...other, inbound: 0, outbound: 0, members: new Set() }).get(other.scope)!;
        entry.outbound++;
        entry.members.add(`${child.id}\u0000out`);
        count(child.id, `x:${other.scope}`, edge);
      }
      for (const edge of this.index.into.get(member) ?? []) {
        if (!matches(edge, filters) || inScope(edge.from)) continue;
        externalRelationships++;
        const other = this.outsideScope(id, edge.from);
        const entry = outside.get(other.scope) ?? outside.set(other.scope, { ...other, inbound: 0, outbound: 0, members: new Set() }).get(other.scope)!;
        entry.inbound++;
        count(`x:${other.scope}`, child.id, edge);
      }
    }
    // Keep the strongest external neighbours; the rest are counted, not drawn.
    const strongest = [...outside.values()].sort((a, b) => b.inbound + b.outbound - a.inbound - a.outbound || a.name.localeCompare(b.name)).slice(0, externalLimit);
    const kept = new Set(strongest.map(item => `x:${item.scope}`));
    const candidates = [...pairs.values()].filter(edge => (!edge.from.startsWith("x:") || kept.has(edge.from)) && (!edge.to.startsWith("x:") || kept.has(edge.to)));
    // A dense level draws its strongest connections: every node keeps its strongest way out and way in, then the heaviest
    // fill the budget. The rest are listed (not drawn) so the inspector can still account for every relationship.
    const budget = Math.max(24, Math.round((shown.length + strongest.length) * 2.2));
    let edges = candidates;
    let connections: ScopeConnection[] = [];
    if (candidates.length > budget) {
      const ranked = candidates.toSorted((a, b) => b.count - a.count || a.id.localeCompare(b.id));
      const keep = new Set<string>(), hasOut = new Set<string>(), hasIn = new Set<string>();
      for (const edge of ranked) {
        if (!hasOut.has(edge.from)) { hasOut.add(edge.from); keep.add(edge.id); }
        if (!hasIn.has(edge.to)) { hasIn.add(edge.to); keep.add(edge.id); }
      }
      for (const edge of ranked) { if (keep.size >= budget) break; keep.add(edge.id); }
      edges = ranked.filter(edge => keep.has(edge.id));
      connections = ranked.filter(edge => !keep.has(edge.id)).map(({ from, to, count, authored, observed }) => ({ from, to, count, authored, observed }));
    }

    const nodes: ScopeNode[] = shown.map(child => this.node(child));
    for (const item of strongest) nodes.push({ id: `x:${item.scope}`, type: "external", name: item.name, scope: item.scope, x: 0, y: 0, layer: 0,
      ...SIZE.external, inbound: item.inbound, outbound: item.outbound });
    const group = parseScope(resolved.id).area ? this.groups.get(parseScope(resolved.id).area!) : undefined;
    const trail = this.trail(resolved.id);
    return {
      id: resolved.id, type: resolved.type, name: trail[trail.length - 1].name, trail, total: resolved.members.length,
      basis: resolved.type === "project" ? (this.order.length === 1 ? `One area: ${this.order[0].evidence}` : "Areas come from recorded parent concepts first, then from repository paths and routes. Grouping is presentation only.")
        : group?.evidence ?? "", nodes, edges, width: 0, height: 0, shelf: null, engine: "sembrel", page: at, pages, children: visibleChildren.length,
      childType: shown.every(child => child.type === "concept") ? "concept" : shown[0]?.type ?? "concept",
      connections, limits: { externalShown: strongest.length, externalTotal: outside.size, externalRelationships, hiddenByFilter, selfLoops: 0,
        hiddenEdges: connections.length, hiddenRelationships: connections.reduce((sum, edge) => sum + edge.count, 0) },
      layoutMs: 0,
    };
  }

  /** The neighbour an outside concept is counted into: its area, or within the same area its section or block. */
  private outsideScope(current: string, member: string) {
    const area = this.groupOf.get(member)!;
    const group = this.groups.get(area)!;
    const here = parseScope(current);
    if (here.area !== area) return { id: `a:${area}`, name: group.name, scope: `a:${area}` };
    const block = this.blockOf.get(member)!;
    const item = group.subgroups[block];
    if (group.sections.length >= 2 && group.members.length > conceptThreshold) {
      const section = this.sectionIndex.get(area)!.get(item.section)!;
      const currentSection = here.section ?? (here.block !== undefined ? this.sectionIndex.get(area)!.get(group.subgroups[here.block].section) : undefined);
      if (section !== currentSection) return { id: `a:${area}/s:${section}`, name: group.sections[section].name, scope: `a:${area}/s:${section}` };
    }
    return { id: `a:${area}/b:${block}`, name: item.label || item.name || "Other", scope: `a:${area}/b:${block}` };
  }

  private node(child: Child): ScopeNode {
    let inbound = 0, outbound = 0;
    for (const member of child.members) { inbound += this.index.into.get(member)?.length ?? 0; outbound += this.index.out.get(member)?.length ?? 0; }
    if (child.type === "concept") {
      const entity = this.index.byId.get(child.id)!;
      return { id: child.id, type: "concept", name: entity.name, kind: entity.kind, verification: entity.verification, extracted: entity.extracted,
        path: entity.sources[0]?.path, x: 0, y: 0, layer: 0, ...SIZE.concept, inbound, outbound };
    }
    const counts = emptyCounts();
    for (const member of child.members) counts[this.index.byId.get(member)!.kind]++;
    return { id: child.id, type: child.type, name: child.name, scope: child.scope, total: child.members.length, counts, x: 0, y: 0, layer: 0,
      ...SIZE.container, inbound, outbound };
  }

}

/** Lays a built scope out with the architecture engine (ELK, with the built-in engine as fallback). */
export async function placeScope(view: ScopeView): Promise<ScopeView> {
  const started = performance.now();
  const result = await architectureLayout({ nodes: view.nodes, edges: view.edges });
  const placed = finish(view.nodes, view.edges, result);
  return { ...view, ...placed, limits: { ...view.limits, selfLoops: placed.selfLoops }, engine: result.engine, layoutMs: Math.round((performance.now() - started) * 10) / 10 };
}

function finish(nodes: ScopeNode[], edges: ScopeEdge[], result: Layout) {
  for (const node of nodes) {
    const box = result.nodes.get(node.id)!;
    Object.assign(node, { x: box.x, y: box.y, layer: box.layer }, box.shelved ? { shelved: true } : {});
  }
  const cyclicNodes = new Set<string>();
  for (const edge of edges) {
    const route = result.edges.get(edge.id);
    if (!route) continue;
    edge.points = route.points.map(point => ({ x: Math.round(point.x * 10) / 10, y: Math.round(point.y * 10) / 10 }));
    edge.cyclic = route.cyclic;
    edge.reversed = route.reversed;
    if (route.cyclic) { cyclicNodes.add(edge.from); cyclicNodes.add(edge.to); }
  }
  for (const node of nodes) if (cyclicNodes.has(node.id)) node.cyclic = true;
  return { nodes, edges: edges.filter(edge => result.edges.has(edge.id)), width: Math.round(result.width), height: Math.round(result.height), shelf: result.shelf, selfLoops: result.selfLoops.length };
}

/* ---------- Focused views: dependencies, paths ---------- */

export interface FocusView {
  focus: string; nodes: ScopeNode[]; edges: ScopeEdge[]; width: number; height: number; total: number; truncated: boolean;
  cycles: number; hops: number; direction: "in" | "out" | "both"; layoutMs: number;
}

/**
 * What a concept depends on and what depends on it, up to three hops, laid out in columns by signed distance: dependents to
 * the left, dependencies to the right. Edges inside a strongly connected set are marked as cycles.
 */
export function dependencyView(index: GraphIndex, focus: string, hops: 1 | 2 | 3, direction: "in" | "out" | "both", filters: ScopeFilters, limit = 120): FocusView | null {
  const started = performance.now();
  if (!index.byId.has(focus)) return null;
  const distance = new Map<string, number>([[focus, 0]]);
  let total = 0;
  for (const side of ["out", "in"] as const) {
    if (direction !== "both" && direction !== side) continue;
    let frontier = [focus];
    const seen = new Set([focus]);
    for (let hop = 1; hop <= hops && frontier.length; hop++) {
      const next: string[] = [];
      for (const id of frontier) for (const edge of (side === "out" ? index.out.get(id) : index.into.get(id)) ?? []) {
        if (!matches(edge, filters)) continue;
        const other = side === "out" ? edge.to : edge.from;
        if (seen.has(other)) continue;
        seen.add(other);
        if (filters.kind !== "all" && index.byId.get(other)!.kind !== filters.kind) continue;
        next.push(other);
        total++;
        if (!distance.has(other)) distance.set(other, side === "out" ? hop : -hop);
      }
      frontier = next;
    }
  }
  let truncated = false;
  if (distance.size - 1 > limit) {
    truncated = true;
    const keep = [...distance.keys()].filter(id => id !== focus)
      .sort((a, b) => Math.abs(distance.get(a)!) - Math.abs(distance.get(b)!) || degree(index, b) - degree(index, a) || a.localeCompare(b)).slice(0, limit);
    const kept = new Set([focus, ...keep]);
    for (const id of [...distance.keys()]) if (!kept.has(id)) distance.delete(id);
  }
  const edges: ScopeEdge[] = [];
  for (const id of distance.keys()) for (const edge of index.out.get(id) ?? []) {
    if (!distance.has(edge.to) || edge.to === id || !matches(edge, filters)) continue;
    edges.push({ id: JSON.stringify([edge.from, edge.to, edge.label, edge.origin]), from: edge.from, to: edge.to, count: 1, labels: { [edge.label]: 1 },
      authored: edge.origin === "manual" ? 1 : 0, observed: edge.origin === "manual" ? 0 : 1, cyclic: false, reversed: false, points: [], relationship: edge });
  }
  const min = Math.min(...distance.values());
  const nodes = [...distance].sort((a, b) => a[1] - b[1] || degree(index, b[0]) - degree(index, a[0]) || a[0].localeCompare(b[0])).map(([id, value]) => {
    const entity = index.byId.get(id)!;
    return { ...conceptNode(index, entity), distance: value - min, layer: value - min };
  });
  const result = layout(nodes.map(node => ({ id: node.id, width: node.width, height: node.height, layer: node.distance })), edges);
  const placed = finish(nodes, edges, result);
  for (const node of placed.nodes) node.distance = (node.distance ?? 0) + min;
  return { focus, ...placed, total, truncated, cycles: placed.edges.filter(edge => edge.cyclic).length, hops, direction, layoutMs: Math.round((performance.now() - started) * 10) / 10 };
}

/** The shortest directed path from one concept to another (breadth first, at most ten hops), laid out left to right. */
export function pathView(index: GraphIndex, from: string, to: string, filters: ScopeFilters) {
  if (!index.byId.has(from) || !index.byId.has(to)) return null;
  const previous = new Map<string, Relationship>();
  const seen = new Set([from]);
  let frontier = [from];
  for (let depth = 0; depth < 10 && frontier.length && !seen.has(to) && seen.size < 20_000; depth++) {
    const next: string[] = [];
    for (const id of frontier) for (const edge of index.out.get(id) ?? []) {
      if (seen.has(edge.to) || !matches(edge, filters)) continue;
      seen.add(edge.to); previous.set(edge.to, edge); next.push(edge.to);
    }
    frontier = next;
  }
  if (!seen.has(to)) return { found: false, searched: seen.size, nodes: [], edges: [], width: 0, height: 0 };
  const chain: Relationship[] = [];
  for (let id = to; id !== from;) { const edge = previous.get(id)!; chain.unshift(edge); id = edge.from; }
  const ids = [from, ...chain.map(edge => edge.to)];
  const nodes = ids.map((id, i) => ({ ...conceptNode(index, index.byId.get(id)!), distance: i, layer: i }));
  const edges: ScopeEdge[] = chain.map(edge => ({ id: JSON.stringify([edge.from, edge.to, edge.label, edge.origin]), from: edge.from, to: edge.to, count: 1,
    labels: { [edge.label]: 1 }, authored: edge.origin === "manual" ? 1 : 0, observed: edge.origin === "manual" ? 0 : 1, cyclic: false, reversed: false, points: [], relationship: edge }));
  const result = layout(nodes.map(node => ({ id: node.id, width: node.width, height: node.height, layer: node.distance })), edges);
  return { found: true, searched: seen.size, ...finish(nodes, edges, result) };
}

function conceptNode(index: GraphIndex, entity: Entity): ScopeNode {
  return { id: entity.id, type: "concept", name: entity.name, kind: entity.kind, verification: entity.verification, extracted: entity.extracted,
    path: entity.sources[0]?.path, x: 0, y: 0, layer: 0, ...SIZE.concept, inbound: index.into.get(entity.id)?.length ?? 0, outbound: index.out.get(entity.id)?.length ?? 0 };
}

/** The relationships an aggregated edge stands for, a page at a time. Endpoints are scope or concept ids from a view. */
export function relationshipsBetween(index: GraphIndex, members: (id: string) => Set<string> | null, from: string, to: string, filters: ScopeFilters, offset = 0, limit = 50) {
  const sources = members(from), targets = members(to);
  if (!sources || !targets) return null;
  const found: Relationship[] = [];
  for (const id of sources) for (const edge of index.out.get(id) ?? []) if (targets.has(edge.to) && matches(edge, filters)) found.push(edge);
  found.sort((a, b) => index.byId.get(a.from)!.name.localeCompare(index.byId.get(b.from)!.name) || index.byId.get(a.to)!.name.localeCompare(index.byId.get(b.to)!.name) || a.label.localeCompare(b.label));
  const name = (id: string) => { const entity = index.byId.get(id)!; return { id, name: entity.name, kind: entity.kind, path: entity.sources[0]?.path, verification: entity.verification }; };
  return { total: found.length, offset, items: found.slice(offset, offset + limit).map(edge => ({ ...edge, source: name(edge.from), target: name(edge.to) })) };
}

/** The concepts a scope id stands for (a concept id stands for itself). */
export function scopeMembers(index: GraphIndex, groups: Map<string, Group>, id: string): Set<string> | null {
  if (id.startsWith("x:")) id = id.slice(2);
  if (index.byId.has(id)) return new Set([id]);
  const { area, section, block } = parseScope(id);
  const group = area ? groups.get(area) : undefined;
  if (!group) return id === "" ? new Set(index.byId.keys()) : null;
  if (block !== undefined) return group.subgroups[block] ? new Set(group.subgroups[block].members) : null;
  if (section !== undefined) {
    const name = group.sections[section]?.name;
    return name === undefined ? null : new Set(group.subgroups.filter(item => item.section === name).flatMap(item => item.members));
  }
  return new Set(group.members);
}

