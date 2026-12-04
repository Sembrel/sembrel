/**
 * Graph model for large repositories: adjacency indexes, evidence-based grouping, a spatially stable layout and
 * neighbourhood queries. Pure and framework-free, so the browser, a Web Worker and tests share one implementation.
 *
 * Every relationship stays in the index; nothing here drops or rewrites knowledge. Grouping and aggregation only
 * decide how relationships are drawn.
 */
import { kinds } from "./model.ts";
import type { Entity, Kind, Relationship } from "./model.ts";

export interface GraphIndex {
  byId: Map<string, Entity>;
  /** Relationships leaving and entering each entity. Edges to unknown or archived entities are excluded. */
  out: Map<string, Relationship[]>;
  into: Map<string, Relationship[]>;
  edges: Relationship[];
}

export function indexGraph(entities: Entity[], relationships: Relationship[]): GraphIndex {
  const byId = new Map(entities.map(entity => [entity.id, entity]));
  const out = new Map<string, Relationship[]>(), into = new Map<string, Relationship[]>();
  const edges: Relationship[] = [];
  for (const edge of relationships) {
    if (!byId.has(edge.from) || !byId.has(edge.to)) continue;
    edges.push(edge);
    (out.get(edge.from) ?? out.set(edge.from, []).get(edge.from)!).push(edge);
    (into.get(edge.to) ?? into.set(edge.to, []).get(edge.to)!).push(edge);
  }
  return { byId, out, into, edges };
}

export const degree = (index: GraphIndex, id: string) => (index.out.get(id)?.length ?? 0) + (index.into.get(id)?.length ?? 0);

/* ---------- Grouping ---------- */

export interface Group {
  id: string;
  name: string;
  /** "knowledge" when a person-authored parent concept defines the group; "inferred" when paths and routes do. */
  basis: "knowledge" | "inferred";
  /** How the group was derived, in words, for the inspector. */
  evidence: string;
  members: string[];
  counts: Record<Kind, number>;
  /**
   * Leaf blocks: the directories or route segments that hold concepts directly. `name` is the full path label,
   * `label` what remains once the section is removed, and `section` the subsystem it belongs to ("" when the area has none).
   */
  subgroups: Block[];
  /**
   * Intermediate subsystem groups for very large areas: the source directories directly below the area, such as
   * workbench, editor and platform under vs. Only present when blocks alone would overwhelm the card.
   */
  sections: { name: string; members: string[] }[];
}
export interface Block { name: string; label: string; section: string; members: string[] }

// Path segments that organise code by framework convention rather than by product area.
const conventional = new Set(["src", "app", "lib", "libs", "source", "server", "client", "api", "pages", "routes", "route",
  "features", "feature", "modules", "domains", "domain", "tests", "test", "__tests__", "spec", "specs", "e2e", "internal", "pkg", "web",
  "frontend", "backend", "prisma", "db-schema"]);
const workspaceRoots = new Set(["packages", "apps", "services"]);
const routeName = /^(?:(?:GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS)\s+)?(\/\S*)$/;

const clean = (segment: string) => segment.toLowerCase().replace(/\.(?:test|spec)$/, "").replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
const dynamic = (segment: string) => /^\[.*\]$/.test(segment) || /^:/.test(segment) || segment === "*";
const titled = (key: string) => key === "/" ? "Top-level routes" : key.split("-").filter(Boolean).map(word => word[0].toUpperCase() + word.slice(1)).join(" ");

/** Area and subgroup for one entity, from its route or source path. */
export function placement(entity: Entity): { area: string; sub: string; via: "route" | "path" | "file"; trail: string[] } {
  const path = entity.sources[0]?.path ?? "";
  const directories = path.split("/").slice(0, -1);
  // A Next.js route group names an area explicitly: app/(billing)/invoices/page.tsx.
  const group = directories.find(segment => /^\([^.)][^)]*\)$/.test(segment));
  const route = entity.kind === "feature" ? routeName.exec(entity.name)?.[1] : undefined;
  if (route) {
    const parts = route.split("/").filter(part => part && !dynamic(part) && part !== "api").map(clean).filter(Boolean);
    if (group) return { area: clean(group.slice(1, -1)), sub: parts[0] ?? "", via: "route", trail: parts };
    if (parts.length) return { area: parts[0], sub: parts[1] ?? "", via: "route", trail: parts };
    return { area: "/", sub: "", via: "route", trail: [] };
  }
  const root = workspaceRoots.has(directories[0]) && directories[1] ? [clean(directories[1])] : [];
  const meaningful = [...root, ...directories.slice(root.length ? 2 : 0).filter(segment => !conventional.has(segment.toLowerCase()) && !dynamic(segment)
    && !/^\(.*\)$/.test(segment)).map(clean).filter(Boolean)];
  if (meaningful.length) return { area: meaningful[0], sub: meaningful[1] ?? "", via: "path", trail: meaningful };
  // A file directly under a conventional directory: its own name is the best evidence, e.g. tests/billing.test.ts.
  const file = clean(path.split("/").at(-1)?.replace(/\.[^.]+$/, "") ?? "");
  const area = file && file !== "index" && file !== "page" && file !== "route" ? file : clean(directories[0] ?? "") || "repository";
  return { area, sub: "", via: "file", trail: [area] };
}

const emptyCounts = (): Record<Kind, number> => ({ feature: 0, system: 0, requirement: 0, decision: 0 });

/**
 * Groups entities into product areas. Person-authored parent concepts define groups first (approved knowledge);
 * everything else is placed by route and path evidence. Areas too small to be meaningful are absorbed into the
 * area they share the most relationships with, so isolated files never become a row of one-member groups.
 */
export function groupEntities(index: GraphIndex, options: { minimum?: number } = {}): { groups: Group[]; groupOf: Map<string, string> } {
  const entities = [...index.byId.values()];
  // A repository this small reads best as one area: grouping would only fragment it.
  if (entities.length < 60 && options.minimum === undefined && !entities.some(entity => entity.parentId)) {
    const counts = emptyCounts();
    for (const entity of entities) counts[entity.kind]++;
    const members = entities.map(entity => entity.id);
    return { groups: [{ id: "area:all", name: "All concepts", basis: "inferred", evidence: "A small repository is shown as a single area.", members, counts,
      subgroups: [{ name: "", label: "", section: "", members }], sections: [] }], groupOf: new Map(members.map(id => [id, "area:all"])) };
  }
  const minimum = options.minimum ?? Math.max(4, Math.min(16, Math.round(Math.sqrt(entities.length) / 1.8)));
  const raw = new Map<string, { members: string[]; subs: Map<string, string[]>; via: Set<string>; knowledge?: Entity }>();
  const assign = (key: string, id: string, sub: string, via: string, knowledge?: Entity) => {
    const group = raw.get(key) ?? raw.set(key, { members: [], subs: new Map(), via: new Set(), knowledge }).get(key)!;
    group.members.push(id);
    group.via.add(via);
    (group.subs.get(sub) ?? group.subs.set(sub, []).get(sub)!).push(id);
  };
  const roots = new Map<string, Entity>();
  const root = (entity: Entity) => {
    let current = entity;
    const path = new Set<string>();
    while (current.parentId) {
      const cached = roots.get(current.id);
      if (cached) { current = cached; break; }
      if (path.has(current.id)) {
        // Malformed cyclic parentage has no authoritative root.
        return entity;
      }
      path.add(current.id);
      const parent = index.byId.get(current.parentId);
      if (!parent) break;
      current = parent;
    }
    for (const id of path) roots.set(id, current);
    return current;
  };
  const pending: Entity[] = [];
  for (const entity of entities) {
    const top = root(entity);
    // Approved product knowledge: a concept a person wrote (not the extractor) that other concepts belong to.
    if (top.id !== entity.id && !top.extracted) { assign(`knowledge:${top.id}`, entity.id, entity.parentId === top.id ? "" : index.byId.get(entity.parentId!)?.name ?? "", "knowledge", top); continue; }
    if (!entity.extracted && !entity.sources.length) { pending.push(entity); continue; }
    const { area, sub, via } = placement(entity);
    assign(`area:${area}`, entity.id, sub, via);
  }
  // Authored parents join their own group.
  for (const [key, group] of raw) if (group.knowledge && !group.members.includes(group.knowledge.id)) {
    group.members.unshift(group.knowledge.id);
    (group.subs.get("") ?? group.subs.set("", []).get("")!).unshift(group.knowledge.id);
    for (const [otherKey, other] of raw) if (otherKey !== key) {
      const at = other.members.indexOf(group.knowledge.id);
      if (at >= 0) { other.members.splice(at, 1); for (const list of other.subs.values()) { const i = list.indexOf(group.knowledge.id); if (i >= 0) list.splice(i, 1); } }
    }
  }
  // Naming hierarchy: an area called "tank-plants" belongs under "tanks" when that area exists.
  const singular = (word: string) => word.replace(/ies$/, "y").replace(/(?<!s)s$/, "");
  const heads = new Map([...raw.keys()].filter(key => key.startsWith("area:") && !key.slice(5).includes("-")).map(key => [singular(key.slice(5)), key]));
  for (const key of [...raw.keys()]) {
    const name = key.startsWith("area:") ? key.slice(5) : "";
    const dash = name.indexOf("-");
    const head = dash > 0 ? heads.get(singular(name.slice(0, dash))) : undefined;
    if (!head || head === key) continue;
    const group = raw.get(key)!, destination = raw.get(head)!;
    const sub = name.slice(dash + 1);
    destination.members.push(...group.members);
    destination.subs.set(sub, [...(destination.subs.get(sub) ?? []), ...group.members]);
    for (const via of group.via) destination.via.add(via);
    destination.via.add("names");
    raw.delete(key);
  }
  const groupOf = new Map<string, string>();
  for (const [key, group] of raw) for (const id of group.members) groupOf.set(id, key);

  // Absorb small areas, and place written concepts without sources, by their strongest relationships.
  const strongest = (id: string, eligible: (key: string) => boolean) => {
    const weights = new Map<string, number>();
    for (const edge of [...(index.out.get(id) ?? []), ...(index.into.get(id) ?? [])]) {
      const other = groupOf.get(edge.from === id ? edge.to : edge.from);
      if (other && eligible(other)) weights.set(other, (weights.get(other) ?? 0) + 1);
    }
    return [...weights].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))[0]?.[0];
  };
  const small = (key: string) => (raw.get(key)?.members.length ?? 0) < minimum && !key.startsWith("knowledge:");
  for (let pass = 0; pass < 2; pass++) {
    for (const key of [...raw.keys()].filter(small).sort()) {
      const group = raw.get(key)!;
      const moves = group.members.map(id => [id, strongest(id, other => other !== key && !other.startsWith("knowledge:") && !small(other))] as const);
      for (const [id, target] of moves) {
        if (!target) continue;
        const destination = raw.get(target)!;
        destination.members.push(id);
        const sub = key.replace(/^area:/, "");
        (destination.subs.get(sub) ?? destination.subs.set(sub, []).get(sub)!).push(id);
        destination.via.add("relationships");
        groupOf.set(id, target);
      }
      group.members = group.members.filter(id => groupOf.get(id) === key);
      for (const [sub, list] of group.subs) group.subs.set(sub, list.filter(id => groupOf.get(id) === key));
      if (!group.members.length) raw.delete(key);
    }
  }
  for (const entity of pending) {
    if (groupOf.has(entity.id)) continue;
    const target = strongest(entity.id, key => !key.startsWith("knowledge:"));
    const key = target ?? "area:unplaced";
    if (!raw.has(key)) raw.set(key, { members: [], subs: new Map(), via: new Set(["unplaced"]) });
    raw.get(key)!.members.push(entity.id);
    (raw.get(key)!.subs.get("") ?? raw.get(key)!.subs.set("", []).get("")!).push(entity.id);
    if (target) raw.get(key)!.via.add("relationships");
    groupOf.set(entity.id, key);
  }
  // Leftover small areas with no relationships at all share one group instead of each standing alone.
  const leftovers = [...raw.keys()].filter(key => small(key) && raw.size > 1);
  if (leftovers.length > 1) {
    const merged = { members: [] as string[], subs: new Map<string, string[]>(), via: new Set(["unconnected"]) };
    for (const key of leftovers) {
      const group = raw.get(key)!;
      merged.members.push(...group.members);
      merged.subs.set(key.replace(/^area:/, ""), group.members);
      for (const id of group.members) groupOf.set(id, "area:unconnected");
      raw.delete(key);
    }
    raw.set("area:unconnected", merged);
  }

  /* Large directory groups need more structure before individual concepts are useful. A directory with many concepts is split
   * along its next meaningful source or route segments into blocks, and an area with many blocks gathers them into sections
   * named after the directories directly below the area. Names and membership come from paths in the repository; nothing here
   * is an invented boundary, and presentation changes never alter membership, relationships or concept identity. */
  const BLOCK_SPLIT = 720, BLOCK_MAX = 320, SECTIONS_AT = 24, SECTION_LIMIT = 14, SECTION_MINIMUM = 24;
  const split = (members: string[]) => {
    const leaves: { label: string; members: string[] }[] = [];
    const divide = (label: string, ids: string[], depth: number) => {
      if (ids.length <= BLOCK_MAX || depth >= 7) { leaves.push({ label, members: ids }); return; }
      const branches = new Map<string, string[]>();
      for (const id of ids) {
        const segment = placement(index.byId.get(id)!).trail[depth] ?? "other";
        (branches.get(segment) ?? branches.set(segment, []).get(segment)!).push(id);
      }
      if (branches.size <= 1) { leaves.push({ label, members: ids }); return; }
      const little = [...branches].filter(([, list]) => list.length < 16);
      if (little.length > 1 && branches.size > 2) {
        for (const [segment, list] of little) {
          branches.delete(segment);
          branches.set("other", [...(branches.get("other") ?? []), ...list]);
        }
      }
      for (const [segment, list] of branches) divide(label ? `${label} / ${segment === "other" ? "Other" : titled(segment)}` : segment === "other" ? "Other" : titled(segment), list, depth + 1);
    };
    const first = placement(index.byId.get(members[0])!).trail;
    return { first, divide, leaves };
  };
  const blocksOf = (sub: string, members: string[]) => {
    if (members.length <= BLOCK_SPLIT || !sub) return [{ label: "", members }];
    const { first, divide, leaves } = split(members);
    const depth = first.indexOf(sub) + 1;
    if (!depth) return [{ label: "", members }];
    divide("", members, depth);
    return leaves.length ? leaves : [{ label: "", members }];
  };
  const subTitle = (sub: string) => sub ? titled(sub) : "Other";

  const groups: Group[] = [...raw].map(([key, group]) => {
    const counts = emptyCounts();
    for (const id of group.members) counts[index.byId.get(id)!.kind]++;
    const name = group.knowledge ? group.knowledge.name : key === "area:unconnected" ? "Smaller areas" : key === "area:unplaced" ? "Unplaced concepts"
      : titled(key.replace(/^area:/, ""));
    const via = [...group.via];
    const evidence = group.knowledge ? "Grouped by the recorded parent concept. Membership does not imply verification."
      : key === "area:unconnected" ? "Areas too small to stand alone that share no relationships with a larger area; each keeps its name as a subgroup."
      : key === "area:unplaced" ? "Concepts written without source evidence or relationships."
      : `Inferred from ${[via.includes("route") && "route paths", via.includes("path") && "source directories", via.includes("file") && "file names", via.includes("names") && "area names (for example tank-plants under tanks)",
        via.includes("relationships") && "relationships of small neighbouring areas"].filter(Boolean).join(", ") || "source paths"}.`;
    const subs = [...group.subs].filter(([, list]) => list.length).map(([sub, list]) => ({ sub, list, blocks: blocksOf(sub, list) }))
      .sort((a, b) => Number(a.sub === "") - Number(b.sub === "") || b.list.length - a.list.length || a.sub.localeCompare(b.sub));
    const blockCount = subs.reduce((sum, item) => sum + item.blocks.length, 0);
    const named = subs.filter(item => item.sub && item.list.length >= SECTION_MINIMUM).slice(0, SECTION_LIMIT - 1);
    // Sections divide an area only when at least two real subsystems exist; a lone "smaller groups" section would divide nothing.
    const sectioned = blockCount > SECTIONS_AT && subs.filter(item => item.sub).length >= 3 && named.length >= 2;
    const sectionOf = new Map<string, string>();
    if (sectioned) {
      const kept = new Set(named.map(item => item.sub));
      const rest = subs.filter(item => !kept.has(item.sub));
      // A single leftover keeps its own name; several share one section and keep their names as blocks inside it.
      const gather = rest.length > 1;
      for (const item of subs) sectionOf.set(item.sub, kept.has(item.sub) ? subTitle(item.sub) : gather ? "Smaller groups" : subTitle(item.sub));
    }
    const blocks: Block[] = [];
    const sections = new Map<string, string[]>();
    for (const item of subs) {
      const section = sectioned ? sectionOf.get(item.sub)! : "";
      for (const leaf of item.blocks) {
        const head = sectioned && section === "Smaller groups" ? subTitle(item.sub) : "";
        const label = sectioned ? (head && leaf.label ? `${head} / ${leaf.label}` : head || leaf.label)
          : (leaf.label ? `${subTitle(item.sub)} / ${leaf.label}` : item.sub ? subTitle(item.sub) : group.subs.size > 1 || item.blocks.length > 1 ? "Other" : "");
        const full = [sectioned && section !== "Smaller groups" ? section : "", label].filter(Boolean).join(" / ");
        blocks.push({ name: full || label, label, section, members: leaf.members });
        if (sectioned) (sections.get(section) ?? sections.set(section, []).get(section)!).push(...leaf.members);
      }
    }
    const order = [...sections.keys()];
    const sectionList = [...sections].map(([sectionName, members]) => ({ name: sectionName, members }))
      .sort((a, b) => Number(a.name === "Smaller groups") - Number(b.name === "Smaller groups") || b.members.length - a.members.length || order.indexOf(a.name) - order.indexOf(b.name));
    const rank = new Map(sectionList.map((section, i) => [section.name, i]));
    if (sectioned) blocks.sort((a, b) => rank.get(a.section)! - rank.get(b.section)! || b.members.length - a.members.length || a.label.localeCompare(b.label));
    return { id: key, name, basis: group.knowledge ? "knowledge" as const : "inferred" as const, evidence, members: group.members, counts, subgroups: blocks, sections: sectionList };
  }).sort((a, b) => b.members.length - a.members.length || a.name.localeCompare(b.name));
  return { groups, groupOf };
}

/* ---------- Aggregation ---------- */

export interface Bundle { from: string; to: string; count: number; labels: Record<string, number>; authored: number }

/** Relationships between groups, counted. Relationships inside a group are not bundled. */
export function bundle(edges: Relationship[], groupOf: Map<string, string>): Bundle[] {
  const bundles = new Map<string, Bundle>();
  for (const edge of edges) {
    const from = groupOf.get(edge.from), to = groupOf.get(edge.to);
    if (!from || !to || from === to) continue;
    const key = `${from}\u0000${to}`;
    const item = bundles.get(key) ?? bundles.set(key, { from, to, count: 0, labels: {}, authored: 0 }).get(key)!;
    item.count++;
    item.labels[edge.label] = (item.labels[edge.label] ?? 0) + 1;
    if (edge.origin === "manual") item.authored++;
  }
  return [...bundles.values()].sort((a, b) => b.count - a.count);
}

/* ---------- Layout ---------- */

export interface Point { x: number; y: number }
export interface Box { x: number; y: number; width: number; height: number }
/**
 * One area's card. Its structure lives inside it: concepts sit at `scale` times their natural size, and `sections` and
 * `subgroups` (blocks) are frames in the same coordinates, so an area of any size is a bounded container and nothing
 * can overlap a neighbour. A concept's footprint in the map is NODE scaled by `scale`.
 */
export interface GroupBox extends Box {
  id: string;
  scale: number;
  sections: (Box & { name: string; head: number; total: number; counts: Record<Kind, number>; examples: string[] })[];
  /**
   * Blocks retain their count and dominant kind so the structure is useful before tiles arrive.
   */
  subgroups: (Box & { name: string; head: number; total: number; section: string; kind: Kind; counts: Record<Kind, number>; examples: string[] })[];
}
export interface MapLayout { positions: Map<string, Point>; groups: GroupBox[]; bounds: Box }

export const NODE = { width: 204, height: 34, column: 252, row: 48 };
const GROUP_GAP = 100;
/** Frame metrics in map units. They do not scale with concepts, so headings keep a readable size at every zoom. */
export const CARD = { pad: 10, head: 32, gap: 3, blockHead: 12, sectionHead: 22, sectionPad: 4, minScale: 0.012 };

/**
 * Columns in dependency order (importers before what they import), at most `perColumn` tall, with barycentre
 * sweeps to reduce crossings. Members with no relationship inside the block are shelved below. Returns positions
 * relative to the block and its size.
 */
export function layered(members: Entity[], edges: Relationship[], perColumn: number) {
  const ids = new Set(members.map(member => member.id));
  const into = new Map<string, string[]>(), out = new Map<string, string[]>();
  for (const edge of edges) {
    if (!ids.has(edge.from) || !ids.has(edge.to) || edge.from === edge.to) continue;
    (out.get(edge.from) ?? out.set(edge.from, []).get(edge.from)!).push(edge.to);
    (into.get(edge.to) ?? into.set(edge.to, []).get(edge.to)!).push(edge.from);
  }
  const order = (a: Entity, b: Entity) => kindRank(a.kind) - kindRank(b.kind) || a.name.localeCompare(b.name) || a.id.localeCompare(b.id);
  const connected = members.filter(member => into.has(member.id) || out.has(member.id));
  const loose = members.filter(member => !into.has(member.id) && !out.has(member.id)).sort(order);
  // Longest-path depth, iteratively (no recursion, so deep import chains cannot overflow the stack); cycles are cut.
  const depth = new Map<string, number>();
  const state = new Map<string, 1 | 2>();
  for (const start of connected) {
    if (state.has(start.id)) continue;
    const stack: [string, number][] = [[start.id, 0]];
    while (stack.length) {
      const top = stack[stack.length - 1];
      const [id] = top;
      if (!state.has(id)) state.set(id, 1);
      const parents = into.get(id) ?? [];
      if (top[1] < parents.length) {
        const parent = parents[top[1]++];
        if (!state.has(parent)) stack.push([parent, 0]);
        continue;
      }
      let value = 0;
      for (const parent of parents) if (state.get(parent) === 2) value = Math.max(value, depth.get(parent)! + 1);
      depth.set(id, value);
      state.set(id, 2);
      stack.pop();
    }
  }
  const ranked = connected.toSorted((a, b) => depth.get(a.id)! - depth.get(b.id)! || order(a, b));
  const columnsWanted = Math.max(1, Math.ceil(connected.length / perColumn));
  let depthCount = 1;
  for (const value of depth.values()) depthCount = Math.max(depthCount, value + 1);
  const layers: Entity[][] = [];
  const perLayer = Math.ceil(connected.length / columnsWanted) || 1;
  ranked.forEach((member, rank) => (layers[depthCount <= columnsWanted ? depth.get(member.id)! : Math.floor(rank / perLayer)] ??= []).push(member));
  const dense = layers.filter(Boolean);
  const position = new Map<string, number>();
  const reindex = (layer: Entity[]) => layer.forEach((member, i) => position.set(member.id, i));
  dense.forEach(reindex);
  const centre = (id: string, neighbours: Map<string, string[]>) => {
    const list = neighbours.get(id);
    if (!list?.length) return position.get(id) ?? 0;
    let sum = 0, count = 0;
    for (const other of list) { const value = position.get(other); if (value !== undefined) { sum += value; count++; } }
    return count ? sum / count : position.get(id) ?? 0;
  };
  for (let sweep = 0; sweep < 4; sweep++) {
    const forward = sweep % 2 === 0;
    for (let step = 0; step < dense.length; step++) {
      const i = forward ? step : dense.length - 1 - step;
      const keys = new Map(dense[i].map(member => [member.id, centre(member.id, forward ? into : out)]));
      dense[i].sort((a, b) => keys.get(a.id)! - keys.get(b.id)!);
      reindex(dense[i]);
    }
  }
  const positions = new Map<string, Point>();
  let x = 0, height = 0;
  for (const layer of dense) {
    for (let start = 0; start < layer.length; start += perColumn) {
      const slice = layer.slice(start, start + perColumn);
      slice.forEach((member, i) => positions.set(member.id, { x, y: i * NODE.row }));
      height = Math.max(height, (slice.length - 1) * NODE.row + NODE.height);
      x += NODE.column;
    }
  }
  const shelfColumns = Math.max(1, Math.round(x / NODE.column), Math.ceil(loose.length / perColumn));
  const shelfTop = height ? height + NODE.row - NODE.height : 0;
  loose.forEach((member, i) => positions.set(member.id, { x: (i % shelfColumns) * NODE.column, y: shelfTop + Math.floor(i / shelfColumns) * NODE.row }));
  const width = Math.max(x, Math.min(loose.length, shelfColumns) * NODE.column) - (NODE.column - NODE.width);
  const totalHeight = loose.length ? shelfTop + (Math.ceil(loose.length / shelfColumns) - 1) * NODE.row + NODE.height : height;
  return { positions, width: Math.max(NODE.width, width), height: Math.max(NODE.height, totalHeight) };
}

const kindRank = (kind: Kind) => ["feature", "system", "requirement", "decision"].indexOf(kind);

/** Rows of boxes, left to right, wrapping at `width`. Returns each box's offset and the total size. */
function shelve(sizes: { width: number; height: number }[], width: number, gap: number) {
  const offsets: Point[] = [];
  let x = 0, y = 0, row = 0, widest = 0;
  for (const size of sizes) {
    if (x > 0 && x + size.width > width) { y += row + gap; x = 0; row = 0; }
    offsets.push({ x, y });
    x += size.width + gap;
    row = Math.max(row, size.height);
    widest = Math.max(widest, x - gap);
  }
  return { offsets, width: widest, height: y + row };
}

/** The card for an area: bounded by the square root of its size, never in proportion to it. */
function cardSize(group: Group) {
  if (group.members.length <= 3) return { width: 252, height: 240 };
  const magnitude = Math.sqrt(group.members.length);
  const width = Math.round(Math.min(1440, Math.max(480, magnitude * 11)) / 20) * 20;
  const height = Math.round(Math.min(920, Math.max(320, width * 0.66 + Math.min(100, group.subgroups.length * 4))) / 20) * 20;
  return { width, height };
}

interface LaidBlock { index: number; label: string; members: string[]; width: number; height: number; local: Map<string, Point> }
interface PackedBlock extends Box { block: LaidBlock; head: number; pad: number }
interface PackedSection extends Box { name: string; members: number; head: number; blocks: PackedBlock[] }

/** Pack the content and its insets. A singleton's concept card supplies its own frame. */
function packCard(sections: { name: string; members: number; blocks: LaidBlock[] }[], scale: number, limit: number) {
  const gap = Math.min(CARD.gap, 14 * scale);
  const packed: PackedSection[] = sections.map(section => {
    const framed = section.name !== "" && section.members > 1;
    const pad = framed ? Math.min(CARD.sectionPad, 12 * scale) : 0;
    const head = framed ? Math.min(CARD.sectionHead, 80 * scale) : 0;
    const sizes = section.blocks.map(block => {
      const inset = block.members.length === 1 ? 0 : Math.min(3, 8 * scale);
      const title = block.label && block.members.length > 1 ? Math.min(CARD.blockHead, 30 * scale) : 0;
      return { width: block.width * scale + 2 * inset, height: block.height * scale + title + 2 * inset, pad: inset, head: title };
    });
    const widest = sizes.reduce((width, size) => Math.max(width, size.width), 0);
    const area = sizes.reduce((sum, size) => sum + (size.width + gap) * (size.height + gap), 0);
    const room = Math.max(widest, limit - pad * 2);
    const inner = shelve(sizes, Math.min(room, Math.max(widest, Math.sqrt(area * 1.35))), gap);
    return { name: section.name, members: section.members, x: 0, y: 0, width: inner.width + pad * 2, height: inner.height + pad + head,
      head, blocks: section.blocks.map((block, i) => ({ block, ...sizes[i], x: pad + inner.offsets[i].x, y: head + inner.offsets[i].y })) };
  });
  const rows = shelve(packed, limit, gap);
  packed.forEach((section, i) => { section.x = rows.offsets[i].x; section.y = rows.offsets[i].y; });
  return { sections: packed, width: rows.width, height: rows.height };
}

const round = (value: number) => Math.round(value * 100) / 100;

/**
 * The whole-repository map: a bounded card per area, packed into a screen-shaped overview. Each card holds its own
 * structure. Concepts are laid out at their natural size and then scaled by the largest factor at which the sections, blocks
 * and readable minimum frames still fit the card, so 11,000 concepts and 11 concepts occupy cards of the same order of
 * size. The client chooses what to draw per area from how large the card is on screen. Concept coordinates do not depend on
 * zoom, and areas never overlap.
 */
export function mapLayout(index: GraphIndex, groups: Group[], groupOf: Map<string, string>): MapLayout {
  const positions = new Map<string, Point>();
  const internal = new Map<string, Relationship[]>();
  for (const edge of index.edges) {
    const group = groupOf.get(edge.from);
    if (group && group === groupOf.get(edge.to)) (internal.get(group) ?? internal.set(group, []).get(group)!).push(edge);
  }
  const cards = groups.map(group => {
    const edges = internal.get(group.id) ?? [];
    const blockOf = new Map(group.subgroups.flatMap((block, i) => block.members.map(id => [id, i] as const)));
    const within = new Map<number, Relationship[]>();
    for (const edge of edges) {
      const block = blockOf.get(edge.from);
      if (block !== undefined && block === blockOf.get(edge.to)) (within.get(block) ?? within.set(block, []).get(block)!).push(edge);
    }
    const laid: LaidBlock[] = group.subgroups.map((block, i) => {
      const members = block.members.map(id => index.byId.get(id)!);
      const perColumn = Math.max(4, Math.min(64, Math.ceil(Math.sqrt(members.length * NODE.column / NODE.row) / 1.5)));
      const result = layered(members, within.get(i) ?? [], perColumn);
      if (members.length <= 3) {
        const ordered = [...result.positions].sort(([, a], [, b]) => a.x - b.x || a.y - b.y);
        return { index: i, label: block.label || block.name, members: block.members, width: NODE.width,
          height: NODE.height + (members.length - 1) * NODE.row,
          local: new Map(ordered.map(([id], row) => [id, { x: 0, y: row * NODE.row }])) };
      }
      return { index: i, label: group.subgroups.length > 1 ? block.label || (block.section ? "" : block.name) : "", members: block.members,
        width: result.width, height: result.height, local: result.positions };
    });
    const names = group.sections.length ? group.sections.map(section => section.name) : [""];
    const sections = names.map(name => ({ name, members: group.sections.find(section => section.name === name)?.members.length ?? group.members.length,
      blocks: laid.filter(block => group.sections.length ? group.subgroups[block.index].section === name : true) }));
    let { width, height } = cardSize(group);
    const aspect = width / height;
    const fit = (scale: number, innerWidth: number, innerHeight: number) => {
      const result = packCard(sections, scale, innerWidth);
      return result.width <= innerWidth + 0.5 && result.height <= innerHeight + 0.5 ? result : null;
    };
    let scale = 1, chosen: ReturnType<typeof packCard> | null = null;
    for (let attempt = 0; attempt < 60 && !chosen; attempt++) {
      const innerWidth = width - CARD.pad * 2, innerHeight = height - CARD.head - CARD.pad;
      if ((chosen = fit(1, innerWidth, innerHeight))) { scale = 1; break; }
      let low = CARD.minScale, high = 1;
      // Even the smallest scale needs the frames' readable minimum sizes: grow the card, keeping its proportions.
      if (!fit(low, innerWidth, innerHeight)) { height += 80; width = Math.round(height * aspect / 20) * 20; continue; }
      for (let step = 0; step < 14; step++) {
        const mid = (low + high) / 2;
        if (fit(mid, innerWidth, innerHeight)) low = mid; else high = mid;
      }
      scale = Math.floor(low * 10_000) / 10_000;
      chosen = fit(scale, innerWidth, innerHeight);
    }
    // Unreachable in practice: every attempt grows the card until the smallest scale fits.
    if (!chosen) {
      scale = CARD.minScale;
      chosen = packCard(sections, scale, width - CARD.pad * 2);
    }
    // Keep only the space the packed content needs, with a modest overview title allowance.
    width = Math.ceil(Math.max(220, chosen.width + CARD.pad * 2));
    height = Math.ceil(Math.max(76, chosen.height + CARD.head + CARD.pad));
    return { group, width, height, scale, packed: chosen };
  });
  // Much larger cards lead, so rows are not stretched by them; the rest follow in dependency order (groups that depend on
  // others first). The result is packed into a screen-shaped map, wider than tall.
  const rank = groupRanks(groups, bundle(index.edges, groupOf));
  const areas = cards.map(card => card.width * card.height).sort((a, b) => a - b);
  const typical = areas[Math.floor(areas.length / 2)] ?? 0;
  const large = (card: { width: number; height: number }) => card.width * card.height > typical * 1.8;
  const order = cards.map((card, i) => ({ card, i })).sort((a, b) => Number(large(b.card)) - Number(large(a.card)) ||
    (large(a.card) ? b.card.width * b.card.height - a.card.width * a.card.height : 0) || rank.get(a.card.group.id)! - rank.get(b.card.group.id)! || a.i - b.i).map(item => item.card);
  const total = order.reduce((sum, card) => sum + (card.width + GROUP_GAP) * (card.height + GROUP_GAP), 0);
  const packed = shelve(order.map(card => ({ width: card.width, height: card.height })), Math.sqrt(total * 2.1), GROUP_GAP);
  const boxes: GroupBox[] = order.map((card, i) => {
    const origin = packed.offsets[i];
    const at = { x: origin.x + CARD.pad, y: origin.y + CARD.head };
    const sections: GroupBox["sections"] = [], subgroups: GroupBox["subgroups"] = [];
    const blocks = new Map<number, GroupBox["subgroups"][number]>();
    for (const section of card.packed.sections) {
      const sectionBox = { x: round(at.x + section.x), y: round(at.y + section.y), width: round(section.width), height: round(section.height) };
      const counts = emptyCounts(), examples: string[] = [];
      for (const placed of section.blocks) {
        const x = sectionBox.x + placed.x, y = sectionBox.y + placed.y;
        for (const [id, point] of placed.block.local) positions.set(id, {
          x: round(x + placed.pad + point.x * card.scale), y: round(y + placed.head + placed.pad + point.y * card.scale),
        });
        const source = card.group.subgroups[placed.block.index];
        const tally = emptyCounts(), sample: string[] = [];
        for (const id of source.members) {
          const entity = index.byId.get(id)!;
          tally[entity.kind]++;
          counts[entity.kind]++;
          if (examples.length < 2 && !examples.includes(entity.name)) examples.push(entity.name);
          if (sample.length < 3 && !sample.includes(entity.name)) sample.push(entity.name);
        }
        const kind = kinds.reduce((best, item) => tally[item] > tally[best] ? item : best, "system" as Kind);
        blocks.set(placed.block.index, { name: placed.block.label, section: source.section, x: round(x), y: round(y), width: round(placed.width),
          height: round(placed.height), head: placed.head, total: source.members.length, kind, counts: tally, examples: sample });
      }
      if (section.name && section.members > 1) sections.push({ name: section.name, ...sectionBox, head: section.head, total: section.members, counts, examples });
    }
    for (let i = 0; i < card.group.subgroups.length; i++) if (blocks.has(i)) subgroups.push(blocks.get(i)!);
    return { id: card.group.id, x: origin.x, y: origin.y, width: card.width, height: card.height, scale: card.scale, sections, subgroups };
  });
  const left = Math.min(0, ...boxes.map(box => box.x)), top = Math.min(0, ...boxes.map(box => box.y));
  const right = Math.max(packed.width, ...boxes.map(box => box.x + box.width)), bottom = Math.max(packed.height, ...boxes.map(box => box.y + box.height));
  return { positions, groups: boxes, bounds: { x: left, y: top, width: right - left, height: bottom - top } };
}

/** Rank of each group in the group-dependency order (sources first), with cycles cut deterministically. */
function groupRanks(groups: Group[], bundles: Bundle[]) {
  const outgoing = new Map<string, string[]>();
  const incoming = new Map<string, number>(groups.map(group => [group.id, 0]));
  for (const item of bundles) {
    (outgoing.get(item.from) ?? outgoing.set(item.from, []).get(item.from)!).push(item.to);
    incoming.set(item.to, (incoming.get(item.to) ?? 0) + 1);
  }
  const rank = new Map<string, number>();
  const remaining = new Set(groups.map(group => group.id));
  let ready = [...remaining].filter(id => incoming.get(id) === 0);
  let level = 0;
  while (remaining.size) {
    if (!ready.length) {
      // Break a cycle at the member with the fewest incoming bundles, with ID as a deterministic tie-break.
      let first: string | undefined;
      for (const id of remaining) if (first === undefined || incoming.get(id)! < incoming.get(first)! ||
        (incoming.get(id) === incoming.get(first) && id.localeCompare(first) < 0)) first = id;
      ready = [first!];
    }
    const nextLevel: string[] = [];
    for (const id of ready) {
      rank.set(id, level);
      remaining.delete(id);
      for (const next of outgoing.get(id) ?? []) if (remaining.has(next)) {
        const pending = incoming.get(next)! - 1;
        incoming.set(next, pending);
        if (pending === 0) nextLevel.push(next);
      }
    }
    ready = nextLevel;
    level++;
  }
  return rank;
}

/* ---------- Spatial index ---------- */

export function summarizeGroup(group: Group) {
  const { members, subgroups, sections, ...summary } = group;
  return { ...summary, total: members.length, subgroups: subgroups.map(sub => ({ name: sub.name, total: sub.members.length })),
    sections: sections.map(section => ({ name: section.name, total: section.members.length })) };
}

export type GroupSummary = ReturnType<typeof summarizeGroup>;
export interface GraphOverview {
  groups: GroupSummary[]; boxes: GroupBox[]; bounds: Box; bundles: Bundle[]; labels: string[];
  concepts: number; relationships: number;
}

export function graphOverview(entities: Entity[], relationships: Relationship[]): GraphOverview {
  const index = indexGraph(entities, relationships);
  const { groups, groupOf } = groupEntities(index);
  const layout = mapLayout(index, groups, groupOf);
  return summarizeMap(index, groups, groupOf, layout);
}

export function summarizeMap(index: GraphIndex, groups: Group[], groupOf: Map<string, string>, layout: MapLayout): GraphOverview {
  return { groups: groups.map(summarizeGroup), boxes: layout.groups, bounds: layout.bounds,
    bundles: bundle(index.edges, groupOf), labels: [...new Set(index.edges.map(edge => edge.label))].sort(),
    concepts: index.byId.size, relationships: index.edges.length };
}

/** A uniform grid over the layout, so the entities inside a viewport are found without scanning them all. */
export function spatialGrid(positions: Map<string, Point>, cell = 600) {
  const cells = new Map<string, string[]>();
  for (const [id, point] of positions) {
    const key = `${Math.floor(point.x / cell)}:${Math.floor(point.y / cell)}`;
    (cells.get(key) ?? cells.set(key, []).get(key)!).push(id);
  }
  return (box: Box) => {
    const found: string[] = [];
    for (let cx = Math.floor((box.x - NODE.width) / cell); cx <= Math.floor((box.x + box.width) / cell); cx++) {
      for (let cy = Math.floor((box.y - NODE.height) / cell); cy <= Math.floor((box.y + box.height) / cell); cy++) {
        for (const id of cells.get(`${cx}:${cy}`) ?? []) {
          const point = positions.get(id)!;
          if (point.x + NODE.width >= box.x && point.x <= box.x + box.width && point.y + NODE.height >= box.y && point.y <= box.y + box.height) found.push(id);
        }
      }
    }
    return found;
  };
}

/* ---------- Neighbourhoods ---------- */

export interface NeighbourhoodOptions { hops: 1 | 2; direction: "both" | "in" | "out"; labels?: Set<string>; origin?: Relationship["origin"]; limit?: number }
export interface Neighbourhood { distance: Map<string, number>; side: Map<string, "in" | "out">; edges: Relationship[]; total: number; truncated: boolean }

/**
 * What a concept points to and what points at it, one or two hops out. Two hops follow the same direction
 * (dependencies of dependencies, dependents of dependents). Past `limit` the nearest, best-connected concepts
 * are kept and `truncated` says so; the full count is in `total`.
 */
export function neighbourhood(index: GraphIndex, focus: string, options: NeighbourhoodOptions): Neighbourhood {
  const allowed = (edge: Relationship) => (!options.labels || options.labels.has(edge.label)) && (!options.origin || edge.origin === options.origin);
  const distance = new Map<string, number>([[focus, 0]]);
  const side = new Map<string, "in" | "out">();
  for (const direction of ["out", "in"] as const) {
    if (options.direction !== "both" && options.direction !== direction) continue;
    const visited = new Set([focus]);
    let frontier = [focus];
    for (let hop = 1; hop <= options.hops; hop++) {
      const next: string[] = [];
      for (const id of frontier) {
        for (const edge of (direction === "out" ? index.out.get(id) : index.into.get(id)) ?? []) {
          if (!allowed(edge)) continue;
          const other = direction === "out" ? edge.to : edge.from;
          if (visited.has(other)) continue;
          visited.add(other);
          next.push(other);
          const known = distance.get(other);
          if (known !== undefined && known <= hop) continue;
          distance.set(other, hop);
          side.set(other, direction);
        }
      }
      frontier = next;
    }
  }
  const total = distance.size - 1;
  const limit = options.limit ?? 400;
  let truncated = false;
  if (total > limit) {
    truncated = true;
    const keep = [...distance.keys()].filter(id => id !== focus)
      .sort((a, b) => distance.get(a)! - distance.get(b)! || degree(index, b) - degree(index, a) || a.localeCompare(b)).slice(0, limit);
    const kept = new Set([focus, ...keep]);
    for (const id of [...distance.keys()]) if (!kept.has(id)) { distance.delete(id); side.delete(id); }
  }
  const edges: Relationship[] = [];
  for (const id of distance.keys()) {
    for (const edge of index.out.get(id) ?? []) if (distance.has(edge.to) && allowed(edge)) edges.push(edge);
  }
  return { distance, side, edges, total, truncated };
}

/** Neighbourhood layout: two-hop dependents, dependents, the focus, dependencies, two-hop dependencies, left to right. */
export function neighbourhoodLayout(index: GraphIndex, hood: Neighbourhood, focus: string) {
  const positions = new Map<string, Point>();
  const perColumn = 16;
  const columns: Record<string, Entity[]> = { "in:2": [], "in:1": [], "out:1": [], "out:2": [] };
  for (const [id, hops] of hood.distance) if (id !== focus) columns[`${hood.side.get(id)}:${hops}`].push(index.byId.get(id)!);
  const order = (a: Entity, b: Entity) => kindRank(a.kind) - kindRank(b.kind) || a.name.localeCompare(b.name);
  let x = 0;
  const place = (list: Entity[]) => {
    const count = Math.max(1, Math.ceil(list.length / perColumn));
    list.sort(order).forEach((entity, i) => {
      const column = Math.floor(i / perColumn), inColumn = Math.min(perColumn, list.length - column * perColumn);
      positions.set(entity.id, { x: x + column * NODE.column, y: (i % perColumn - (inColumn - 1) / 2) * NODE.row });
    });
    if (list.length) x += count * NODE.column + 80;
  };
  place(columns["in:2"]); place(columns["in:1"]);
  positions.set(focus, { x, y: 0 }); x += NODE.column + 80;
  place(columns["out:1"]); place(columns["out:2"]);
  return positions;
}
