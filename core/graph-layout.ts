/**
 * Deterministic layered layout with orthogonal edge routing, for bounded graphs (a scope, a neighbourhood, a path).
 *
 * Left to right in relationship direction: a concept sits to the left of what it points to. Steps: strongly connected
 * components are found so cycles can be reported; a depth-first pass in input order reverses back edges; layers come from
 * longest paths; edges that span layers get dummy slots so they pass between nodes rather than through them; barycentre
 * sweeps order each layer (the ordering with the fewest crossings wins); medians align nodes with their neighbours; and every
 * edge is routed through vertical tracks in the channels between layers, one track per overlapping span, so no two edges
 * share a vertical segment and no edge crosses a node. Without fixed layers, nodes with no relationship in the graph are shelved below.
 *
 * Same input, same output: no randomness, no timers, no continuous simulation. Pure, shared by the server, tests and tools.
 */
export interface LayoutNode { id: string; width: number; height: number; layer?: number }
export interface LayoutEdge { id: string; from: string; to: string }
export interface LayoutOptions { layerGap?: number; nodeGap?: number; trackGap?: number; sweeps?: number; shelfColumns?: number }
export interface Point { x: number; y: number }
export interface PlacedNode { x: number; y: number; width: number; height: number; layer: number; shelved: boolean }
export interface RoutedEdge { points: Point[]; reversed: boolean; cyclic: boolean }
export interface Layout {
  nodes: Map<string, PlacedNode>; edges: Map<string, RoutedEdge>; width: number; height: number;
  layers: number; crossings: number; shelf: { y: number; count: number } | null; selfLoops: string[];
}

const DUMMY = 10;

/** Tarjan's strongly connected components, iterative. Returns the component index of every node. */
export function components(ids: string[], out: Map<string, string[]>) {
  const index = new Map<string, number>(), low = new Map<string, number>(), component = new Map<string, number>();
  const stack: string[] = [], onStack = new Set<string>();
  let counter = 0, count = 0;
  for (const root of ids) {
    if (index.has(root)) continue;
    const work: [string, number][] = [[root, 0]];
    while (work.length) {
      const frame = work[work.length - 1];
      const [id] = frame;
      if (frame[1] === 0 && !index.has(id)) { index.set(id, counter); low.set(id, counter); counter++; stack.push(id); onStack.add(id); }
      const next = out.get(id) ?? [];
      if (frame[1] < next.length) {
        const target = next[frame[1]++];
        if (!index.has(target)) work.push([target, 0]);
        else if (onStack.has(target)) low.set(id, Math.min(low.get(id)!, index.get(target)!));
        continue;
      }
      work.pop();
      if (work.length) { const parent = work[work.length - 1][0]; low.set(parent, Math.min(low.get(parent)!, low.get(id)!)); }
      if (low.get(id) === index.get(id)) {
        let member: string;
        do { member = stack.pop()!; onStack.delete(member); component.set(member, count); } while (member !== id);
        count++;
      }
    }
  }
  return component;
}

/** Crossings between two adjacent layers, counted with an accumulator tree (Barth, Jünger and Mutzel). */
function bilayerCrossings(pairs: [number, number][], southSize: number) {
  if (pairs.length < 2) return 0;
  pairs.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  let first = 1;
  while (first < southSize) first *= 2;
  const tree = new Array<number>(2 * first - 1).fill(0);
  let crossings = 0;
  for (const [, south] of pairs) {
    let at = south + first - 1;
    tree[at]++;
    while (at > 0) {
      if (at % 2) crossings += tree[at + 1];
      at = (at - 1) >> 1;
      tree[at]++;
    }
  }
  return crossings;
}

export function layout(nodes: LayoutNode[], edges: LayoutEdge[], options: LayoutOptions = {}): Layout {
  const layerGap = options.layerGap ?? 56, nodeGap = options.nodeGap ?? 14, trackGap = options.trackGap ?? 8, sweeps = options.sweeps ?? 12;
  const byId = new Map(nodes.map(node => [node.id, node]));
  const selfLoops: string[] = [];
  const valid = edges.filter(edge => {
    if (!byId.has(edge.from) || !byId.has(edge.to)) return false;
    if (edge.from === edge.to) { selfLoops.push(edge.id); return false; }
    return true;
  });
  const out = new Map<string, string[]>(), into = new Map<string, string[]>();
  for (const edge of valid) {
    (out.get(edge.from) ?? out.set(edge.from, []).get(edge.from)!).push(edge.to);
    (into.get(edge.to) ?? into.set(edge.to, []).get(edge.to)!).push(edge.from);
  }
  // With fixed layers (columns by distance from a focus) every node keeps its column, related or not.
  const fixed = nodes.some(node => node.layer !== undefined);
  const placedInLayers = (node: LayoutNode) => out.has(node.id) || into.has(node.id) || fixed && node.layer !== undefined;
  const connected = nodes.filter(placedInLayers);
  const loose = nodes.filter(node => !placedInLayers(node));
  const component = components(connected.map(node => node.id), out);
  const componentSize = new Map<number, number>();
  for (const value of component.values()) componentSize.set(value, (componentSize.get(value) ?? 0) + 1);
  const cyclic = (edge: LayoutEdge) => component.get(edge.from) === component.get(edge.to) && componentSize.get(component.get(edge.from)!)! > 1;

  // Feedback edges (computed layers only): a depth-first pass in input order reverses edges that close a cycle, so layering sees a DAG.
  const reversed = new Set<string>();
  const state = new Map<string, 1 | 2>();
  const outEdges = new Map<string, LayoutEdge[]>();
  for (const edge of valid) (outEdges.get(edge.from) ?? outEdges.set(edge.from, []).get(edge.from)!).push(edge);
  for (const start of fixed ? [] : connected) {
    if (state.has(start.id)) continue;
    const work: [string, number][] = [[start.id, 0]];
    state.set(start.id, 1);
    while (work.length) {
      const frame = work[work.length - 1];
      const list = outEdges.get(frame[0]) ?? [];
      if (frame[1] < list.length) {
        const edge = list[frame[1]++];
        const seen = state.get(edge.to);
        if (seen === 1) reversed.add(edge.id);
        else if (!seen) { state.set(edge.to, 1); work.push([edge.to, 0]); }
        continue;
      }
      state.set(frame[0], 2);
      work.pop();
    }
  }
  const directed = valid.map(edge => reversed.has(edge.id) ? { ...edge, from: edge.to, to: edge.from } : edge);
  const succ = new Map<string, string[]>(), pred = new Map<string, string[]>();
  for (const edge of directed) {
    (succ.get(edge.from) ?? succ.set(edge.from, []).get(edge.from)!).push(edge.to);
    (pred.get(edge.to) ?? pred.set(edge.to, []).get(edge.to)!).push(edge.from);
  }

  // Layers: fixed where given (distance from a focus), otherwise longest path from the sources.
  const layer = new Map<string, number>();
  if (fixed) {
    for (const node of connected) layer.set(node.id, node.layer ?? 0);
  } else {
    const indegree = new Map(connected.map(node => [node.id, pred.get(node.id)?.length ?? 0]));
    const queue = connected.filter(node => !indegree.get(node.id)).map(node => node.id);
    for (const id of queue) layer.set(id, 0);
    for (let at = 0; at < queue.length; at++) {
      const id = queue[at];
      for (const next of succ.get(id) ?? []) {
        layer.set(next, Math.max(layer.get(next) ?? 0, layer.get(id)! + 1));
        indegree.set(next, indegree.get(next)! - 1);
        if (!indegree.get(next)) queue.push(next);
      }
    }
    // Sources sit just before their nearest successor instead of all at the far left, which shortens edges.
    for (const node of connected) {
      if (pred.get(node.id)?.length) continue;
      const targets = succ.get(node.id) ?? [];
      if (targets.length) layer.set(node.id, Math.max(0, Math.min(...targets.map(target => layer.get(target)!)) - 1));
    }
  }
  const shift = Math.min(0, ...layer.values());
  if (shift) for (const [id, value] of layer) layer.set(id, value - shift);
  const layerCount = connected.length ? Math.max(...layer.values()) + 1 : 0;

  // Dummy slots for edges spanning more than one layer, in both directions for fixed layers.
  type Slot = { id: string; height: number; width: number; dummy: boolean };
  const layers: Slot[][] = Array.from({ length: layerCount }, () => []);
  for (const node of connected) layers[layer.get(node.id)!].push({ id: node.id, width: node.width, height: node.height, dummy: false });
  const chains = new Map<string, string[]>();
  const links: [string, string][] = [];
  for (const edge of directed) {
    let from = edge.from;
    const a = layer.get(edge.from)!, b = layer.get(edge.to)!;
    const step = b >= a ? 1 : -1;
    const chain: string[] = [];
    if (a === b) { chains.set(edge.id, chain); continue; }
    for (let at = a + step; at !== b; at += step) {
      const id = `\u0000${edge.id}\u0000${at}`;
      layers[at].push({ id, width: 0, height: DUMMY, dummy: true });
      chain.push(id);
      links.push(step > 0 ? [from, id] : [id, from]);
      from = id;
    }
    links.push(step > 0 ? [from, edge.to] : [edge.to, from]);
    chains.set(edge.id, chain);
  }
  const up = new Map<string, string[]>(), down = new Map<string, string[]>();
  for (const [from, to] of links) {
    (down.get(from) ?? down.set(from, []).get(from)!).push(to);
    (up.get(to) ?? up.set(to, []).get(to)!).push(from);
  }

  // Ordering: barycentre sweeps; keep the order with the fewest crossings.
  const position = new Map<string, number>();
  const reindex = (list: Slot[]) => list.forEach((slot, i) => position.set(slot.id, i));
  layers.forEach(reindex);
  const countCrossings = () => {
    let total = 0;
    for (let i = 0; i + 1 < layers.length; i++) {
      const pairs: [number, number][] = [];
      for (const slot of layers[i]) for (const next of down.get(slot.id) ?? []) if (layer.get(next) === i + 1 || next.startsWith("\u0000")) {
        const south = position.get(next);
        if (south !== undefined && layers[i + 1][south]?.id === next) pairs.push([position.get(slot.id)!, south]);
      }
      total += bilayerCrossings(pairs, layers[i + 1].length);
    }
    return total;
  };
  // Transpose: swap neighbours in a layer while that removes crossings with both adjacent layers.
  const pairCrossings = (u: string, v: string) => {
    let total = 0;
    for (const neighbours of [up, down]) {
      const a = neighbours.get(u), b = neighbours.get(v);
      if (!a || !b) continue;
      for (const p of a) for (const q of b) if (position.get(p)! > position.get(q)!) total++;
    }
    return total;
  };
  const transpose = () => {
    for (let round = 0, improved = true; improved && round < 6; round++) {
      improved = false;
      for (const list of layers) for (let j = 0; j + 1 < list.length; j++) {
        if (pairCrossings(list[j + 1].id, list[j].id) < pairCrossings(list[j].id, list[j + 1].id)) {
          [list[j], list[j + 1]] = [list[j + 1], list[j]];
          position.set(list[j].id, j); position.set(list[j + 1].id, j + 1);
          improved = true;
        }
      }
    }
  };
  transpose();
  let best = layers.map(list => list.map(slot => slot.id));
  let bestCrossings = countCrossings();
  for (let sweep = 0; sweep < sweeps && bestCrossings > 0; sweep++) {
    const forward = sweep % 2 === 0;
    for (let step = 1; step < layers.length; step++) {
      const i = forward ? step : layers.length - 1 - step;
      const neighbours = forward ? up : down;
      const key = new Map(layers[i].map(slot => {
        const list = neighbours.get(slot.id) ?? [];
        return [slot.id, list.length ? list.reduce((sum, other) => sum + position.get(other)!, 0) / list.length : position.get(slot.id)!];
      }));
      layers[i].sort((a, b) => key.get(a.id)! - key.get(b.id)! || position.get(a.id)! - position.get(b.id)!);
      reindex(layers[i]);
    }
    transpose();
    const crossings = countCrossings();
    if (crossings < bestCrossings) { bestCrossings = crossings; best = layers.map(list => list.map(slot => slot.id)); }
  }
  const slotOf = new Map(layers.flat().map(slot => [slot.id, slot]));
  best.forEach((ids, i) => { layers[i] = ids.map(id => slotOf.get(id)!); reindex(layers[i]); });

  // Vertical placement: stack each layer, then move slots towards the median of their neighbours. The positions closest to
  // what was wanted that keep the order and spacing are an isotonic regression (pool adjacent violators), solved exactly.
  const y = new Map<string, number>();
  for (const list of layers) { let top = 0; for (const slot of list) { y.set(slot.id, top); top += slot.height + (slot.dummy ? 4 : nodeGap); } }
  const centre = (id: string) => y.get(id)! + slotOf.get(id)!.height / 2;
  const gapAfter = (slot: Slot, next: Slot) => slot.dummy && next.dummy ? 4 : nodeGap;
  const align = (list: Slot[], neighbours: Map<string, string[]>) => {
    if (!list.length) return;
    const offsets: number[] = [];
    let offset = 0;
    list.forEach((slot, i) => { offsets.push(offset); if (i + 1 < list.length) offset += slot.height + gapAfter(slot, list[i + 1]); });
    const targets = list.map((slot, i) => {
      const others = (neighbours.get(slot.id) ?? []).map(centre).sort((a, b) => a - b);
      const wanted = others.length ? (others.length % 2 ? others[(others.length - 1) / 2] : (others[others.length / 2 - 1] + others[others.length / 2]) / 2) - slot.height / 2 : y.get(slot.id)!;
      return wanted - offsets[i];
    });
    const blocks: { sum: number; count: number }[] = [];
    for (const target of targets) {
      blocks.push({ sum: target, count: 1 });
      while (blocks.length > 1 && blocks[blocks.length - 2].sum / blocks[blocks.length - 2].count > blocks[blocks.length - 1].sum / blocks[blocks.length - 1].count) {
        const last = blocks.pop()!;
        blocks[blocks.length - 1].sum += last.sum;
        blocks[blocks.length - 1].count += last.count;
      }
    }
    let i = 0;
    for (const block of blocks) for (let k = 0; k < block.count; k++, i++) y.set(list[i].id, block.sum / block.count + offsets[i]);
  };
  for (let pass = 0; pass < 8; pass++) {
    if (pass % 2 === 0) for (let i = 1; i < layers.length; i++) align(layers[i], up);
    else for (let i = layers.length - 2; i >= 0; i--) align(layers[i], down);
  }
  let top = Infinity;
  for (const value of y.values()) top = Math.min(top, value);
  if (Number.isFinite(top)) for (const [id, value] of y) y.set(id, Math.round((value - top) * 2) / 2);

  // Every edge is a chain of stops (its ends and its dummy slots). A hop between stops in adjacent layers turns once in the
  // channel between them; a hop inside one layer (fixed layering only) loops through the channel on its right.
  type Hop = { edge: string; channel: number; from: string; to: string; forward: 1 | -1 | 0; y1: number; y2: number; track: number };
  const stopsOf = new Map(directed.map(edge => [edge.id, [edge.from, ...chains.get(edge.id)!, edge.to]]));
  const ends = new Map<string, { edge: string; toward: number }[]>();
  const slotLayer = (id: string) => id.startsWith("\u0000") ? Number(id.slice(id.lastIndexOf("\u0000") + 1)) : layer.get(id)!;
  const hopSide = (from: string, to: string) => Math.sign(slotLayer(to) - slotLayer(from)) as 1 | -1 | 0;
  for (const edge of directed) {
    const stops = stopsOf.get(edge.id)!;
    const first = hopSide(stops[0], stops[1]), last = hopSide(stops[stops.length - 2], stops[stops.length - 1]);
    const outKey = `${edge.from}:${first >= 0 ? "right" : "left"}`, inKey = `${edge.to}:${last > 0 ? "left" : "right"}`;
    (ends.get(outKey) ?? ends.set(outKey, []).get(outKey)!).push({ edge: edge.id, toward: centre(stops[1]) });
    (ends.get(inKey) ?? ends.set(inKey, []).get(inKey)!).push({ edge: edge.id, toward: centre(stops[stops.length - 2]) });
  }
  const port = new Map<string, number>();
  for (const [key, list] of ends) {
    const node = key.slice(0, key.lastIndexOf(":"));
    const height = slotOf.get(node)!.height;
    list.sort((a, b) => a.toward - b.toward || a.edge.localeCompare(b.edge));
    const spread = Math.max(0, Math.min(height - 12, (list.length - 1) * 6));
    list.forEach((end, i) => port.set(`${end.edge}:${node}`, y.get(node)! + height / 2 + (list.length > 1 ? -spread / 2 + spread * i / (list.length - 1) : 0)));
  }
  const portY = (edge: string, node: string) => port.get(`${edge}:${node}`) ?? centre(node);
  const hopList = new Map<string, Hop[]>();
  const byChannel = new Map<number, Hop[]>();
  for (const edge of directed) {
    const stops = stopsOf.get(edge.id)!;
    const list: Hop[] = [];
    for (let i = 0; i + 1 < stops.length; i++) {
      const from = stops[i], to = stops[i + 1], forward = hopSide(from, to);
      const y1 = i === 0 ? portY(edge.id, from) : centre(from), y2 = i + 2 === stops.length ? portY(edge.id, to) : centre(to);
      const hop: Hop = { edge: edge.id, from, to, forward, channel: forward >= 0 ? slotLayer(from) : slotLayer(to), y1, y2, track: -1 };
      list.push(hop);
      (byChannel.get(hop.channel) ?? byChannel.set(hop.channel, []).get(hop.channel)!).push(hop);
    }
    hopList.set(edge.id, list);
  }
  // Tracks: per channel, rising and falling hops get separate groups (rising on the left). Within a group a hop that turns
  // earlier takes a track further out, which removes the crossings two overlapping spans would otherwise make; spans that do
  // not overlap share a track. A straight hop needs no track.
  const tracks = new Map<number, number>();
  const trackIndex = new Map<Hop, number>();
  for (const [channel, list] of byChannel) {
    let used = 0;
    for (const falling of [false, true]) {
      const group = list.filter(hop => (hop.forward === 0 || Math.abs(hop.y1 - hop.y2) >= 0.5) && (hop.y2 > hop.y1) === falling);
      // Falling hops: earliest start outermost (rightmost). Rising hops: lowest start outermost (leftmost of their group).
      group.sort((p, q) => (falling ? p.y1 - q.y1 : q.y1 - p.y1) || (falling ? q.y2 - p.y2 : p.y2 - q.y2) || p.edge.localeCompare(q.edge));
      const spans: [number, number][][] = [];
      for (const hop of group) {
        const low = Math.min(hop.y1, hop.y2), high = Math.max(hop.y1, hop.y2);
        let track = spans.findIndex(list => list.every(([a, b]) => b + 6 < low || high + 6 < a));
        if (track < 0) { track = spans.length; spans.push([]); }
        spans[track].push([low, high]);
        trackIndex.set(hop, track);
      }
      for (const hop of group) hop.track = falling ? used + spans.length - 1 - trackIndex.get(hop)! : used + trackIndex.get(hop)!;
      used += spans.length;
    }
    tracks.set(channel, used);
  }

  // Horizontal placement: layer columns as wide as their widest node; channels as wide as their tracks need.
  const layerWidth = layers.map(list => Math.max(0, ...list.map(slot => slot.width)));
  const channelWidth = (channel: number) => Math.max(layerGap, ((tracks.get(channel) ?? 0) + 1) * trackGap + 24);
  const left: number[] = [];
  let cursor = 0;
  for (let i = 0; i < layers.length; i++) { left.push(cursor); cursor += layerWidth[i] + channelWidth(i); }
  const placedX = new Map<string, number>();
  for (let i = 0; i < layers.length; i++) for (const slot of layers[i]) placedX.set(slot.id, left[i] + (layerWidth[i] - slot.width) / 2);
  // A node is left or entered at its own side; a dummy spans its whole column so the edge passes beside the nodes there.
  const exitX = (id: string, side: 1 | -1) => {
    const at = slotLayer(id);
    if (id.startsWith("\u0000")) return side > 0 ? left[at] + layerWidth[at] : left[at];
    return side > 0 ? placedX.get(id)! + slotOf.get(id)!.width : placedX.get(id)!;
  };
  const trackX = (hop: Hop) => {
    const n = tracks.get(hop.channel) ?? 0, width = channelWidth(hop.channel), start = left[hop.channel] + layerWidth[hop.channel];
    return hop.track < 0 || !n ? start + width / 2 : start + (width - (n - 1) * trackGap) / 2 + hop.track * trackGap;
  };

  const edgeRoutes = new Map<string, RoutedEdge>();
  const directedById = new Map(directed.map(edge => [edge.id, edge]));
  for (const original of valid) {
    const points: Point[] = [];
    const push = (x: number, value: number) => {
      const last = points[points.length - 1], before = points[points.length - 2];
      if (last && Math.abs(last.x - x) < 0.01 && Math.abs(last.y - value) < 0.01) return;
      // Drop collinear middle points so a straight run is one segment.
      if (last && before && ((Math.abs(before.x - last.x) < 0.01 && Math.abs(last.x - x) < 0.01) || (Math.abs(before.y - last.y) < 0.01 && Math.abs(last.y - value) < 0.01))) points.pop();
      points.push({ x, y: value });
    };
    for (const hop of hopList.get(directedById.get(original.id)!.id)!) {
      const outSide = hop.forward >= 0 ? 1 : -1, inSide = hop.forward > 0 ? -1 : 1;
      push(exitX(hop.from, outSide), hop.y1);
      const x = trackX(hop);
      push(x, hop.y1);
      push(x, hop.y2);
      push(exitX(hop.to, inSide), hop.y2);
    }
    const flip = reversed.has(original.id);
    edgeRoutes.set(original.id, { points: flip ? points.reverse() : points, reversed: flip || (layer.get(original.to)! < layer.get(original.from)!), cyclic: cyclic(original) });
  }

  // Shelf: nodes with no relationship in this graph, in input order, in a grid below the layered part.
  const placed = new Map<string, PlacedNode>();
  let height = 0;
  for (const node of connected) {
    const value = { x: placedX.get(node.id)!, y: y.get(node.id)!, width: node.width, height: node.height, layer: layer.get(node.id)!, shelved: false };
    placed.set(node.id, value);
    height = Math.max(height, value.y + value.height);
  }
  // Long edges run through dummy slots that can sit below every node; the shelf starts below the routes too.
  for (const route of edgeRoutes.values()) for (const point of route.points) height = Math.max(height, point.y);
  let width = connected.length ? cursor - channelWidth(layers.length - 1) : 0;
  let shelf: Layout["shelf"] = null;
  if (loose.length) {
    const cell = Math.max(...loose.map(node => node.width)) + nodeGap * 2;
    const rowHeight = Math.max(...loose.map(node => node.height)) + nodeGap;
    const columns = options.shelfColumns ?? Math.max(1, Math.min(loose.length, Math.max(Math.floor((width + nodeGap * 2) / cell), Math.ceil(Math.sqrt(loose.length * 2.2)))));
    const shelfTop = connected.length ? height + 48 : 0;
    shelf = { y: shelfTop, count: loose.length };
    loose.forEach((node, i) => {
      const value = { x: (i % columns) * cell, y: shelfTop + Math.floor(i / columns) * rowHeight, width: node.width, height: node.height, layer: -1, shelved: true };
      placed.set(node.id, value);
      height = Math.max(height, value.y + value.height);
      width = Math.max(width, value.x + value.width);
    });
  }
  return { nodes: placed, edges: edgeRoutes, width, height, layers: layerCount, crossings: bestCrossings, shelf, selfLoops };
}

/* ---------- Geometry checks, for tests and layout evaluation ---------- */

export interface Box { x: number; y: number; width: number; height: number }
type Segment = [Point, Point];

const segmentsOf = (points: Point[]) => points.slice(1).map((point, i) => [points[i], point] as Segment);

function segmentHitsBox([a, b]: Segment, box: Box, inset = 1) {
  const x1 = box.x + inset, x2 = box.x + box.width - inset, y1 = box.y + inset, y2 = box.y + box.height - inset;
  if (x2 <= x1 || y2 <= y1) return false;
  // Liang–Barsky clip: does the segment enter the box interior?
  let t0 = 0, t1 = 1;
  const dx = b.x - a.x, dy = b.y - a.y;
  for (const [p, q] of [[-dx, a.x - x1], [dx, x2 - a.x], [-dy, a.y - y1], [dy, y2 - a.y]] as const) {
    if (p === 0) { if (q < 0) return false; continue; }
    const r = q / p;
    if (p < 0) { if (r > t1) return false; if (r > t0) t0 = r; }
    else { if (r < t0) return false; if (r < t1) t1 = r; }
  }
  return t1 - t0 > 1e-6;
}

function segmentsCross([a, b]: Segment, [c, d]: Segment) {
  const cross = (o: Point, p: Point, q: Point) => (p.x - o.x) * (q.y - o.y) - (p.y - o.y) * (q.x - o.x);
  const d1 = cross(c, d, a), d2 = cross(c, d, b), d3 = cross(a, b, c), d4 = cross(a, b, d);
  return ((d1 > 1e-9 && d2 < -1e-9) || (d1 < -1e-9 && d2 > 1e-9)) && ((d3 > 1e-9 && d4 < -1e-9) || (d3 < -1e-9 && d4 > 1e-9));
}

/** Overlapping nodes, edges through nodes they do not connect, edge crossings, length and aspect. */
export function layoutQuality(nodes: Map<string, Box>, edges: { from: string; to: string; points: Point[] }[]) {
  const boxes = [...nodes];
  let overlaps = 0;
  for (let i = 0; i < boxes.length; i++) for (let j = i + 1; j < boxes.length; j++) {
    const [, p] = boxes[i], [, q] = boxes[j];
    if (p.x < q.x + q.width - 0.5 && q.x < p.x + p.width - 0.5 && p.y < q.y + q.height - 0.5 && q.y < p.y + p.height - 0.5) overlaps++;
  }
  let throughNodes = 0, length = 0, bends = 0;
  const segments = edges.map(edge => segmentsOf(edge.points));
  edges.forEach((edge, i) => {
    bends += Math.max(0, edge.points.length - 2);
    for (const segment of segments[i]) {
      length += Math.hypot(segment[1].x - segment[0].x, segment[1].y - segment[0].y);
      for (const [id, box] of boxes) if (id !== edge.from && id !== edge.to && segmentHitsBox(segment, box)) throughNodes++;
    }
  });
  let crossings = 0;
  for (let i = 0; i < segments.length; i++) for (let j = i + 1; j < segments.length; j++) {
    if (edges[i].from === edges[j].from || edges[i].to === edges[j].to || edges[i].from === edges[j].to || edges[i].to === edges[j].from) continue;
    for (const p of segments[i]) for (const q of segments[j]) if (segmentsCross(p, q)) crossings++;
  }
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const [, box] of boxes) { minX = Math.min(minX, box.x); minY = Math.min(minY, box.y); maxX = Math.max(maxX, box.x + box.width); maxY = Math.max(maxY, box.y + box.height); }
  const width = boxes.length ? maxX - minX : 0, height = boxes.length ? maxY - minY : 0;
  return { overlaps, throughNodes, crossings, length: Math.round(length), bends, width: Math.round(width), height: Math.round(height),
    aspect: height ? Math.round(width / height * 100) / 100 : 0 };
}
