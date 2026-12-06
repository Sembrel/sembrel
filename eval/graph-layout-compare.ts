/**
 * Compares Sembrel's layered layout with ELK, Dagre and Graphviz on the scopes of real indexed repositories.
 *   npm install --prefix /scratch/layouts --ignore-scripts elkjs @dagrejs/dagre @hpcc-js/wasm-graphviz
 *   SEMBREL_DB=/scratch/repo.db node eval/graph-layout-compare.ts <workspace> --libraries /scratch/layouts [--scopes 60]
 * The libraries are evaluation-only and are not dependencies of Sembrel. Every engine gets the same nodes, sizes and edges
 * of each scope and the same spacing; geometry is scored with `layoutQuality` (node overlaps, edge segments through nodes
 * they do not connect, segment crossings, edge length, bends, aspect). Each engine runs twice to check determinism.
 */
import { createRequire } from "node:module";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { groupEntities, indexGraph } from "../core/graph.ts";
import { layout, layoutQuality } from "../core/graph-layout.ts";
import type { Box, Point } from "../core/graph-layout.ts";
import { ScopeModel, scopeDefaults } from "../core/graph-scope.ts";
import { databasePath, Store } from "../core/store.ts";

const args = process.argv.slice(2);
const option = (name: string) => { const at = args.indexOf(name); return at >= 0 ? args[at + 1] : undefined; };
const workspace = args.find((arg, i) => !arg.startsWith("--") && !args[i - 1]?.startsWith("--"));
const libraries = option("--libraries");
if (!workspace || !libraries) throw new Error("Usage: SEMBREL_DB=... node eval/graph-layout-compare.ts <workspace> --libraries DIR [--scopes N]");
const limit = Number(option("--scopes") ?? 60);
const load = createRequire(join(libraries, "package.json"));

type Graph = { nodes: { id: string; width: number; height: number }[]; edges: { id: string; from: string; to: string }[] };
type Result = { nodes: Map<string, Box>; edges: { from: string; to: string; points: Point[] }[] };
const gap = { node: 14, layer: 56 };

const engines: Record<string, (graph: Graph) => Promise<Result> | Result> = {
  sembrel(graph) {
    const result = layout(graph.nodes, graph.edges);
    return { nodes: new Map([...result.nodes].map(([id, box]) => [id, box])), edges: graph.edges.flatMap(edge => result.edges.has(edge.id) ? [{ ...edge, points: result.edges.get(edge.id)!.points }] : []) };
  },
  dagre(graph) {
    const dagre = load("@dagrejs/dagre");
    const g = new dagre.graphlib.Graph({ multigraph: true });
    g.setGraph({ rankdir: "LR", nodesep: gap.node, ranksep: gap.layer, edgesep: 8 });
    g.setDefaultEdgeLabel(() => ({}));
    for (const node of graph.nodes) g.setNode(node.id, { width: node.width, height: node.height });
    for (const edge of graph.edges) if (edge.from !== edge.to) g.setEdge(edge.from, edge.to, {}, edge.id);
    dagre.layout(g);
    const nodes = new Map<string, Box>(graph.nodes.map(node => { const n = g.node(node.id); return [node.id, { x: n.x - node.width / 2, y: n.y - node.height / 2, width: node.width, height: node.height }]; }));
    return { nodes, edges: graph.edges.filter(edge => edge.from !== edge.to).map(edge => ({ ...edge, points: g.edge({ v: edge.from, w: edge.to, name: edge.id }).points })) };
  },
  async elk(graph) {
    const ELK = load("elkjs/lib/elk.bundled.js");
    const elk = new ELK();
    const result = await elk.layout({ id: "root", layoutOptions: { "elk.algorithm": "layered", "elk.direction": "RIGHT", "elk.edgeRouting": "ORTHOGONAL",
      "elk.spacing.nodeNode": String(gap.node), "elk.layered.spacing.nodeNodeBetweenLayers": String(gap.layer), "elk.randomSeed": "1" },
    children: graph.nodes.map(node => ({ id: node.id, width: node.width, height: node.height })),
    edges: graph.edges.filter(edge => edge.from !== edge.to).map(edge => ({ id: edge.id, sources: [edge.from], targets: [edge.to] })) });
    const nodes = new Map<string, Box>(result.children.map((node: { id: string; x: number; y: number; width: number; height: number }) => [node.id, { x: node.x, y: node.y, width: node.width, height: node.height }]));
    const byId = new Map(graph.edges.map(edge => [edge.id, edge]));
    return { nodes, edges: result.edges.map((edge: { id: string; sections: { startPoint: Point; endPoint: Point; bendPoints?: Point[] }[] }) => ({ ...byId.get(edge.id)!,
      points: edge.sections.flatMap(section => [section.startPoint, ...(section.bendPoints ?? []), section.endPoint]) })) };
  },
  async graphviz(graph) {
    const { Graphviz } = await import(pathToFileURL(load.resolve("@hpcc-js/wasm-graphviz")).href);
    const viz = await Graphviz.load();
    const quote = (text: string) => JSON.stringify(text);
    const dot = `digraph G { rankdir=LR; splines=ortho; nodesep=${gap.node / 72}; ranksep=${gap.layer / 72}; node [shape=box fixedsize=true];
      ${graph.nodes.map(node => `${quote(node.id)} [width=${node.width / 72} height=${node.height / 72}]`).join(";\n")}
      ${graph.edges.filter(edge => edge.from !== edge.to).map(edge => `${quote(edge.from)} -> ${quote(edge.to)} [id=${quote(edge.id)}]`).join(";\n")} }`;
    const json = JSON.parse(viz.layout(dot, "json", "dot"));
    const height = Number(json.bb.split(",")[3]);
    const nodes = new Map<string, Box>();
    const nameOf = new Map<number, string>();
    for (const object of json.objects ?? []) {
      if (!object.pos) continue;
      nameOf.set(object._gvid, object.name);
      const [x, y] = object.pos.split(",").map(Number), w = Number(object.width) * 72, h = Number(object.height) * 72;
      nodes.set(object.name, { x: x - w / 2, y: height - y - h / 2, width: w, height: h });
    }
    const edges = (json.edges ?? []).map((edge: { tail: number; head: number; pos: string }) => {
      const points = edge.pos.split(" ").filter(part => !part.startsWith("e,") && !part.startsWith("s,")).map(part => { const [x, y] = part.split(",").map(Number); return { x, y: height - y }; });
      return { from: nameOf.get(edge.tail)!, to: nameOf.get(edge.head)!, points };
    });
    return { nodes, edges };
  },
};

const store = new Store(databasePath());
const entities = (store as unknown as { graphEntities(id: string): Parameters<typeof indexGraph>[0] }).graphEntities(workspace);
const index = indexGraph(entities, store.relationships(workspace));
const { groups, groupOf } = groupEntities(index);
const model = new ScopeModel(index, groups, groupOf);
store.close();
const graphs: { scope: string; graph: Graph }[] = [];
const queue = [""], seen = new Set<string>();
while (queue.length && graphs.length < limit) {
  const id = queue.shift()!;
  if (seen.has(id)) continue;
  seen.add(id);
  const view = model.view(id, 0, scopeDefaults);
  if (!view) continue;
  if (view.edges.length) graphs.push({ scope: view.trail.map(crumb => crumb.name).join(" / "), graph: {
    nodes: view.nodes.map(({ id: node, width, height }) => ({ id: node, width, height })), edges: view.edges.map(({ id: edge, from, to }) => ({ id: edge, from, to })) } });
  for (const node of view.nodes) if (node.scope && node.type !== "external") queue.push(node.scope);
}

const report: Record<string, { ms: number[]; overlaps: number; throughNodes: number; crossings: number; length: number; bends: number; aspect: number[]; deterministic: boolean; failures: number }> = {};
for (const name of Object.keys(engines)) report[name] = { ms: [], overlaps: 0, throughNodes: 0, crossings: 0, length: 0, bends: 0, aspect: [], deterministic: true, failures: 0 };
for (const { graph } of graphs) {
  for (const [name, engine] of Object.entries(engines)) {
    try {
      const started = performance.now();
      const result = await engine(graph);
      report[name].ms.push(performance.now() - started);
      const again = await engine(graph);
      const quality = layoutQuality(result.nodes, result.edges);
      const same = JSON.stringify([...again.nodes]) === JSON.stringify([...result.nodes]) && JSON.stringify(again.edges) === JSON.stringify(result.edges);
      const entry = report[name];
      entry.overlaps += quality.overlaps; entry.throughNodes += quality.throughNodes; entry.crossings += quality.crossings;
      entry.length += quality.length; entry.bends += quality.bends; entry.aspect.push(quality.aspect); if (!same) entry.deterministic = false;
    } catch (error) { report[name].failures++; if (report[name].failures === 1) console.error(name, (error as Error).message); }
  }
}
const median = (values: number[]) => { const sorted = values.toSorted((a, b) => a - b); return sorted.length ? sorted[Math.floor(sorted.length / 2)] : 0; };
const p95 = (values: number[]) => { const sorted = values.toSorted((a, b) => a - b); return sorted.length ? sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.95))] : 0; };
console.log(JSON.stringify({ workspace: "(redacted)", scopes: graphs.length, nodes: graphs.reduce((sum, item) => sum + item.graph.nodes.length, 0),
  edges: graphs.reduce((sum, item) => sum + item.graph.edges.length, 0),
  engines: Object.fromEntries(Object.entries(report).map(([name, entry]) => [name, { medianMs: Math.round(median(entry.ms) * 10) / 10, p95Ms: Math.round(p95(entry.ms) * 10) / 10,
    maxMs: Math.round(Math.max(0, ...entry.ms) * 10) / 10, overlaps: entry.overlaps, edgeSegmentsThroughNodes: entry.throughNodes, crossings: entry.crossings,
    totalEdgeLength: entry.length, bends: entry.bends, medianAspect: median(entry.aspect), deterministic: entry.deterministic, failures: entry.failures }])) }, null, 1));
