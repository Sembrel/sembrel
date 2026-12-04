import type { Box, Point } from "./graph.ts";

export type Side = "left" | "right" | "top" | "bottom";
type Port = Point & { side: Side };
export type Route = { start: Port; end: Port };
type Link = { source: string; target: string; id: string };

/** Scale is the projected size of a natural concept card. Independent thresholds keep small areas readable. */
export function graphLevel(previous: number, width: number, scale: number, compact: boolean, structureWidth: number) {
  if (scale >= (previous === 3 ? 0.66 : 0.76)) return 3;
  if (scale >= (previous >= 2 ? 0.44 : 0.50)) return 2;
  return !compact && width >= structureWidth * (previous >= 1 ? 0.84 : 1) ? 1 : 0;
}

const middle = (box: Box) => ({ x: box.x + box.width / 2, y: box.y + box.height / 2 });
const horizontal = (side: Side) => side === "left" || side === "right";

/** Choose facing sides using clear space between rectangles rather than the length of the centre-to-centre diagonal. */
function sides(source: Box, target: Box): [Side, Side] {
  const a = middle(source), b = middle(target);
  const dx = b.x - a.x, dy = b.y - a.y;
  const gapX = Math.abs(dx) - (source.width + target.width) / 2;
  const gapY = Math.abs(dy) - (source.height + target.height) / 2;
  if (gapX > 0 && gapX >= gapY * 0.75) return dx > 0 ? ["right", "left"] : ["left", "right"];
  return dy > 0 ? ["bottom", "top"] : ["top", "bottom"];
}

/** Ports share an edge's middle half. Sort along the opposite boundary axis so adjacent curves enter in order. */
export function graphRoutes(links: readonly Link[], boxes: ReadonlyMap<string, Box>): Map<string, Route> {
  type End = { port: Port; order: number; key: string };
  const groups = new Map<string, { ends: End[]; span: number; side: Side }>();
  const routes = new Map<string, Route>();
  function port(id: string, box: Box, side: Side, opposite: Box, key: string): Port {
    const p = { ...middle(box), side };
    if (horizontal(side)) p.x = box.x + (side === "right" ? box.width : 0);
    else p.y = box.y + (side === "bottom" ? box.height : 0);
    const groupKey = `${id}:${side}`;
    const bucket = groups.get(groupKey) ?? { ends: [], span: horizontal(side) ? box.height : box.width, side };
    if (!groups.has(groupKey)) groups.set(groupKey, bucket);
    const other = middle(opposite);
    bucket.ends.push({ port: p, order: horizontal(side) ? other.y : other.x, key });
    return p;
  }
  for (const { id, source, target } of links) {
    const from = boxes.get(source), to = boxes.get(target);
    if (!from || !to) continue;
    const [out, into] = source === target ? ["right", "top"] as const : sides(from, to);
    routes.set(id, { start: port(source, from, out, to, id), end: port(target, to, into, from, id) });
  }
  for (const { ends, span, side } of groups.values()) {
    if (ends.length < 2) continue;
    ends.sort((a, b) => a.order - b.order || a.key.localeCompare(b.key));
    const step = Math.min(span * 0.18, span * 0.54 / (ends.length - 1));
    ends.forEach(({ port }, i) => { port[horizontal(side) ? "y" : "x"] += (i - (ends.length - 1) / 2) * step; });
  }
  return routes;
}
