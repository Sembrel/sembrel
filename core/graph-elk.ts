/**
 * Architecture scopes are laid out with ELK Layered (Eclipse Layout Kernel, elkjs, EPL-2.0 OR GPL-3.0-or-later) with
 * orthogonal routing. On the scopes of real repositories it produced about 40% fewer crossings and half the bends of the
 * built-in layered engine at 20–60 ms per scope (GRAPH-PERFORMANCE.md). It runs only in the server's graph worker and the
 * result is cached per published graph version, so the browser never loads it. The input order and a fixed seed make it
 * deterministic. Very large scopes, and any ELK failure, fall back to the built-in engine, decided by size, never by time.
 */
import ELK from "elkjs/lib/elk.bundled.js";
import { components, layout } from "./graph-layout.ts";
import type { Layout, PlacedNode, Point, RoutedEdge } from "./graph-layout.ts";
import type { ElkExtendedEdge, ElkNode } from "elkjs/lib/elk-api";

type Input = { nodes: { id: string; width: number; height: number }[]; edges: { id: string; from: string; to: string }[] };
const elk = new ELK();
/** Above this many edges the built-in engine is used: ELK's time grows faster than its gain there. */
export const elkEdgeLimit = 900;

const options = {
  "elk.algorithm": "layered",
  "elk.direction": "RIGHT",
  "elk.edgeRouting": "ORTHOGONAL",
  "elk.randomSeed": "1",
  "elk.spacing.nodeNode": "16",
  "elk.spacing.edgeNode": "14",
  "elk.spacing.edgeEdge": "6",
  "elk.spacing.componentComponent": "28",
  "elk.layered.spacing.nodeNodeBetweenLayers": "40",
  "elk.layered.spacing.edgeNodeBetweenLayers": "14",
  "elk.layered.spacing.edgeEdgeBetweenLayers": "6",
  "elk.layered.considerModelOrder.strategy": "NODES_AND_EDGES",
  "elk.layered.nodePlacement.strategy": "BRANDES_KOEPF",
  "elk.layered.cycleBreaking.strategy": "DEPTH_FIRST",
  "elk.aspectRatio": "1.6",
  "elk.separateConnectedComponents": "true",
};

export async function architectureLayout({ nodes, edges }: Input): Promise<Layout & { engine: "elk" | "sembrel" }> {
  const valid = edges.filter(edge => edge.from !== edge.to);
  if (valid.length > elkEdgeLimit || !nodes.length) return { ...layout(nodes, edges), engine: "sembrel" };
  try {
    const nodeId = new Map(nodes.map((node, i) => [node.id, `n${i}`]));
    const graph: ElkNode = {
      id: "scope", layoutOptions: options,
      children: nodes.map(node => ({ id: nodeId.get(node.id)!, width: node.width, height: node.height })),
      edges: valid.map((edge, i) => ({ id: `e${i}`, sources: [nodeId.get(edge.from)!], targets: [nodeId.get(edge.to)!] })),
    };
    const result = await elk.layout(graph);
    const out = new Map<string, string[]>();
    for (const edge of valid) (out.get(edge.from) ?? out.set(edge.from, []).get(edge.from)!).push(edge.to);
    const component = components(nodes.map(node => node.id), out);
    const size = new Map<number, number>();
    for (const value of component.values()) size.set(value, (size.get(value) ?? 0) + 1);
    const placed = new Map<string, PlacedNode>();
    const connected = new Set(valid.flatMap(edge => [edge.from, edge.to]));
    (result.children ?? []).forEach((child, i) => {
      const node = nodes[i];
      placed.set(node.id, { x: child.x ?? 0, y: child.y ?? 0, width: node.width, height: node.height, layer: 0, shelved: !connected.has(node.id) });
    });
    // ELK has no layer numbers to report; a node's column is its rank among the distinct x positions.
    const columns = [...new Set([...placed.values()].filter(box => !box.shelved).map(box => Math.round(box.x)))].sort((a, b) => a - b);
    for (const box of placed.values()) box.layer = box.shelved ? -1 : columns.indexOf(Math.round(box.x));
    const routes = new Map<string, RoutedEdge>();
    (result.edges ?? [] as ElkExtendedEdge[]).forEach((edge: ElkExtendedEdge, i: number) => {
      const original = valid[i];
      const points: Point[] = (edge.sections ?? []).flatMap(section => [section.startPoint, ...(section.bendPoints ?? []), section.endPoint]);
      const from = placed.get(original.from)!, to = placed.get(original.to)!;
      routes.set(original.id, { points, reversed: to.x + to.width / 2 < from.x + from.width / 2,
        cyclic: component.get(original.from) === component.get(original.to) && size.get(component.get(original.from)!)! > 1 });
    });
    return { nodes: placed, edges: routes, width: result.width ?? 0, height: result.height ?? 0, layers: columns.length, crossings: -1, shelf: null,
      selfLoops: edges.filter(edge => edge.from === edge.to).map(edge => edge.id), engine: "elk" };
  } catch {
    return { ...layout(nodes, edges), engine: "sembrel" };
  }
}
