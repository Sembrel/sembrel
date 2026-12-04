import assert from "node:assert/strict";
import test from "node:test";
import { connect, extract } from "../core/analyze.ts";
import { validateFileBudget } from "../core/git.ts";
import { graphOverview, groupEntities, indexGraph, mapLayout, neighbourhood, NODE, spatialGrid } from "../core/graph.ts";
import { graphLevel, graphRoutes } from "../core/graph-geometry.ts";
import { packGraph, unpackGraph } from "../core/graph-payload.ts";
import { GraphMap, graphAreaPageSize, graphCells, graphDefaults, graphTileLimit } from "../core/graph-delivery.ts";
import type { Entity, Relationship } from "../core/model.ts";
import { geometryGraph, syntheticGraph } from "../eval/graph-fixture.ts";

test("configured file budgets reject the complete selection instead of slicing it", () => {
  const previous = process.env.SEMA_INDEX_MAX_FILES;
  try {
    process.env.SEMA_INDEX_MAX_FILES = "1";
    const file = { path: "example.ts", blob: "a".repeat(40), size: 100 };
    validateFileBudget([file]);
    assert.throws(() => validateFileBudget([file, file]), /2 eligible files/);
    process.env.SEMA_INDEX_MAX_FILES = "0";
    assert.throws(() => validateFileBudget([]), /must be an integer/);
  } finally {
    if (previous === undefined) delete process.env.SEMA_INDEX_MAX_FILES;
    else process.env.SEMA_INDEX_MAX_FILES = previous;
  }
});

test("10,000 concepts each occupy one discoverable location, including isolated concepts", () => {
  const { entities, relationships } = syntheticGraph(10000);
  const index = indexGraph(entities, relationships);
  const { groups, groupOf } = groupEntities(index);
  const { positions, bounds } = mapLayout(index, groups, groupOf);
  assert.equal(positions.size, 10000);
  assert.equal(groups.reduce((n, group) => n + group.members.length, 0), 10000);
  assert.deepEqual(new Set(spatialGrid(positions)(bounds)), new Set(entities.map(e => e.id)));
});

test("reciprocal edges preserve both two-hop frontiers even in a large relationship index", () => {
  const { entities } = syntheticGraph(50);
  const [a, b, c, d] = entities.map(e => e.id);
  const edge = (from: string, to: string): Relationship => ({ from, to, label: "imports", origin: "observed" });
  const edges = [edge(a, b), edge(b, a), edge(c, b), edge(b, d)];
  const index = indexGraph(entities, [...edges, ...Array<Relationship>(50000).fill(edge(entities[4].id, entities[5].id))]);
  const hood = neighbourhood(index, a, { direction: "both", hops: 2 });
  assert.equal(hood.distance.get(c), 2);
  assert.equal(hood.side.get(c), "in");
  assert.equal(hood.side.get(d), "out");
  assert.equal(hood.edges.length, edges.length);
  assert.equal(neighbourhood(index, a, { direction: "out", hops: 2, limit: 1 }).total, 2);
});

test("authored parents appear once and unrelated imports do not imply membership", () => {
  const { entities } = syntheticGraph(50);
  const [parent, child] = entities;
  parent.extracted = false;
  parent.sources = [];
  child.parentId = parent.id;
  const { groups } = groupEntities(indexGraph(entities, []));
  assert.deepEqual(new Set(groups.find(g => g.basis === "knowledge")!.members), new Set([parent.id, child.id]));
  assert.equal(groups.flatMap(g => g.members).length, entities.length);
});

test("repository aliases resolve exact overrides and ignore external packages", () => {
  const file = (path: string, text: string) => extract({ path, size: text.length, blob: "a".repeat(40) }, text, null);
  const files = [file("tsconfig.json", '{"compilerOptions":{"paths":{"@/*":["./*"],"@/db":["./special"]}}}'),
    file("db.ts", "export const db = 0;"), file("special.ts", "export const db = 1;"),
    file("lib/cache.ts", "export const cache = 1;"),
    file("src/read.ts", 'import {db} from "@/db"; import {cache} from "@/lib/cache"; import "external"; export const read = db + cache;')];
  assert.deepEqual(connect(files).map(link => link.to).sort(), ["module:lib/cache.ts", "module:special.ts"]);
});

test("the packed graph payload round-trips everything the graph reads", () => {
  const entities = [
    { id: "a", kind: "system", name: "billing", parentId: null, extracted: true, verification: "inferred", description: "", observed: "Charges cards.",
      expected: "", updatedAt: "", version: 1, sources: [{ path: "src/billing/charge.ts", line: 4, blob: "x", commit: null }] },
    { id: "b", kind: "requirement", name: "Refunds need approval", parentId: "a", extracted: false, verification: "verified", description: "Two people approve.",
      observed: "", expected: "", updatedAt: "", version: 3, sources: [] },
  ] as Entity[];
  const relationships = [{ from: "b", to: "a", label: "implemented by", origin: "manual" }, { from: "a", to: "b", label: "imports", origin: "observed" }] as Relationship[];
  const packed = packGraph(entities, relationships);
  const { entities: back, relationships: edges } = unpackGraph(JSON.parse(JSON.stringify(packed)));
  assert.deepEqual(back.map(({ id, kind, name, parentId, extracted, verification, observed }) => ({ id, kind, name, parentId, extracted, verification, observed })), [
    { id: "a", kind: "system", name: "billing", parentId: null, extracted: true, verification: "inferred", observed: "Charges cards." },
    { id: "b", kind: "requirement", name: "Refunds need approval", parentId: "a", extracted: false, verification: "verified", observed: "Two people approve." },
  ]);
  assert.deepEqual(back[0].sources.map(source => `${source.path}:${source.line}`), ["src/billing/charge.ts:4"]);
  assert.deepEqual(edges, relationships);
});

test("the overview preserves layout and totals without sending concept identities", () => {
  const { entities, relationships } = syntheticGraph(5000);
  const overview = graphOverview(entities, relationships);
  const index = indexGraph(entities, relationships);
  const { groups, groupOf } = groupEntities(index);
  assert.deepEqual(overview.boxes, mapLayout(index, groups, groupOf).groups);
  assert.equal(overview.groups.reduce((total, group) => total + group.total, 0), entities.length);
  assert.equal(overview.relationships, relationships.length);
  assert.equal(JSON.stringify(overview).includes(entities[1].id), false);
  assert.ok(JSON.stringify(overview).length < JSON.stringify(packGraph(entities, relationships)).length / 4);
});

test("graph windows and area members expose the same positions with bounded requests", () => {
  const { entities, relationships } = syntheticGraph(10_000);
  const graph = new GraphMap(12, entities, relationships);
  const box = graph.overview.boxes.find(area => graph.overview.groups.find(item => item.id === area.id)!.total > graphAreaPageSize)!;
  const first = graph.area(box.id, 0, "all")!;
  const second = graph.area(box.id, 1, "all")!;
  assert.equal(first.members.length, graphAreaPageSize);
  assert.ok(second.members.every(point => !first.members.some(member => member.id === point.id)));
  const point = first.members[0];
  const tiles = graph.tiles(graphCells({ x: point.x, y: point.y, width: 4, height: 4 }, graph.overview.boxes));
  assert.deepEqual(tiles.flatMap(tile => tile.points).find(item => item.id === point.id), point);
  assert.deepEqual(graph.concept(point.id, graphDefaults)!.point, point);
  assert.ok(tiles.every(tile => tile.edges.length <= 256));
  assert.equal(graphCells({ x: -1e6, y: -1e6, width: 4e6, height: 4e6 }, graph.overview.boxes).length, graphTileLimit);
  assert.deepEqual(graphCells({ x: -1e6, y: -1e6, width: 4e6, height: 4e6 }, graph.overview.boxes, () => false), []);
});

test("focus keeps canonical positions through expansion and filters, and paths follow edge direction", () => {
  const entities = syntheticGraph(50).entities.slice(0, 5);
  const [a, b, c, d, e] = entities.map(entity => entity.id);
  const relationships: Relationship[] = [
    { from: a, to: b, label: "imports", origin: "observed" }, { from: b, to: c, label: "imports", origin: "observed" },
    { from: c, to: e, label: "tests", origin: "manual" }, { from: d, to: a, label: "imports", origin: "observed" },
    { from: b, to: a, label: "uses", origin: "manual" },
  ];
  const graph = new GraphMap(1, entities, relationships);
  const one = graph.focus(a, 1, "both", [], graphDefaults)!;
  const two = graph.focus(a, 2, "out", [c], graphDefaults)!;
  assert.ok(two.points.some(point => point.id === e));
  for (const point of one.points.filter(point => point.id !== d)) {
    assert.deepEqual(two.points.find(other => other.id === point.id), point);
  }
  assert.deepEqual(graph.path(a, e, graphDefaults)?.points.map(point => point.id), [a, b, c, e]);
  assert.deepEqual(graph.path(e, a, graphDefaults)?.points, []);
  assert.deepEqual(graph.path(a, e, { ...graphDefaults, origin: "observed" })?.points, []);
  assert.ok(graph.relationship(relationships[0]));
  assert.equal(graph.relationship({ ...relationships[0], origin: "manual" }), null);
});

test("a dense dependency chain with a cycle fits a compact, non-overlapping area", () => {
  const template = syntheticGraph(20).entities[0];
  const entities = Array.from({ length: 2500 }, (_, i): Entity => ({ ...template, id: `module-${i}`, name: `Module ${i}`,
    kind: "system", sources: [{ ...template.sources[0], path: `packages/billing/src/module-${i}.ts` }] }));
  const relationships = entities.map((entity, i): Relationship => ({ from: entity.id,
    to: entities[(i + 1) % entities.length].id, label: "imports", origin: "observed" }));
  const index = indexGraph(entities, relationships);
  const { groups, groupOf } = groupEntities(index);
  const { bounds, positions } = mapLayout(index, groups, groupOf);
  assert.ok(bounds.width / bounds.height < 4.5);
  assert.equal(new Set([...positions.values()].map(({ x, y }) => `${x}:${y}`)).size, entities.length);
  assert.deepEqual(mapLayout(index, groups, groupOf).positions, positions);
});

/** A directory-shaped repository: six layers directly below one area, four of them large and split into many directories. */
function layeredRepository() {
  const template = syntheticGraph(20).entities[0];
  const layers: [string, number, number][] = [["workbench", 6, 150], ["platform", 6, 150], ["editor", 6, 150], ["base", 6, 150], ["code", 1, 30], ["sessions", 1, 30]];
  const entities: Entity[] = [];
  for (const [layer, directories, each] of layers) for (let d = 0; d < directories; d++) for (let i = 0; i < each; i++) {
    entities.push({ ...template, id: `${layer}-${d}-${i}`, name: `${layer}${d}File${i}`, kind: "system",
      sources: [{ ...template.sources[0], path: `src/vs/${layer}/area${d}/file${i}.ts` }] });
  }
  return entities;
}

test("a very large area gains subsystem sections named only by directories that exist", () => {
  const entities = layeredRepository();
  const { groups } = groupEntities(indexGraph(entities, []));
  const area = groups.find(group => group.name === "Vs")!;
  assert.deepEqual(area.sections.map(section => section.name).sort(), ["Base", "Code", "Editor", "Platform", "Sessions", "Workbench"]);
  assert.equal(area.sections.reduce((total, section) => total + section.members.length, 0), entities.length);
  assert.equal(new Set(area.sections.flatMap(section => section.members)).size, entities.length);
  for (const section of area.sections) {
    const layer = section.name.toLowerCase();
    assert.ok(section.members.every(id => entities.find(entity => entity.id === id)!.sources[0].path.startsWith(`src/vs/${layer}/`)));
  }
  assert.ok(area.subgroups.every(block => area.sections.some(section => section.name === block.section)));
  assert.ok(area.subgroups.length > 24);
});

test("areas are bounded cards that contain their sections, blocks and concepts without overlapping each other", () => {
  const entities = layeredRepository();
  const { groups, groupOf } = [groupEntities(indexGraph(entities, []))].map(({ groups, groupOf }) => ({ groups, groupOf }))[0];
  const index = indexGraph(entities, []);
  const layout = mapLayout(index, groups, groupOf);
  const inside = (outer: { x: number; y: number; width: number; height: number }, inner: { x: number; y: number; width: number; height: number }) =>
    inner.x >= outer.x - 0.01 && inner.y >= outer.y - 0.01 && inner.x + inner.width <= outer.x + outer.width + 0.01 && inner.y + inner.height <= outer.y + outer.height + 0.01;
  for (const box of layout.groups) {
    assert.ok(box.width >= NODE.width && box.width <= 1440 * 1.4 && box.height >= NODE.height, `card ${box.width}x${box.height}`);
    assert.ok(box.scale > 0 && box.scale <= 1);
    for (const section of box.sections) assert.ok(inside(box, section), "a section stays inside its card");
    for (const block of box.subgroups) assert.ok(inside(box, block), "a block stays inside its card");
  }
  const area = groups.find(group => group.name === "Vs")!, box = layout.groups.find(item => item.id === area.id)!;
  for (const id of area.members) {
    const point = layout.positions.get(id)!;
    assert.ok(inside(box, { ...point, width: NODE.width * box.scale, height: NODE.height * box.scale }), "a concept footprint stays inside its card");
  }
  for (const section of box.sections) {
    const members = new Set(area.sections.find(item => item.name === section.name)!.members);
    const names = new Set(entities.filter(entity => members.has(entity.id)).map(entity => entity.name));
    assert.equal(section.counts.system, members.size);
    assert.ok(section.examples.length > 0 && section.examples.length <= 2);
    assert.ok(section.examples.every(name => names.has(name)));
    for (const id of members) assert.ok(inside(section, { ...layout.positions.get(id)!, width: NODE.width * box.scale, height: NODE.height * box.scale }), "a concept sits inside its section");
  }
  for (const block of box.subgroups) {
    assert.equal(block.counts.system, block.total);
    assert.ok(block.examples.length > 0 && block.examples.length <= 3);
  }
  for (const [i, a] of layout.groups.entries()) for (const b of layout.groups.slice(i + 1)) {
    assert.ok(a.x + a.width <= b.x || b.x + b.width <= a.x || a.y + a.height <= b.y || b.y + b.height <= a.y, "cards never overlap");
  }
  assert.deepEqual(mapLayout(index, groups, groupOf).positions, layout.positions);
});

test("a huge area stays bounded and the whole map stays landscape", () => {
  const { entities } = syntheticGraph(60);
  const huge = layeredRepository();
  const overview = graphOverview([...entities, ...huge], []);
  assert.ok(overview.boxes.every(box => box.width <= 1440 && box.height <= 920));
  assert.ok(overview.bounds.width >= overview.bounds.height * 0.8, "overview is not a tall column");
});

test("one, two and three concept groups fit their content, including inside a dense area", () => {
  const { entities, relationships } = geometryGraph();
  const index = indexGraph(entities, relationships);
  const { groups, groupOf } = groupEntities(index);
  const { groups: boxes, positions } = mapLayout(index, groups, groupOf);
  for (const count of [1, 2, 3]) {
    const small = groups.find(group => group.members.length === count)!;
    const box = boxes.find(box => box.id === small.id)!;
    assert.equal(box.scale, 1);
    assert.ok(box.width <= NODE.width + 30);
    assert.ok(box.height <= NODE.row * count + 44);
    const columns = new Set(small.members.map(id => positions.get(id)!.x));
    assert.equal(columns.size, 1);
    const dense = boxes.flatMap(box => box.subgroups).find(block => block.total === count && block.name !== "" && block.width < NODE.width)!;
    assert.ok(dense);
    assert.ok(dense.height / dense.width < (NODE.row * count + 48) / NODE.width);
    if (count === 1) assert.equal(dense.head, 0);
  }
});

test("graph routes terminate at the visible boundary and order converging ports", () => {
  const boxes = new Map([
    ["left", { x: 0, y: 50, width: 200, height: 34 }],
    ["above", { x: 360, y: 0, width: 200, height: 34 }],
    ["below", { x: 360, y: 240, width: 200, height: 34 }],
    ["area", { x: 360, y: 72, width: 240, height: 96 }],
    ["lower-left", { x: 0, y: 170, width: 200, height: 34 }],
  ]);
  const links = [
    { id: "one", source: "left", target: "area" },
    { id: "two", source: "lower-left", target: "area" },
    { id: "back", source: "area", target: "left" },
    { id: "down", source: "above", target: "area" },
    { id: "up", source: "below", target: "area" },
    { id: "hidden", source: "left", target: "unknown" },
  ];
  const routes = graphRoutes(links, boxes);
  const one = routes.get("one")!, two = routes.get("two")!, back = routes.get("back")!;
  assert.equal(one.start.x, 200);
  assert.deepEqual([one.end.side, two.end.side], ["left", "left"]);
  assert.equal(one.end.x, 360);
  assert.equal(two.end.x, 360);
  assert.ok(one.end.y < two.end.y);
  assert.notEqual(one.end.y, back.start.y);
  assert.deepEqual(routes.get("down")?.end, { x: 480, y: 72, side: "top" });
  assert.deepEqual(routes.get("up")?.end, { x: 480, y: 168, side: "bottom" });
  assert.equal(routes.has("hidden"), false);
  for (const [id, route] of graphRoutes(links.toReversed(), boxes)) assert.deepEqual(route, routes.get(id));
});

test("semantic zoom admits rows at a readable width and compact areas skip redundant structure", () => {
  assert.equal(graphLevel(0, 900, 0.30, false, 560), 1);
  assert.equal(graphLevel(0, 900, 0.30, true, 560), 0);
  assert.equal(graphLevel(1, 115, 0.5, true, 560), 2);
  assert.equal(graphLevel(2, 110, 0.46, true, 560), 2);
  assert.equal(graphLevel(2, 106, 0.43, true, 560), 0);
  assert.equal(graphLevel(2, 180, 0.77, true, 560), 3);
  assert.equal(graphLevel(3, 160, 0.68, true, 560), 3);
});
