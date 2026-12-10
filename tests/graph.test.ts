import assert from "node:assert/strict";
import test from "node:test";
import { connect, extract } from "../core/analyze.ts";
import { validateFileBudget } from "../core/git.ts";
import { groupEntities, indexGraph } from "../core/graph.ts";
import { GraphMap, graphDefaults } from "../core/graph-delivery.ts";
import { architectureLayout } from "../core/graph-elk.ts";
import { layout, layoutQuality } from "../core/graph-layout.ts";
import type { Box, Point } from "../core/graph-layout.ts";
import { dependencyView, pathView, placeScope, ScopeModel, scopeDefaults, scopePageSize } from "../core/graph-scope.ts";
import type { ScopeEdge, ScopeNode, ScopeView } from "../core/graph-scope.ts";
import type { Entity, Relationship } from "../core/model.ts";
import { geometryGraph, syntheticGraph } from "../eval/graph-fixture.ts";

const model = (fixture: { entities: Entity[]; relationships: Relationship[] }) => {
  const index = indexGraph(fixture.entities, fixture.relationships);
  const { groups, groupOf } = groupEntities(index);
  return { index, scopes: new ScopeModel(index, groups, groupOf) };
};
const onBoundary = (point: Point, box: Box) => {
  const inside = point.x >= box.x - 0.6 && point.x <= box.x + box.width + 0.6 && point.y >= box.y - 0.6 && point.y <= box.y + box.height + 0.6;
  const edge = [box.x, box.x + box.width].some(x => Math.abs(point.x - x) < 0.6) || [box.y, box.y + box.height].some(y => Math.abs(point.y - y) < 0.6);
  return inside && edge;
};
/** Drawn geometry is sound: no overlapping nodes, no edge through a node it does not connect, endpoints on the right nodes, orthogonal segments. */
function assertGeometry(view: { nodes: ScopeNode[]; edges: ScopeEdge[] }, label: string) {
  const boxes = new Map(view.nodes.map(node => [node.id, node as Box]));
  const quality = layoutQuality(boxes, view.edges);
  assert.equal(quality.overlaps, 0, `${label}: nodes overlap`);
  assert.equal(quality.throughNodes, 0, `${label}: an edge crosses a node it does not connect`);
  for (const edge of view.edges) {
    assert.ok(edge.points.length >= 2, `${label}: ${edge.id} has a route`);
    assert.ok(onBoundary(edge.points[0], boxes.get(edge.from)!), `${label}: ${edge.id} starts on its source`);
    assert.ok(onBoundary(edge.points.at(-1)!, boxes.get(edge.to)!), `${label}: ${edge.id} ends on its target`);
    for (let i = 1; i < edge.points.length; i++) {
      const [a, b] = [edge.points[i - 1], edge.points[i]];
      assert.ok(Math.abs(a.x - b.x) < 0.6 || Math.abs(a.y - b.y) < 0.6, `${label}: ${edge.id} segment ${i} is orthogonal`);
    }
  }
}
/** Every scope reachable from the project, breadth first. */
function scopesOf(scopes: ScopeModel, limit = Infinity) {
  const views: ScopeView[] = [];
  const queue = [""], seen = new Set<string>();
  while (queue.length && views.length < limit) {
    const id = queue.shift()!;
    if (seen.has(id)) continue;
    seen.add(id);
    const first = scopes.view(id, 0, scopeDefaults)!;
    for (let page = 0; page < first.pages; page++) {
      const view = page ? scopes.view(id, page, scopeDefaults)! : first;
      views.push(view);
      for (const node of view.nodes) if (node.scope && node.type !== "external") queue.push(node.scope);
    }
  }
  return views;
}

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

test("splitting a large directory keeps every concept in exactly one block, including files beside its subdirectories", () => {
  // Little branches fold into "other", which also holds the files directly inside the split directory. When a little branch
  // came first, "other" used to be folded away after receiving it, so those concepts belonged to the area but to no block
  // and any scope reaching them failed.
  const template = syntheticGraph(20).entities[0];
  const files: [string, number][] = [["big/gamma/", 3], ["big/alpha/", 400], ["big/", 5], ["big/beta/", 330]];
  const entities: Entity[] = files.flatMap(([dir, count]) => Array.from({ length: count }, (_, i) => ({ ...template, id: `${dir}${i}`,
    name: `${dir.replaceAll("/", "")}File${i}`, kind: "system" as const, sources: [{ ...template.sources[0], path: `src/shop/${dir}file${i}.ts` }] })));
  const relationships: Relationship[] = [{ from: "big/gamma/0", to: "big/alpha/0", label: "imports", origin: "observed" },
    { from: "big/alpha/1", to: "big/0", label: "imports", origin: "observed" }];
  const { index, scopes } = model({ entities, relationships });
  for (const group of groupEntities(index).groups) {
    const placed = group.subgroups.flatMap(block => block.members);
    assert.equal(placed.length, group.members.length, `${group.name}: every member in a block`);
    assert.deepEqual(new Set(placed), new Set(group.members));
  }
  assert.ok(scopesOf(scopes).length > 1); // builds every scope and page
  for (const entity of entities) assert.ok(scopes.locate(entity.id), entity.id);
});

test("the layered layout is deterministic, overlap-free and routes every edge between its own endpoints", () => {
  const size = { width: 180, height: 40 };
  const nodes = Array.from({ length: 60 }, (_, i) => ({ id: `n${i}`, ...size }));
  const edges = Array.from({ length: 110 }, (_, i) => ({ id: `e${i}`, from: `n${(i * 7) % 60}`, to: `n${(i * 13 + 5) % 60}` }))
    .filter(edge => edge.from !== edge.to);
  const first = layout(nodes, edges), second = layout(nodes, edges);
  assert.deepEqual([...second.nodes], [...first.nodes]);
  assert.deepEqual([...second.edges], [...first.edges]);
  const placed = nodes.map(node => ({ ...node, ...first.nodes.get(node.id)! })) as unknown as ScopeNode[];
  const routed = edges.map(edge => ({ ...edge, points: first.edges.get(edge.id)!.points })) as unknown as ScopeEdge[];
  assertGeometry({ nodes: placed, edges: routed }, "cyclic graph");
  assert.ok(routed.some(edge => first.edges.get(edge.id)!.cyclic), "cycles are reported, not hidden");
  // Fixed layers (dependency columns) are respected exactly.
  const fixed = layout(nodes.slice(0, 6).map((node, i) => ({ ...node, layer: i % 3 })), [{ id: "a", from: "n0", to: "n1" }, { id: "b", from: "n4", to: "n2" }]);
  assert.deepEqual([0, 1, 2, 3, 4, 5].map(i => fixed.nodes.get(`n${i}`)!.layer), [0, 1, 2, 0, 1, 2]);
});

test("ELK architecture layout is deterministic and keeps the same geometry guarantees", async () => {
  const { scopes } = model(syntheticGraph(2000));
  const built = scopes.build("", 0, scopeDefaults)!;
  const [a, b] = [await placeScope(structuredClone(built)), await placeScope(structuredClone(built))];
  assert.equal(a.engine, "elk");
  assert.deepEqual(b.nodes, a.nodes);
  assert.deepEqual(b.edges, a.edges);
  assertGeometry(a, "ELK project scope");
  // Above the size limit the built-in engine takes over, decided by size and never by time.
  const many = Array.from({ length: 400 }, (_, i) => ({ id: `n${i}`, width: 100, height: 30 }));
  const dense = Array.from({ length: 1000 }, (_, i) => ({ id: `e${i}`, from: `n${i % 400}`, to: `n${(i * 31 + 1) % 400}` })).filter(edge => edge.from !== edge.to);
  assert.equal((await architectureLayout({ nodes: many, edges: dense })).engine, "sembrel");
});

test("every scope of real-shaped repositories is bounded and geometrically sound", () => {
  for (const [name, fixture] of [["geometry", geometryGraph()], ["10k", syntheticGraph(10000)]] as const) {
    const { scopes } = model(fixture);
    const views = scopesOf(scopes, name === "10k" ? 80 : Infinity);
    assert.ok(views.length > 3);
    for (const view of views) {
      const label = `${name} ${view.trail.map(crumb => crumb.name).join(" / ")} page ${view.page}`;
      assert.ok(view.nodes.length <= scopePageSize + 6, `${label}: ${view.nodes.length} nodes`);
      assert.ok(view.edges.length <= Math.max(24, Math.round(view.nodes.length * 2.2)), `${label}: ${view.edges.length} edges`);
      assert.ok(JSON.stringify(view).length < 160_000, `${label}: payload`);
      assertGeometry(view, label);
      // Every relationship in the scope is either drawn, listed as an undrawn connection, external, inside one node or filtered.
      assert.equal(view.limits.hiddenEdges, view.connections.length);
    }
  }
});

test("every concept is discoverable as itself, and reveal lands on the scope and page that show it", () => {
  const fixture = syntheticGraph(3000);
  const { scopes } = model(fixture);
  for (const entity of fixture.entities) {
    const found = scopes.locate(entity.id);
    assert.ok(found, `${entity.name} has a location`);
    const view = scopes.build(found.scope, found.page, scopeDefaults)!;
    assert.ok(view.nodes.some(node => node.type === "concept" && node.id === entity.id), `${entity.name} is shown in ${found.scope} page ${found.page}`);
  }
  assert.equal(scopes.locate("missing"), null);
});

test("breadcrumbs name only real levels, and external neighbours open the scope they stand for", () => {
  const { scopes } = model(syntheticGraph(10000));
  const project = scopes.build("", 0, scopeDefaults)!;
  assert.deepEqual(project.trail.map(crumb => crumb.id), [""]);
  const area = project.nodes.find(node => node.type === "area")!;
  const opened = scopes.build(area.scope!, 0, scopeDefaults)!;
  assert.deepEqual(opened.trail.map(crumb => crumb.id), ["", area.scope]);
  assert.equal(opened.total, area.total);
  const child = opened.nodes.find(node => node.scope && node.type !== "external")!;
  const inner = scopes.build(child.scope!, 0, scopeDefaults)!;
  assert.deepEqual(inner.trail.slice(0, 2).map(crumb => crumb.id), ["", area.scope]);
  for (const external of opened.nodes.filter(node => node.type === "external")) assert.ok(scopes.build(external.scope!, 0, scopeDefaults), external.name);
  assert.equal(scopes.build("a:missing", 0, scopeDefaults), null);
});

test("dependency views follow recorded direction within the hop limit and report cycles", () => {
  const { entities } = syntheticGraph(50);
  const [a, b, c, d, e, f] = entities.map(entity => entity.id);
  const edge = (from: string, to: string, origin: Relationship["origin"] = "observed"): Relationship => ({ from, to, label: "imports", origin });
  // b and f are both one hop out and b also points at f: an edge inside one column.
  const index = indexGraph(entities, [edge(a, b), edge(b, c), edge(c, b), edge(d, a), edge(e, d, "manual"), edge(a, f), edge(b, f)]);
  const view = dependencyView(index, a, 2, "both", scopeDefaults)!;
  const distance = new Map(view.nodes.map(node => [node.id, node.distance]));
  assert.deepEqual([distance.get(a), distance.get(b), distance.get(c), distance.get(d), distance.get(e)], [0, 1, 2, -1, -2]);
  for (const item of view.edges) assert.ok(index.out.get(item.from)!.some(candidate => candidate.to === item.to), "edges are recorded relationships");
  assert.ok(view.cycles >= 2, "b ⇄ c is a cycle");
  const byId = new Map(view.nodes.map(node => [node.id, node]));
  assert.ok(byId.get(d)!.x < byId.get(a)!.x && byId.get(a)!.x < byId.get(b)!.x, "dependents left of the focus, dependencies right");
  assert.deepEqual(dependencyView(index, a, 1, "out", scopeDefaults)!.nodes.map(node => node.id).sort(), [a, b, f].sort());
  assertGeometry(dependencyView(index, a, 1, "out", scopeDefaults)!, "same-column edge");
  assert.deepEqual(dependencyView(index, a, 3, "both", { ...scopeDefaults, origin: "observed" })!.nodes.some(node => node.id === e), false);
  const path = pathView(index, e, c, scopeDefaults)!;
  assert.equal(path.found, true);
  assert.deepEqual(path.nodes.map(node => node.id), [e, d, a, b, c]);
  assert.equal(pathView(index, c, e, scopeDefaults)!.found, false, "paths never run against an edge");
  assertGeometry(view, "dependencies");
});

test("the delivered map caches scopes, explains aggregated edges and never exposes another version", async () => {
  const fixture = syntheticGraph(2000);
  const map = new GraphMap(3, fixture.entities, fixture.relationships);
  assert.equal(map.overview.concepts, 2000);
  assert.equal(map.overview.relationships, fixture.relationships.length);
  const project = (await map.scope("", 0, graphDefaults))!;
  assert.equal(map.scope("", 0, graphDefaults), map.scope("", 0, graphDefaults), "one layout per scope and version");
  const heaviest = project.edges.toSorted((x, y) => y.count - x.count)[0];
  const explained = map.between(heaviest.from, heaviest.to, graphDefaults, 0)!;
  assert.equal(explained.total, heaviest.count, "an aggregated edge lists exactly the relationships it stands for");
  assert.ok(explained.items.every(item => item.source.id === item.from && item.target.id === item.to));
  const target = fixture.entities[1234];
  const revealed = (await map.scope("", 0, graphDefaults, target.id))!;
  assert.ok(revealed.nodes.some(node => node.id === target.id));
  const concept = map.concept(target.id, graphDefaults)!;
  assert.equal(concept.scope, revealed.id);
  assert.equal(concept.outgoingCount, fixture.relationships.filter(item => item.from === target.id).length);
  assert.equal(map.concept("missing", graphDefaults), null);
  assert.equal(map.relationship({ from: target.id, to: target.id, label: "invented", origin: "observed" }), null, "edges are never invented");
});

test("a 100,000 concept repository opens with a bounded overview", async () => {
  const fixture = syntheticGraph(100_000);
  const started = performance.now();
  const map = new GraphMap(1, fixture.entities, fixture.relationships);
  const project = (await map.scope("", 0, graphDefaults))!;
  const elapsed = performance.now() - started;
  assert.ok(project.nodes.length <= scopePageSize + 6);
  assert.ok(JSON.stringify(project).length < 160_000);
  assertGeometry(project, "100k project");
  assert.ok(elapsed < 15_000, `model and overview in ${Math.round(elapsed)} ms`);
});
