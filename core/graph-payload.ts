import { kinds } from "./model.ts";
import type { Entity, Relationship, WorkspaceData } from "./model.ts";

/**
 * A columnar encoding of what the graph needs, for large repositories. Kinds, statuses and labels become indices,
 * cited paths share a directory table, and relationships are pairs of entity positions. The client rebuilds the same
 * `Entity` and `Relationship` shapes, so every graph feature works unchanged; only the bytes on the wire shrink.
 */
export interface PackedGraph {
  ids: string[]; names: string[]; kinds: number[]; parents: number[]; flags: number[]; summaries: string[];
  /** Per entity, up to three cited locations as [directory index, file name, line]. */
  sources: [number, string, number][][]; directories: string[];
  /** Flattened [from, to, label index, manual ? 1 : 0] per relationship. */
  edges: number[]; labels: string[];
}
const statuses: Entity["verification"][] = ["inferred", "unverified", "verified"];

export function packGraph(entities: Entity[], relationships: Relationship[]): PackedGraph {
  const position = new Map(entities.map((entity, index) => [entity.id, index]));
  const directories = new Map<string, number>(), labels = new Map<string, number>();
  const intern = (table: Map<string, number>, value: string) => {
    let index = table.get(value);
    if (index === undefined) table.set(value, index = table.size);
    return index;
  };
  const summary = (text: string) => text.length > 160 ? `${text.slice(0, 159).trimEnd()}…` : text;
  const edges: number[] = [];
  for (const edge of relationships) {
    const from = position.get(edge.from), to = position.get(edge.to);
    if (from !== undefined && to !== undefined) edges.push(from, to, intern(labels, edge.label), edge.origin === "manual" ? 1 : 0);
  }
  return {
    ids: entities.map(entity => entity.id), names: entities.map(entity => entity.name),
    kinds: entities.map(entity => Math.max(0, kinds.indexOf(entity.kind))),
    parents: entities.map(entity => entity.parentId ? position.get(entity.parentId) ?? -1 : -1),
    flags: entities.map(entity => (entity.extracted ? 1 : 0) | (Math.max(0, statuses.indexOf(entity.verification)) << 1)),
    summaries: entities.map(entity => summary(entity.description || entity.observed)),
    sources: entities.map(entity => entity.sources.slice(0, 3).map(source => {
      const cut = source.path.lastIndexOf("/");
      return [intern(directories, source.path.slice(0, cut + 1)), source.path.slice(cut + 1), source.line];
    })),
    directories: [...directories.keys()], edges, labels: [...labels.keys()],
  };
}

export function unpackGraph(packed: PackedGraph): Pick<WorkspaceData, "entities" | "relationships"> {
  const entities = packed.ids.map((id, index): Entity => ({
    id, name: packed.names[index], kind: kinds[packed.kinds[index]], parentId: packed.parents[index] >= 0 ? packed.ids[packed.parents[index]] : null,
    extracted: (packed.flags[index] & 1) === 1, verification: statuses[packed.flags[index] >> 1],
    description: "", observed: packed.summaries[index], expected: "", updatedAt: "", version: 0,
    sources: packed.sources[index].map(([directory, file, line]) => ({ path: packed.directories[directory] + file, line, blob: "", commit: null })),
  }));
  const relationships: Relationship[] = [];
  for (let index = 0; index < packed.edges.length; index += 4) {
    relationships.push({ from: packed.ids[packed.edges[index]], to: packed.ids[packed.edges[index + 1]],
      label: packed.labels[packed.edges[index + 2]], origin: packed.edges[index + 3] ? "manual" : "observed" });
  }
  return { entities, relationships };
}
