/**
 * Graph model for large repositories: adjacency indexes and evidence-based grouping. Pure and framework-free. Scoped
 * views, layout and routing live in graph-scope.ts, graph-layout.ts and graph-elk.ts.
 *
 * Every relationship stays in the index; nothing here drops or rewrites knowledge. Grouping and aggregation only
 * decide how relationships are drawn.
 */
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
      // A directory literally named "other" receives the little branches; it is never itself folded away, or the branches
      // already folded into it would be lost.
      const little = [...branches].filter(([segment, list]) => segment !== "other" && list.length < 16);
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
