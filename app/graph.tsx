"use client";

import { getBezierPath, Handle, Position, ReactFlow, useStoreApi } from "@xyflow/react";
import type { Edge, EdgeProps, Node, NodeChange, NodeProps, ReactFlowInstance, Viewport } from "@xyflow/react";
import "@xyflow/react/dist/style.css";
import { memo, startTransition, useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { CSSProperties, MouseEvent as ReactMouseEvent, PointerEvent as ReactPointerEvent } from "react";
import Link from "next/link";
import { ArrowLeft, ArrowRight, ArrowUpRight, BookOpen, Crosshair, Expand, FileCode2, Layers, Maximize, Minus, Plus, Search, Shrink, X } from "lucide-react";
import { useRouter } from "next/navigation";
import { kinds } from "../core/model.ts";
import type { Entity, Relationship } from "../core/model.ts";
import { NODE } from "../core/graph.ts";
import type { Box, Bundle, GroupSummary, GroupBox, Point } from "../core/graph.ts";
import { graphLevel, graphRoutes } from "../core/graph-geometry.ts";
import type { Route } from "../core/graph-geometry.ts";
import { graphTitleScope, stickyGraphTitle } from "../core/graph-titles.ts";
import type { TitleScope } from "../core/graph-titles.ts";
import { graphAreaPageSize, graphCells, graphDefaults, graphEdgeKey, graphMatches } from "../core/graph-delivery.ts";
import type { Cell, GraphConcept, GraphFilters, GraphFocus, GraphMapOverview, GraphPoint } from "../core/graph-delivery.ts";
import { EvidenceDialog, useEvidence, type Request } from "./evidence.tsx";
import { readGraph, useGraphRead, useGraphTiles } from "./graph-requests.ts";
import type { GraphRead } from "./graph-requests.ts";
import { Empty, hrefFor, KindIcon, kindUi, Status } from "./ui.tsx";

/* ---------- Detail levels ----------
 * Every area chooses its own level from how large it is on screen, so one view can mix them.
 * 0 Areas: the card summarises its concepts; bundled relationships connect cards.
 * 1 Structure: the card shows its sections (subsystems) and blocks (directories), labelled once they are big enough to read.
 * 2 Concepts: viewport-bounded labelled rows, with batched outlines.
 * 3 Details: labelled concepts and individual relationships.
 * A card shows structure once it is wide enough on screen; concepts and details depend on how large a concept itself is
 * (the card's scale times the camera zoom). Each boundary has a gap between its way in and its way out, so a zoom that rests
 * near it never flickers. */
const CARD_ENTER = 560;
const levelNames = ["Areas", "Structure", "Concepts", "Details"];
/**
 * Links between areas drawn on the map. Every link is a long stroke the GPU re-rasterizes while the camera moves, and a hundred
 * of them are a tangle, so the strongest few are drawn; selecting an area adds all of its own links, and its inspector lists every
 * connection. Two per area keeps small repositories complete.
 */
const linkBudget = (areas: number) => Math.min(30, Math.max(16, areas * 2));
const MAP_FIT = 2.5;
const VIEW_MARGIN = 0.22;

type Mode = { kind: "map" } | { kind: "focus"; id: string; hops: 1 | 2; direction: "both" | "in" | "out"; expanded: string[] }
  | { kind: "path"; from: string; to: string };
type Place = { mode: Mode; selected: string | null; filters: GraphFilters; areas: Record<string, boolean>; inspected?: Relationship; page: number; panel: "left" | "right" };
type ConceptData = { entity: GraphPoint; scale: number };
type Rows = { path: string; labels: { id: string; x: number; y: number; text: string }[] };
type AreaData = { group: GroupSummary; box: GroupBox; level: number; rows?: Rows; ready: boolean };
type EdgeData = { width: number; label: string; relationship?: Relationship; route: Route; marker: string };

/* ---------- Nodes and edges ---------- */

/** The face is drawn at the concept's natural size and scaled to the area's scale; the node box around it is already scaled. */
function shortRoute(name: string, limit: number) {
  const route = name.match(/^([A-Z]+ )?(\/\S+)$/);
  const segments = route?.[2].split("/").filter(Boolean);
  return route && segments && segments.length > 2 && name.length > limit
    ? `${route[1] ?? ""}…/${segments.slice(-2).join("/")}` : name;
}

const ConceptNode = memo(function ConceptNode({ data }: NodeProps<Node<ConceptData>>) {
  const { kind, name } = data.entity;
  const label = shortRoute(name, 20);
  return <>
    <Handle type="target" position={Position.Left} isConnectable={false} />
    <span className="concept-face" data-tip={label !== name || name.length > 13 ? name : undefined}
      style={{ "--concept-scale": data.scale, transform: `scale(${data.scale})` } as CSSProperties}>
      <span className="graph-label"><KindIcon kind={kind} size={14} /><span>{label}</span></span>
      <small className="concept-kind">{kindUi[kind].singular}</small>
    </span>
    <Handle type="source" position={Position.Right} isConnectable={false} />
  </>;
});

/** A custom property carrying a frame's width in map units, so CSS can fade it by its size on screen without React. */
const frameWidth = (width: number) => ({ "--w": width }) as CSSProperties;
const frameStyle = (frame: Box, area: Box, height = frame.height) => ({
  "--w": frame.width, "--h": height, left: frame.x - area.x, top: frame.y - area.y,
}) as CSSProperties;

function Distribution({ counts }: { counts: GroupSummary["counts"] }) {
  return <div className="area-bar" aria-hidden="true">{kinds.filter(kind => counts[kind]).map(kind =>
    <i key={kind} className={kind} style={{ flexGrow: counts[kind] }} />)}</div>;
}

/**
 * An area: a bounded card that holds its own structure. Level 0 summarises it; from level 1 its sections and blocks are
 * frames inside the card (named once big enough to read, fading in by their size on screen); level 2 adds concept
 * footprints. The frames stay mounted as detail increases, so only what is new is added.
 */
const AreaNode = memo(function AreaNode({ data }: NodeProps<Node<AreaData>>) {
  const rowId = useId();
  const { group, box, level, rows, ready } = data;
  const total = group.total;
  const framed = level >= 1;
  const summary = level === 1 || !ready;
  const parts = group.sections.length ? group.sections : group.subgroups;
  return <>
    <Handle type="target" position={Position.Left} isConnectable={false} />
    <svg className="area-frames" width={box.width} height={box.height} aria-hidden="true">
      <rect className="area-outline" width={box.width} height={box.height} />
      {framed && box.sections.map(section => <rect key={section.name} className="frame section" style={frameWidth(section.width)}
        x={section.x - box.x} y={section.y - box.y} width={section.width} height={section.height} />)}
      {framed && box.subgroups.length > 1 && box.subgroups.map((block, index) => (summary || block.total > 1) && <rect key={index} className="frame block" style={frameWidth(block.width)}
        x={block.x - box.x} y={block.y - box.y} width={block.width} height={block.height} />)}
      {rows && <>
        <path id={`${rowId}-faces`} className="graph-row-faces" d={rows.path} />
        <defs><clipPath id={`${rowId}-clip`}><use href={`#${rowId}-faces`} /></clipPath></defs>
        <g clipPath={`url(#${rowId}-clip)`}>
          <text className="graph-row-names" dominantBaseline="central" transform={`scale(${box.scale})`}
            style={{ "--row-scale": box.scale } as CSSProperties}>
            {rows.labels.map(label => <tspan key={label.id} x={label.x} y={label.y} dy="-.28em">{label.text}</tspan>)}
          </text>
        </g>
      </>}
    </svg>
    <div className="area-head" style={{ "--area-width": box.width, "--area-height": box.height } as CSSProperties}>
      <strong>{group.name}</strong><span>{total.toLocaleString()}</span>
      {group.basis === "knowledge" && <em>Product knowledge</em>}</div>
    {!framed && <div className="area-summary" style={{ "--area-height": box.height } as CSSProperties}>
      <Distribution counts={group.counts} />
      {total === 1 ? <p className="area-single-name">{box.subgroups[0]?.examples[0]}</p> :
      <>
      <p>{kinds.filter(kind => group.counts[kind]).map(kind => `${group.counts[kind].toLocaleString()} ${(group.counts[kind] === 1 ? kindUi[kind].singular : kindUi[kind].label).toLowerCase()}`).join(" · ")}</p>
      {group.sections.length > 1 ? <ul className="area-parts" aria-label="Subsystems">{group.sections.slice(0, 8).map(part => <li key={part.name}>
        <span>{part.name}</span><i style={{ "--share": part.total / group.sections[0].total } as CSSProperties} /><small>{part.total.toLocaleString()}</small></li>)}
        {group.sections.length > 8 && <li className="area-more">{group.sections.length - 8} more</li>}</ul>
        : parts.length > 1 && <p className="area-subs">{parts.slice(0, 4).map(part => part.name || "Other").join(", ")}{parts.length > 4 ? `, ${parts.length - 4} more` : ""}</p>}
      </>}
    </div>}
    {framed && box.sections.map(section => <div key={section.name} className="frame-label section" style={frameStyle(section, box, section.head)}>
      <div className="frame-heading"><strong>{section.name}</strong><small>{section.total.toLocaleString()}</small>
        <Distribution counts={section.counts} /></div>
      {summary && section.examples.length > 0 && <div className="section-examples">{section.examples.join(" · ")}
        {section.total > section.examples.length && ` · +${(section.total - section.examples.length).toLocaleString()}`}</div>}
    </div>)}
    {framed && box.subgroups.map((block, index) => (summary || block.head > 0) && <div key={index} className="frame-label block"
      style={frameStyle(block, box, summary ? block.height : block.head)}>
      <div className="frame-heading">
        {summary && <KindIcon kind={block.kind} size={12} />}
        {block.total === 1 ? <strong>{block.examples[0]}</strong> : <>
          {block.name && <strong>{block.name}</strong>}
          <small>{block.total.toLocaleString()}{!block.name && " concepts"}</small>
        </>}
      </div>
      {summary && block.total > 1 && <div className="block-summary">
        <Distribution counts={block.counts} />
        {block.examples.map(name => <span key={name}>{name}</span>)}
        {block.total > block.examples.length && <small>+{(block.total - block.examples.length).toLocaleString()} more</small>}
      </div>}
    </div>)}
    <Handle type="source" position={Position.Right} isConnectable={false} />
  </>;
});

const sidePosition = { left: Position.Left, right: Position.Right, top: Position.Top, bottom: Position.Bottom };

/**
 * The boundary port is the cubic's endpoint. The SVG marker shares its tangent, stroke scale and colour.
 */
const SemaEdge = memo(function SemaEdge({ data, source, target }: EdgeProps<Edge<EdgeData>>) {
  if (!data) return null;
  const { start, end } = data.route;
  const [path, labelX, labelY] = getBezierPath({
    sourceX: start.x, sourceY: start.y, sourcePosition: sidePosition[start.side],
    targetX: end.x, targetY: end.y, targetPosition: sidePosition[end.side],
  });
  const labelSpace = Math.max(Math.abs(end.x - start.x), Math.abs(end.y - start.y));
  return <>
    <path d={path} className="sema-path" markerEnd={`url(#${data.marker})`} data-source={source} data-target={target}
      style={{ "--sw": data.width } as CSSProperties} />
    {data.relationship && <path d={path} className="sema-edge-hit" />}
    {data.label && <text x={labelX} y={labelY} className="sema-edge-label" textAnchor="middle" dominantBaseline="middle"
      style={{ "--label-space": labelSpace, "--label-width": 20 + data.label.length * 7 } as CSSProperties}>{data.label}</text>}
  </>;
});

const nodeTypes = { concept: ConceptNode, area: AreaNode };
const edgeTypes = { sema: SemaEdge };
// Hoisted so React Flow does not see new values (and reconfigure panning or push store updates) on every render.
const panOnDrag = [0, 1];
const proOptions = { hideAttribution: true };
const ariaLabels = { "node.a11yDescription.default": "Press Enter or Space to select. Use the inspector to explore." };

/* ---------- Overview map ---------- */

const MiniMap = memo(function MiniMap({ bounds, boxes, selected, onJump }: { bounds: Box; boxes: GroupBox[]; selected: string | null; onJump: (point: Point) => void }) {
  const store = useStoreApi();
  const windowRect = useRef<SVGRectElement>(null);
  const root = useRef<SVGSVGElement>(null);
  const scale = Math.min(184 / Math.max(1, bounds.width), 120 / Math.max(1, bounds.height));
  useEffect(() => {
    const draw = ({ transform: [x, y, zoom], width, height }: ReturnType<typeof store.getState>) => {
      const rect = windowRect.current;
      if (!rect) return;
      rect.setAttribute("x", String((-x / zoom - bounds.x) * scale));
      rect.setAttribute("y", String((-y / zoom - bounds.y) * scale));
      rect.setAttribute("width", String(width / zoom * scale));
      rect.setAttribute("height", String(height / zoom * scale));
      // Nothing to navigate while the whole map is on screen, and the minimap would only cover a card.
      const whole = String(width / zoom >= bounds.width * 0.92 && height / zoom >= bounds.height * 0.92);
      if (root.current && root.current.dataset.whole !== whole) root.current.dataset.whole = whole;
    };
    draw(store.getState());
    return store.subscribe((state, before) => {
      if (state.transform !== before.transform || state.width !== before.width || state.height !== before.height) draw(state);
    });
  }, [store, scale, bounds.x, bounds.y, bounds.width, bounds.height]);
  const jump = (event: ReactPointerEvent<SVGSVGElement>) => {
    if (event.type === "pointermove" && event.buttons !== 1) return;
    const transform = event.currentTarget.getScreenCTM();
    if (!transform) return;
    const point = new DOMPoint(event.clientX, event.clientY).matrixTransform(transform.inverse());
    onJump({ x: bounds.x + point.x / scale, y: bounds.y + point.y / scale });
  };
  return <svg ref={root} className="graph-minimap" width={bounds.width * scale} height={bounds.height * scale} role="img" tabIndex={0}
    aria-label="Map overview. Drag or use arrow keys to pan."
    onKeyDown={event => {
      const offsets: Record<string, Point> = { ArrowLeft: { x: -1, y: 0 }, ArrowRight: { x: 1, y: 0 }, ArrowUp: { x: 0, y: -1 }, ArrowDown: { x: 0, y: 1 } };
      const shift = offsets[event.key];
      if (!shift) return;
      event.preventDefault(); event.stopPropagation();
      const { transform: [x, y, zoom], width, height } = store.getState();
      onJump({ x: (width / 2 - x + shift.x * 100) / zoom, y: (height / 2 - y + shift.y * 100) / zoom });
    }}
    onPointerDown={event => { event.currentTarget.setPointerCapture(event.pointerId); jump(event); }} onPointerMove={jump}>
    {boxes.map(box => <rect key={box.id} x={(box.x - bounds.x) * scale} y={(box.y - bounds.y) * scale} width={Math.max(2, box.width * scale)}
      height={Math.max(2, box.height * scale)} rx={1.5} className={box.id === selected ? "selected" : undefined} />)}
    <rect ref={windowRect} className="graph-minimap-view" />
  </svg>;
});

// Deep zoom is needed because a very large area is a bounded card: its concepts are small until the camera is far in.
const minZoom = 0.002, maxZoom = 32;
const clampZoom = (zoom: number) => Math.min(maxZoom, Math.max(minZoom, zoom));
const within = (point: Point, box: Box, scale = 1) => point.x >= box.x - NODE.width * scale && point.x <= box.x + box.width &&
  point.y >= box.y - NODE.height * scale && point.y <= box.y + box.height;
const meets = (a: Box, b: Box) => a.x <= b.x + b.width && a.x + a.width >= b.x && a.y <= b.y + b.height && a.y + a.height >= b.y;
const addMargin = (box: Box, by: number): Box => ({ x: box.x - box.width * by, y: box.y - box.height * by,
  width: box.width * (1 + by * 2), height: box.height * (1 + by * 2) });
const covers = (outer: Box, inner: Box) => inner.x >= outer.x && inner.y >= outer.y &&
  inner.x + inner.width <= outer.x + outer.width && inner.y + inner.height <= outer.y + outer.height;
const emptyCells: Cell[] = [];
const noPoints: GraphPoint[] = [];
const noLevels: readonly number[] = [];
/** `level` is the deepest level of any area; `levels` has one entry per overview box. */
type Geometry = { level: number; levels: readonly number[]; box: Box | null; cells: Cell[]; area?: string; section?: string };
const initialGeometry: Geometry = { level: 0, levels: noLevels, box: null, cells: emptyCells };

function pointBounds(points: GraphPoint[]): Box | undefined {
  if (!points.length) return;
  const left = Math.min(...points.map(point => point.x)), top = Math.min(...points.map(point => point.y));
  return { x: left, y: top, width: Math.max(...points.map(point => point.x)) - left + NODE.width,
    height: Math.max(...points.map(point => point.y)) - top + NODE.height };
}

function zoomAt(view: Viewport, anchor: Point, zoom: number): Viewport {
  const ratio = zoom / view.zoom;
  return { x: anchor.x - (anchor.x - view.x) * ratio, y: anchor.y - (anchor.y - view.y) * ratio, zoom };
}

function cameraSpace(element: HTMLElement, panel?: Place["panel"], size?: { width: number; height: number }): Box {
  const { width, height } = size ?? { width: element.clientWidth, height: element.clientHeight };
  if (!panel) return { x: 0, y: 0, width, height };
  if (width < 720) return { x: 0, y: panel === "left" ? height * 0.42 : 0, width, height: height * 0.58 };
  return { x: panel === "left" ? 348 : 0, y: 0, width: width - 348, height };
}

function makeNode(point: GraphPoint, selected: string | null, focus: string | undefined, scale: number): Node {
  return { id: point.id, type: "concept", position: { x: point.x, y: point.y }, width: NODE.width * scale, height: NODE.height * scale,
    data: { entity: point, scale } satisfies ConceptData, selected: point.id === selected, draggable: false,
    className: `sema-node concept ${point.kind}${point.id === selected ? " is-selected" : ""}${point.id === focus ? " is-focus" : ""}`,
    ariaLabel: `${kindUi[point.kind].singular}: ${point.name}` };
}

type LinkDraft = { key: object; id: string; source: string; target: string; label: string; cls: string; width: number; relationship?: Relationship };

/* Node and edge objects are reused while nothing they draw changes. React Flow then keeps the node's measured internals
 * (no handle re-measurement) and skips re-rendering it, so a camera window change only touches what entered or left the
 * view. Keys are the data objects themselves, which tiles, the overview and focus answers keep stable. */
const conceptNodes = new WeakMap<GraphPoint, { key: string; node: Node }>();
const areaNodes = new WeakMap<GroupBox, { key: string; group: GroupSummary; points?: GraphPoint[]; rows?: Rows; node: Node }>();
const linkEdges = new WeakMap<object, { key: string; edge: Edge }>();
const sameItems = <T,>(a?: readonly T[], b?: readonly T[]) =>
  a === b || (a !== undefined && b !== undefined && a.length === b.length && a.every((item, index) => item === b[index]));

function conceptNode(point: GraphPoint, selected: string | null, focus: string | undefined, scale: number): Node {
  const key = `${point.id === selected}:${point.id === focus}:${scale}`;
  const kept = conceptNodes.get(point);
  if (kept?.key === key) return kept.node;
  const node = makeNode(point, selected, focus, scale);
  conceptNodes.set(point, { key, node });
  return node;
}

// One compound outline path and one text element per area. Only visible, readable rows receive text runs.
function conceptRows(box: GroupBox, points: GraphPoint[]): Rows {
  const { scale } = box;
  const w = round(NODE.width * scale), h = round(NODE.height * scale);
  const r = round(5 * scale), straight = round(w - 2 * r), side = round(h - 2 * r);
  const corner = `q${r} 0 ${r} ${r}v${side}q0 ${r} -${r} ${r}`;
  const commands = `h${straight}${corner}h-${straight}q-${r} 0 -${r} -${r}v-${side}q0 -${r} ${r} -${r}z`;
  const paths: string[] = [];
  const labels = points.map(point => {
    const x = round(point.x - box.x), y = round(point.y - box.y);
    paths.push(`M${round(x + r)} ${y}${commands}`);
    const name = shortRoute(point.name, 13);
    let room = 12, text = "";
    for (const char of name) {
      room -= char.charCodeAt(0) <= 127 ? 1 : 2;
      if (room < 0) { text += "…"; break; }
      text += char;
    }
    return { id: point.id, x: round(x / scale + 10), y: round(y / scale + NODE.height / 2), text };
  });
  return { path: paths.join(""), labels };
}
const round = (value: number) => Math.round(value * 1000) / 1000;

function areaNode(box: GroupBox, group: GroupSummary, points: GraphPoint[] | undefined, level: number, selected: boolean, hasCards: boolean): Node {
  const drawn = level === 2 ? points : undefined;
  const ready = Boolean(drawn?.length || hasCards);
  const key = `${level}:${selected}:${ready}`;
  const kept = areaNodes.get(box);
  const unchanged = kept !== undefined && sameItems(kept.points, drawn);
  if (unchanged && kept.key === key && kept.group === group) return kept.node;
  const rows = unchanged ? kept.rows : drawn && conceptRows(box, drawn);
  const node: Node = { id: box.id, type: "area", position: { x: box.x, y: box.y }, width: box.width, height: box.height, draggable: false,
    data: { group, box, level, rows, ready } satisfies AreaData, selected,
    zIndex: level > 0 ? -1 : 0, className: `sema-area level-${level} ${group.basis}${group.total <= 3 ? " is-compact" : ""}${selected ? " is-selected" : ""}`,
    ariaLabel: `Area: ${group.name}, ${group.total} concepts` };
  areaNodes.set(box, { key, group, points: drawn, rows, node });
  return node;
}

function routeLinks(drafts: LinkDraft[], nodes: Node[], marker: string): Edge[] {
  const boxes = new Map(nodes.map(node => [node.id, { ...node.position, width: node.width!, height: node.height! }]));
  const routes = graphRoutes(drafts, boxes);
  return drafts.flatMap(({ key: identity, id, source, target, label, cls, width, relationship }) => {
    const route = routes.get(id);
    if (!route) return [];
    const key = JSON.stringify([id, source, target, cls, label, width, route, marker]);
    const kept = linkEdges.get(identity);
    if (kept?.key === key) return [kept.edge];
    const edge: Edge = { id, source, target, type: "sema", data: { label, width, route, marker, relationship } satisfies EdgeData,
      zIndex: relationship ? 0 : -2, className: `sema-edge ${cls}`, selectable: false, focusable: false, interactionWidth: 0 };
    linkEdges.set(identity, { key, edge });
    return [edge];
  });
}

type FlowHandlers = {
  select: (id: string | null, pointer?: Point) => void; emphasize: (id: string | null) => void; restore: () => void;
  edge: (id: string) => void; click: (event: ReactMouseEvent, node: Node) => void; open: (node: Node, event: ReactMouseEvent) => void;
};
type History = { entries: { key: number; place: Place; camera?: Viewport }[]; at: number };
type CameraIntent = { key: number; kind: "selection" | "focus" };
type SearchMatch = Pick<Entity, "id" | "name" | "kind"> & { path?: string | null };

function RelationshipDetails({ edge, endpoints, loading, error, onRetry, onReveal, onEvidence }: {
  edge: Relationship; endpoints?: { from: Entity; to: Entity } | null; loading: boolean; error?: string;
  onRetry: () => void; onReveal: (id: string) => void; onEvidence: (path: string, id: string, index: number) => void;
}) {
  return <div className="graph-inspector-body">
    <strong>{edge.label}</strong><p>{edge.origin === "manual" ? "Authored relationship" : "Observed relationship"}</p>
    {loading && <p role="status">Loading endpoints…</p>}
    {error && <button className="text-button" onClick={onRetry}>Retry relationship</button>}
    {endpoints && [endpoints.from, endpoints.to].map((entity, index) => <section key={entity.id + index} className="inspector-group">
      <h3>{index === 0 ? "From" : "To"}</h3><button className="inspector-link" onClick={() => onReveal(entity.id)}><KindIcon kind={entity.kind} size={13} /><span>{entity.name}</span></button>
      {index === 0 && edge.origin === "observed" && entity.sources.length > 0 && <>
        <h3>Source concept evidence</h3>{entity.sources.map((source, i) => <button key={`${source.path}:${i}`} className="inspector-link"
          onClick={() => onEvidence(source.path, entity.id, i)}><FileCode2 size={13} /><span>{source.path}</span><small>:{source.line}</small></button>)}
      </>}
    </section>)}
    {endpoints === null && <p role="status">This relationship is no longer in the graph.</p>}
  </div>;
}

export default function Graph({ workspace, initialFocus, overview, request }: {
  workspace: string; initialFocus?: string; overview: GraphMapOverview; request: Request;
}) {
  const router = useRouter();
  const refreshed = useRef<number | undefined>(undefined);
  const refresh = useCallback(() => {
    if (refreshed.current === overview.version) return;
    refreshed.current = overview.version;
    router.refresh();
  }, [overview.version, router]);
  const read = useCallback<GraphRead>((query, signal) => readGraph(request, workspace, overview.version, refresh)(query, signal),
    [request, workspace, overview.version, refresh]);
  const namespace = `${workspace}:${overview.version}`;
  const initial = (): History => ({ entries: [{ key: 0, place: {
    mode: initialFocus ? { kind: "focus", id: initialFocus, hops: 1, direction: "both", expanded: [] } : { kind: "map" },
    selected: initialFocus ?? null, filters: graphDefaults, areas: {}, page: 0, panel: "right",
  } }], at: 0 });
  const [trail, setTrail] = useState(initial);
  const trailRef = useRef(trail);
  const token = useId();
  const arrowMarker = `${token}-arrow`;
  const sequence = useRef(0);
  const intent = useRef<CameraIntent | null>(initialFocus ? { key: 0, kind: "focus" } : null);
  const instance = useRef<ReactFlowInstance<Node, Edge> | null>(null);
  const canvas = useRef<HTMLDivElement>(null);
  const moving = useRef(0);
  const updateFrame = useRef(0);
  const settle = useRef(0);
  const lastPose = useRef<Viewport>({ x: 0, y: 0, zoom: 1 });
  const geometry = useRef(initialGeometry);
  const titleBadge = useRef<HTMLDivElement>(null);
  const titleLocation = useRef<HTMLSpanElement>(null);
  const titleTotals = useRef<HTMLSpanElement>(null);
  const titleState = useRef<{ scope?: TitleScope; pinned: boolean }>({ pinned: false });
  const titleChrome = useRef<{ map: boolean; panel?: Place["panel"]; areas: Place["areas"] }>({ map: true, areas: {} });
  const size = useRef<{ width: number; height: number } | null>(null);
  const [viewport, setViewportWindow] = useState<Geometry>(initialGeometry);
  const [cameraReady, setCameraReady] = useState(false);
  const [query, setQuery] = useState("");
  const [search, setSearch] = useState<{ text: string; items: SearchMatch[]; error?: string }>();
  const [activeMatch, setActiveMatch] = useState(0);
  const [pathStart, setPathStart] = useState<string | null>(null);
  const searchInput = useRef<HTMLInputElement>(null);
  const evidence = useEvidence(request);
  const { key, place } = trail.entries[trail.at];
  const { mode, selected, filters, inspected, page, panel } = place;
  const groups = useMemo(() => new Map(overview.groups.map(group => [group.id, group])), [overview.groups]);
  const boxes = useMemo(() => new Map(overview.boxes.map(box => [box.id, box])), [overview.boxes]);
  const areaIndex = useMemo(() => new Map(overview.boxes.map((box, index) => [box.id, index])), [overview.boxes]);
  const group = selected ? groups.get(selected) : undefined;
  const selectedId = selected && !group ? selected : null;
  const focusRequest = useGraphRead<GraphFocus | null>(read, namespace, mode.kind === "focus"
    ? { ...mode, filters } : mode.kind === "path" ? { ...mode, filters } : null,
  mode.kind === "focus" ? mode.id : mode.kind === "path" ? `${mode.from}:${mode.to}` : "");
  const focus = focusRequest.data === undefined ? focusRequest.previous : focusRequest.data;
  const concept = useGraphRead<GraphConcept | null>(read, namespace, selectedId ? { kind: "concept", id: selectedId, filters } : null, selectedId ?? "");
  const conceptData = concept.data === undefined ? concept.previous : concept.data;
  const area = useGraphRead<{ total: number; members: GraphPoint[] } | null>(read, namespace,
    group ? { kind: "area", id: group.id, page, filter: filters.kind } : null, group?.id);
  const bundleData = useGraphRead<Bundle[]>(read, namespace, filters.kind !== "all" || filters.label !== null || filters.origin !== "all"
    ? { kind: "bundles", filters } : null);
  const bundles = bundleData.data ?? overview.bundles;
  const relationship = useGraphRead<{ from: Entity; to: Entity } | null>(read, namespace, inspected ? { kind: "relationship", edge: inspected } : null);
  const tiles = useGraphTiles(read, namespace, mode.kind === "map" || !focus ? viewport.cells : emptyCells);

  const updateTitles = useCallback((camera: Viewport, width: number, height: number, levels: readonly number[]) => {
    const element = canvas.current, badge = titleBadge.current, location = titleLocation.current, totals = titleTotals.current;
    if (!element || !badge || !location || !totals) return;
    const chrome = titleChrome.current, previous = titleState.current;
    const screen = chrome.panel ? cameraSpace(element, chrome.panel, { width, height }) : { x: 0, y: 0, width, height };
    const { x, y, zoom } = camera;
    const visible = { x: (screen.x - x) / zoom, y: (screen.y - y) / zoom, width: screen.width / zoom, height: screen.height / zoom };
    const levelOf = (box: GroupBox) => chrome.areas[box.id] === false ? 0 : levels[areaIndex.get(box.id)!] ?? 0;
    const scope = chrome.map ? graphTitleScope(overview.boxes, visible, zoom, previous.scope, box => levelOf(box) > 0) : undefined;
    if (scope !== previous.scope) {
      const parts = scope ? [...new Set([groups.get(scope.area.id)!.name, scope.section?.name, scope.block?.name].filter(Boolean))] : [];
      const label = parts.join(" / ");
      badge.firstElementChild!.textContent = parts.length > 1 ? `${parts.slice(0, -1).join(" / ")} /` : "";
      badge.lastElementChild!.textContent = parts.at(-1) ?? "";
      location.textContent = label;
      location.title = label;
    }
    if (location.hidden === Boolean(scope)) location.hidden = !scope;
    const showTotals = chrome.map && !scope;
    if (totals.hidden === showTotals) totals.hidden = !showTotals;
    const pin = scope && stickyGraphTitle(scope, visible, zoom, previous.pinned && previous.scope?.area === scope.area, levelOf(scope.area));
    if (pin) {
      const transform = `translate(${Math.round(pin.x * zoom + x)}px, ${Math.round(pin.y * zoom + y)}px)`;
      const maxWidth = `${Math.floor(pin.width * zoom)}px`;
      if (badge.style.transform !== transform) badge.style.transform = transform;
      if (badge.style.maxWidth !== maxWidth) badge.style.maxWidth = maxWidth;
    }
    if (badge.hidden === Boolean(pin)) badge.hidden = !pin;
    if (scope !== previous.scope || Boolean(pin) !== previous.pinned) titleState.current = { scope, pinned: Boolean(pin) };
  }, [areaIndex, groups, overview.boxes]);

  const updateViewport = useCallback((camera: Viewport) => {
    const element = canvas.current;
    if (!element) return;
    const textZoom = String(2 ** (Math.round(Math.log2(camera.zoom) * 5) / 5));
    if (element.style.getPropertyValue("--zoom") !== textZoom) element.style.setProperty("--zoom", textZoom);
    const distant = String(camera.zoom < 0.028);
    if (element.dataset.distant !== distant) element.dataset.distant = distant;
    // Kept by the resize observer: reading clientWidth after React Flow writes the transform forces a style pass per frame.
    const { width, height } = size.current ??= { width: element.clientWidth, height: element.clientHeight };
    const visible: Box = { x: -camera.x / camera.zoom, y: -camera.y / camera.zoom, width: width / camera.zoom, height: height / camera.zoom };
    const old = geometry.current;
    // Each visible area picks its level from its own size on screen; areas out of view rest at the summary.
    const boxes = overview.boxes;
    let deepest = 0, changed = old.levels.length !== boxes.length;
    let area: string | undefined, section: string | undefined;
    const centre = { x: visible.x + visible.width / 2, y: visible.y + visible.height / 2, width: 0, height: 0 };
    const wide = Math.min(CARD_ENTER, width * 0.8);
    const tall = Math.max(1, Math.min(460, height * 0.78));
    const levels = boxes.map((box, index) => {
      const shownWidth = box.width * camera.zoom, shownHeight = box.height * camera.zoom;
      const structureSpan = shownWidth >= 160 ? Math.max(shownWidth, shownHeight * wide / tall) : shownWidth;
      const level = meets(box, visible) ? graphLevel(old.levels[index] ?? 0, structureSpan, box.scale * camera.zoom,
        (groups.get(box.id)?.total ?? Infinity) <= 3, wide) : 0;
      if (level > 0 && meets(box, centre)) {
        area = box.id;
        section = box.sections.find(frame => meets(frame, centre))?.name;
      }
      if (level !== old.levels[index]) changed = true;
      if (level > deepest) deepest = level;
      return level;
    });
    updateTitles(camera, width, height, levels);
    const detailed = deepest >= 2;
    const sameWindow = detailed ? old.box && covers(old.box, visible) && old.box.width < visible.width * 2 : !old.box;
    if (!changed && sameWindow && area === old.area && section === old.section) return;
    if (!changed && sameWindow) {
      const next = { ...old, area, section };
      geometry.current = next;
      startTransition(() => setViewportWindow(next));
      return;
    }
    const box = detailed ? addMargin(visible, VIEW_MARGIN) : null;
    const next: Geometry = { level: deepest, levels: changed ? levels : old.levels, box, cells: box ? graphCells(box, boxes, index => levels[index] >= 2) : emptyCells, area, section };
    geometry.current = next;
    startTransition(() => setViewportWindow(next));
  }, [groups, overview.boxes, updateTitles]);

  useLayoutEffect(() => {
    titleChrome.current = { map: mode.kind === "map", panel: selected || inspected ? panel : undefined, areas: place.areas };
    if (instance.current && size.current) updateTitles(instance.current.getViewport(), size.current.width, size.current.height, geometry.current.levels);
  }, [mode.kind, selected, inspected, panel, place.areas, updateTitles]);

  /**
   * Promotes the viewport to its own compositor layer while the camera only translates. Without it, every pan frame
   * invalidates and re-rasterizes the tiles under the moving content on the GPU, which dominated drag cost (see
   * GRAPH-PERFORMANCE.md). Chrome fixes the raster scale of a promoted layer, so a zoom change drops the hint at once and a
   * short quiet period drops it after motion, and the browser rasterizes sharp content at the resting scale.
   */
  const trackMotion = useCallback((camera: Viewport) => {
    const element = canvas.current;
    if (!element) return;
    const last = lastPose.current;
    lastPose.current = camera;
    if (last.x === camera.x && last.y === camera.y && last.zoom === camera.zoom) return;
    window.clearTimeout(settle.current);
    if (last.zoom !== camera.zoom) { delete element.dataset.panning; return; }
    if (element.dataset.panning !== "true") element.dataset.panning = "true";
    settle.current = window.setTimeout(() => { delete element.dataset.panning; }, 160);
  }, []);

  const interrupt = useCallback(() => { cancelAnimationFrame(moving.current); moving.current = 0; intent.current = null; }, []);
  const setCamera = useCallback((target: Viewport, animate = true) => {
    const flow = instance.current;
    if (!flow) return;
    interrupt();
    const apply = (pose: Viewport) => { void flow.setViewport(pose); trackMotion(pose); updateViewport(pose); };
    if (!animate || window.matchMedia("(prefers-reduced-motion: reduce)").matches) { apply(target); return; }
    const before = flow.getViewport();
    if (before.zoom === target.zoom && Math.abs(before.x - target.x) + Math.abs(before.y - target.y) < 2) return;
    const started = performance.now();
    const tick = (now: number) => {
      const progress = Math.min(1, (now - started) / 200), smooth = 1 - (1 - progress) ** 3;
      apply({ x: before.x + (target.x - before.x) * smooth, y: before.y + (target.y - before.y) * smooth,
        zoom: before.zoom * (target.zoom / before.zoom) ** smooth });
      moving.current = progress < 1 ? requestAnimationFrame(tick) : 0;
    };
    moving.current = requestAnimationFrame(tick);
  }, [interrupt, trackMotion, updateViewport]);

  /** `cap` limits how far a small box is magnified; the map allows more, so a single area opens at a readable size. */
  const fit = useCallback((box: Box, animate = true, panel?: Place["panel"], cap = 1) => {
    const el = canvas.current;
    if (!el) return;
    const { x, y, width, height } = cameraSpace(el, panel);
    const zoom = clampZoom(Math.min((width - 36) / Math.max(1, box.width), (height - 36) / Math.max(1, box.height), cap));
    setCamera({ x: x + width / 2 - (box.x + box.width / 2) * zoom, y: y + height / 2 - (box.y + box.height / 2) * zoom, zoom }, animate);
  }, [setCamera]);

  const centre = useCallback((point: Point, zoom: number, avoidPanel = false, animate = true) => {
    const el = canvas.current;
    if (!el) return;
    const { width, height } = cameraSpace(el, avoidPanel ? "right" : undefined);
    setCamera({ x: width / 2 - point.x * zoom, y: height / 2 - point.y * zoom, zoom }, animate);
  }, [setCamera]);

  const publishTrail = useCallback((next: History) => { trailRef.current = next; setTrail(next); }, []);
  const replace = useCallback((patch: Partial<Place>) => {
    const current = trailRef.current;
    const entries = [...current.entries], entry = entries[current.at];
    entries[current.at] = { ...entry, place: { ...entry.place, ...patch } };
    publishTrail({ entries, at: current.at });
  }, [publishTrail]);

  const go = useCallback((patch: Partial<Place>, camera?: CameraIntent["kind"]) => {
    interrupt();
    const current = trailRef.current;
    const entries = current.entries.slice(0, current.at + 1), previous = entries[current.at];
    entries[current.at] = { ...previous, camera: instance.current?.getViewport() ?? previous.camera };
    const key = ++sequence.current;
    entries.push({ key, place: { ...previous.place, inspected: undefined, page: 0, ...patch } });
    if (camera) intent.current = { key, kind: camera };
    window.history.pushState({ ...window.history.state, semaGraph: { token, key } }, "");
    const visible = entries.slice(-50);
    publishTrail({ entries: visible, at: visible.length - 1 });
  }, [interrupt, publishTrail, token]);

  useEffect(() => {
    window.history.replaceState({ ...window.history.state, semaGraph: { token, key: 0 } }, "");
    const restore = (event: PopStateEvent) => {
      const next = event.state?.semaGraph;
      if (next?.token !== token) return;
      const current = trailRef.current;
      const at = current.entries.findIndex(entry => entry.key === next.key);
      if (at < 0) return;
      const entries = [...current.entries];
      entries[current.at] = { ...entries[current.at], camera: instance.current?.getViewport() };
      interrupt();
      if (entries[at].camera) setCamera(entries[at].camera!, false);
      publishTrail({ entries, at });
    };
    window.addEventListener("popstate", restore);
    return () => { window.removeEventListener("popstate", restore); cancelAnimationFrame(moving.current); cancelAnimationFrame(updateFrame.current); window.clearTimeout(settle.current); };
  }, [token, interrupt, publishTrail, setCamera]);

  const travel = useCallback((step: number) => {
    const current = trailRef.current;
    if (current.entries[current.at + step]) window.history.go(step);
  }, []);
  const returnToMap = () => {
    const index = trail.entries.slice(0, trail.at).findLastIndex(entry => entry.place.mode.kind === "map");
    if (index >= 0) travel(index - trail.at);
    else { go({ mode: { kind: "map" }, areas: {} }); fit(overview.bounds, true, undefined, MAP_FIT); }
  };

  useEffect(() => {
    const action = intent.current;
    if (!cameraReady || !instance.current || action?.key !== key) return;
    if (action.kind === "focus" && focusRequest.data) {
      const bounds = pointBounds(focusRequest.data.points);
      if (bounds) fit(bounds, true, "right");
    }
    if (action.kind === "selection" && concept.data) {
      // A concept in a large area is small until the camera is deep: bring it to the size at which it shows its name.
      const point = concept.data.point, scale = boxes.get(point.area)?.scale ?? 1;
      centre({ x: point.x + NODE.width * scale / 2, y: point.y + NODE.height * scale / 2 }, Math.min(maxZoom, Math.max(0.78 / scale, instance.current.getZoom())), true);
    }
  }, [key, focusRequest.data, concept.data, centre, fit, cameraReady, boxes]);

  useEffect(() => {
    const el = canvas.current;
    if (!el) return;
    let wheelFrame = 0;
    let pending: Viewport | null = null;
    let rect: DOMRect | null = null;
    const wheel = (event: WheelEvent) => {
      if (!instance.current || !(event.target instanceof Element) || event.target.closest(".graph-inspector, .graph-zoom, .graph-minimap")) return;
      event.preventDefault(); event.stopPropagation(); interrupt();
      rect ??= el.getBoundingClientRect();
      const pose = pending ?? instance.current.getViewport();
      const factor = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? el.clientHeight : 1;
      const trackpad = event.deltaMode === 0 && (event.deltaX !== 0 || Math.abs(event.deltaY) < 45);
      if (trackpad && !event.ctrlKey && !event.metaKey) pending = { ...pose, x: pose.x - event.deltaX, y: pose.y - event.deltaY };
      else {
        const change = Math.max(-0.32, Math.min(0.32, -event.deltaY * factor * (event.ctrlKey ? 0.004 : 0.0015)));
        pending = zoomAt(pose, { x: event.clientX - rect.left, y: event.clientY - rect.top }, clampZoom(pose.zoom * Math.exp(change)));
      }
      if (!wheelFrame) wheelFrame = requestAnimationFrame(() => {
        wheelFrame = 0;
        rect = null;
        if (pending) setCamera(pending, false);
        pending = null;
      });
    };
    const resize = new ResizeObserver(entries => {
      const box = entries[entries.length - 1]?.contentRect;
      if (box) size.current = { width: box.width, height: box.height };
      if (instance.current) updateViewport(instance.current.getViewport());
    });
    resize.observe(el);
    el.addEventListener("wheel", wheel, { passive: false, capture: true });
    return () => { resize.disconnect(); el.removeEventListener("wheel", wheel, true); cancelAnimationFrame(wheelFrame); };
  }, [interrupt, setCamera, updateViewport]);

  const needle = query.trim().slice(0, 200);
  useEffect(() => {
    if (!needle) return;
    const controller = new AbortController();
    const timer = setTimeout(() => request<SearchMatch[]>({ action: "knowledge-find", workspace, query: needle }, controller.signal).then(items => {
      if (!controller.signal.aborted) setSearch({ text: needle, items });
    }).catch(error => { if (!controller.signal.aborted) setSearch({ text: needle, items: [], error: (error as Error).message }); }), 145);
    return () => { controller.abort(); clearTimeout(timer); };
  }, [needle, workspace, request]);
  const results = search?.text === needle && needle ? search.items : [];

  const reveal = useCallback((id: string) => {
    if (pathStart) {
      go({ mode: { kind: "path", from: pathStart, to: id }, selected: pathStart, panel: "right" }, "focus");
      setPathStart(null);
    } else {
      const next = focus?.points.find(point => point.id === id);
      if (next && mode.kind !== "map") { replace({ selected: id, inspected: undefined }); }
      else go({ mode: { kind: "map" }, selected: id, filters: { ...filters, kind: "all" }, panel: "right" }, "selection");
    }
    setQuery(""); setActiveMatch(0);
  }, [pathStart, go, focus?.points, mode.kind, replace, filters]);

  /** Frames the area's card, or one of its frames, in the space the inspector leaves free. */
  const exploreArea = (id: string, target?: Box) => {
    const box = boxes.get(id);
    if (!box) return;
    go({ mode: { kind: "map" }, selected: id, areas: { ...place.areas, [id]: true }, panel: "right" });
    const el = canvas.current;
    if (!el) return;
    const frame = target ?? box;
    const { width, height } = cameraSpace(el, "right");
    const zoom = Math.min(maxZoom, (width - 44) / frame.width, (height - 44) / frame.height);
    centre({ x: frame.x + frame.width / 2, y: frame.y + frame.height / 2 }, zoom, true);
  };
  /** Double-clicking inside an area zooms to the innermost section or block under the pointer that the view does not already fill. */
  const exploreWithin = (node: Node, event: ReactMouseEvent) => {
    const box = boxes.get(node.id);
    if (!box || !instance.current || (viewport.levels[areaIndex.get(node.id) ?? -1] ?? 0) < 1) { exploreArea(node.id); return; }
    const at = instance.current.screenToFlowPosition({ x: event.clientX, y: event.clientY });
    const inside = (frame: Box) => at.x >= frame.x && at.x <= frame.x + frame.width && at.y >= frame.y && at.y <= frame.y + frame.height;
    const view = (canvas.current?.clientWidth ?? 0) / instance.current.getZoom();
    const frames: Box[] = [...box.sections, ...box.subgroups.filter(block => block.name)].filter(inside).sort((a, b) => a.width * a.height - b.width * b.height);
    const next = frames.find(frame => frame.width * 1.15 < view);
    if (next) exploreArea(node.id, next); else exploreArea(node.id);
  };

  const openFocus = (id: string) => go({ mode: { kind: "focus", id, hops: 1, direction: "both", expanded: [] }, selected: id, panel: "right" }, "focus");
  const updateFilters = (patch: Partial<GraphFilters>) => replace({ filters: { ...filters, ...patch }, page: 0 });
  const onSelect = (id: string | null, pointer?: Point) => {
    const box = canvas.current?.getBoundingClientRect();
    const point = pointer ? undefined : points.find(candidate => candidate.id === id);
    const position = pointer ?? (point && instance.current?.flowToScreenPosition(point));
    const farSide = box && position && (box.width < 720 ? position.y - box.top > box.height * 0.57 : position.x - box.left > box.width * 0.63);
    replace({ selected: id, inspected: undefined, page: 0, panel: farSide ? "left" : "right" });
  };

  const tilePoints = useMemo(() => tiles.tiles.flatMap(tile => tile.points), [tiles.tiles]);
  const points = mode.kind === "map" ? tilePoints : focus?.points ?? noPoints;
  const { levels, box: renderBox } = viewport;
  const view = useMemo(() => {
    const links = new Map<string, Relationship>();
    const nodes: Node[] = [], edges: LinkDraft[] = [];
    const focusMode = mode.kind !== "map" && Boolean(focus);
    const isVisible = (point: GraphPoint) => filters.kind === "all" || point.kind === filters.kind;
    const addLink = (edge: Relationship, source = edge.from, target = edge.to) => {
      const id = graphEdgeKey(edge);
      if (links.has(id)) return;
      links.set(id, edge);
      edges.push({ key: edge, id, source, target, label: edge.label, width: 1.25, relationship: edge,
        cls: `${edge.origin}${source !== edge.from || target !== edge.to ? " mixed" : ""}${mode.kind === "path" ? " is-path" : ""}${inspected && id === graphEdgeKey(inspected) ? " is-inspected" : ""}` });
    };
    if (focusMode && focus) {
      for (const point of focus.points) nodes.push(conceptNode(point, selected, mode.kind === "focus" ? mode.id : undefined, 1));
      const context = focus.edges.filter(edge => edge.from === selected || edge.to === selected);
      for (const edge of context.concat(focus.edges)) if (edges.length < 320) addLink(edge);
      return { nodes, edges: routeLinks(edges, nodes, arrowMarker), links, footprints: noPoints };
    }
    const levelOf = (index: number) => levels[index] ?? 0;
    const byArea = new Map<string, GraphPoint[]>();
    const detailed: GraphPoint[] = [], medium: GraphPoint[] = [];
    if (renderBox) for (const point of tilePoints) {
      const index = areaIndex.get(point.area);
      const level = index === undefined || place.areas[point.area] === false ? 0 : levelOf(index);
      if (level < 2 || !isVisible(point) || !within(point, renderBox, overview.boxes[index!].scale)) continue;
      (level === 3 ? detailed : medium).push(point);
    }
    const center = renderBox && { x: renderBox.x + renderBox.width / 2, y: renderBox.y + renderBox.height / 2 };
    const distance = (point: GraphPoint) => center ? (point.x - center.x) ** 2 + (point.y - center.y) ** 2 : 0;
    if (medium.length > 480) medium.sort((a, b) => distance(a) - distance(b));
    const footprints = medium.slice(0, 480);
    for (const point of footprints) {
      const group = byArea.get(point.area);
      if (group) group.push(point); else byArea.set(point.area, [point]);
    }
    if (detailed.length > 260) detailed.sort((a, b) => Number(b.id === selected) - Number(a.id === selected) || distance(a) - distance(b));
    const cards = detailed.slice(0, 260);
    const drawn = new Set(cards.map(point => point.id)), detailAreas = new Set(cards.map(point => point.area));
    for (const point of cards) nodes.push(conceptNode(point, selected, undefined, overview.boxes[areaIndex.get(point.area)!].scale));

    overview.boxes.forEach((box, index) => nodes.push(areaNode(box, groups.get(box.id)!, byArea.get(box.id),
      place.areas[box.id] === false ? 0 : levelOf(index), selected === box.id, detailAreas.has(box.id))));
    if (drawn.size) {
      const window = renderBox && addMargin(renderBox, -VIEW_MARGIN / (1 + 2 * VIEW_MARGIN));
      if (conceptData && drawn.has(conceptData.point.id)) for (const { edge, other } of [...conceptData.outgoing, ...conceptData.incoming]) {
        const index = areaIndex.get(other.area);
        const endpoint = drawn.has(other.id) ? other.id :
          index !== undefined && window && other.area !== conceptData.point.area && meets(overview.boxes[index], window) &&
          (levelOf(index) < 3 || place.areas[other.area] === false) ? other.area : null;
        if (endpoint) addLink(edge, edge.from === other.id ? endpoint : edge.from, edge.to === other.id ? endpoint : edge.to);
      }
      for (const tile of tiles.tiles) for (const edge of tile.edges) {
        if (edges.length >= 320) break;
        if (drawn.has(edge.from) && drawn.has(edge.to) && graphMatches(edge, filters)) addLink(edge);
      }
    }
    const budget = linkBudget(overview.groups.length);
    for (const item of bundles.filter((item, index) => index < budget || item.from === selected || item.to === selected)) {
      edges.push({ key: item, id: `bundle:${item.from}>${item.to}`, source: item.from, target: item.to,
        label: String(item.count), cls: `bundle${item.authored === item.count ? " manual" : ""}`, width: 1.15 + Math.min(1.2, Math.log2(item.count + 1) * 0.18) });
    }
    return { nodes, edges: routeLinks(edges, nodes, arrowMarker), links, footprints };
  }, [tiles.tiles, tilePoints, levels, renderBox, place.areas, focus, mode, selected, filters, inspected, overview.boxes, overview.groups.length, areaIndex, groups, bundles, conceptData, arrowMarker]);

  const emphasized = useCallback((id: string | null) => {
    const root = canvas.current;
    if (!root) return;
    for (const element of root.querySelectorAll(".is-lit")) element.classList.remove("is-lit", "lit-in", "lit-out");
    root.classList.toggle("has-emphasis", Boolean(id));
    if (!id) return;
    const lit = new Set([id]);
    for (const edge of view.edges) {
      if (edge.source !== id && edge.target !== id) continue;
      lit.add(edge.source === id ? edge.target : edge.source);
      root.querySelector(`.react-flow__edge[data-id="${CSS.escape(edge.id)}"]`)?.classList.add("is-lit", edge.source === id ? "lit-out" : "lit-in");
    }
    for (const other of lit) root.querySelector(`.react-flow__node[data-id="${CSS.escape(other)}"]`)?.classList.add("is-lit");
  }, [view.edges]);
  useEffect(() => { emphasized(selectedId); }, [emphasized, selectedId]);

  const zoomBy = useCallback((ratio: number) => {
    const el = canvas.current, flow = instance.current;
    if (!el || !flow) return;
    const camera = flow.getViewport();
    setCamera(zoomAt(camera, { x: el.clientWidth / 2, y: el.clientHeight / 2 }, clampZoom(camera.zoom * ratio)));
  }, [setCamera]);
  const jump = useCallback((point: Point) => centre(point, instance.current?.getZoom() ?? 1, false, false), [centre]);
  const fitCurrent = useCallback(() => fit(mode.kind === "map" ? overview.bounds : pointBounds(focus?.points ?? noPoints) ?? overview.bounds,
    true, selected || inspected ? panel : undefined, mode.kind === "map" ? MAP_FIT : 1), [fit, mode.kind, focus?.points, overview.bounds, selected, inspected, panel]);
  /* React Flow pushes changed handler props into its store and re-renders every node and edge wrapper. These stay stable
   * and call the latest closures, so ordinary graph renders (tile answers, search, inspector) leave the canvas alone. */
  const handlers = useRef<FlowHandlers | null>(null);
  useLayoutEffect(() => {
    handlers.current = {
      select: onSelect,
      emphasize: emphasized,
      restore: () => emphasized(selectedId),
      edge: id => { const related = view.links.get(id); if (related) replace({ inspected: related, panel: "right" }); },
      click: (event, node) => {
        const target = { x: event.clientX, y: event.clientY };
        if (node.type === "area" && (node.data as AreaData).level === 2 && instance.current) {
          const at = instance.current.screenToFlowPosition(target);
          const point = view.footprints.find(point => {
            const scale = boxes.get(point.area)?.scale ?? 1;
            return point.area === node.id && at.x >= point.x && at.x <= point.x + NODE.width * scale && at.y >= point.y && at.y <= point.y + NODE.height * scale;
          });
          if (point) { onSelect(point.id, target); return; }
        }
        onSelect(node.id, target);
      },
      open: (node, event) => node.type === "area" ? exploreWithin(node, event) : openFocus(node.id),
    };
  });
  const onNodesChange = useCallback((changes: NodeChange[]) => {
    const change = changes.find(change => change.type === "select" && change.selected);
    if (change?.type === "select") handlers.current?.select(change.id);
  }, []);
  const onPaneClick = useCallback(() => handlers.current?.select(null), []);
  const onNodeMouseEnter = useCallback((_: ReactMouseEvent, node: Node) => handlers.current?.emphasize(node.id), []);
  const onNodeMouseLeave = useCallback(() => handlers.current?.restore(), []);
  const onEdgeClick = useCallback((_: ReactMouseEvent, edge: Edge) => handlers.current?.edge(edge.id), []);
  const onNodeClick = useCallback((event: ReactMouseEvent, node: Node) => handlers.current?.click(event, node), []);
  const onNodeDoubleClick = useCallback((event: ReactMouseEvent, node: Node) => handlers.current?.open(node, event), []);
  const onMove = useCallback((_: unknown, pose: Viewport) => {
    trackMotion(pose);
    cancelAnimationFrame(updateFrame.current);
    updateFrame.current = requestAnimationFrame(() => updateViewport(pose));
  }, [trackMotion, updateViewport]);

  useEffect(() => {
    const keys = (event: KeyboardEvent) => {
      const target = event.target;
      if (event.metaKey || event.ctrlKey || event.altKey || document.querySelector("dialog[open]") ||
        (target instanceof HTMLElement && (target.isContentEditable || target.matches("input,textarea,select")))) return;
      if (event.key === "[" || event.key === "]") { event.preventDefault(); travel(event.key === "[" ? -1 : 1); }
      if (event.key === "Escape") { setPathStart(null); replace({ inspected: undefined, selected: trailRef.current.entries[trailRef.current.at].place.inspected
        ? trailRef.current.entries[trailRef.current.at].place.selected : null }); }
      if (!(target instanceof Element) || (target !== document.body && !canvas.current?.closest(".graph-frame")?.contains(target))) return;
      if (event.key === "0") { event.preventDefault(); fitCurrent(); }
      if (["+", "=", "-"].includes(event.key)) { event.preventDefault(); zoomBy(event.key === "-" ? 1 / 1.35 : 1.35); }
    };
    window.addEventListener("keydown", keys);
    return () => window.removeEventListener("keydown", keys);
  }, [travel, replace, fitCurrent, zoomBy]);

  if (!overview.concepts) return <div className="graph-frame"><h1 className="sr-only">Product graph</h1>
    <Empty title="No graph to display">Create knowledge or import a repository to map its relationships.</Empty></div>;

  const counts = overview.groups.reduce((counts, group) => {
    for (const kind of kinds) counts[kind] += group.counts[kind];
    return counts;
  }, { feature: 0, system: 0, requirement: 0, decision: 0 });
  const load = mode.kind === "map" ? tiles : focusRequest;
  const mapLevel = viewport.area ? viewport.levels[areaIndex.get(viewport.area) ?? -1] ?? viewport.level : viewport.level;
  const focusName = mode.kind === "focus" ? focus?.points.find(point => point.id === mode.id)?.name : undefined;
  const close = () => replace(inspected ? { inspected: undefined } : { selected: null, inspected: undefined });

  return <div className="graph-frame">
    <h1 className="sr-only">Product graph</h1>
    <div className="graph-toolbar">
      <div className="graph-history">
        <button className="icon-button" aria-label="Back" aria-keyshortcuts="[" data-tip="Back [" disabled={trail.at === 0} onClick={() => travel(-1)}><ArrowLeft size={15} /></button>
        <button className="icon-button" aria-label="Forward" aria-keyshortcuts="]" data-tip="Forward ]" disabled={trail.at === trail.entries.length - 1} onClick={() => travel(1)}><ArrowRight size={15} /></button>
      </div>
      <div className="filters" aria-label="Show kind">
        {(["all", ...kinds] as const).map(kind => <button key={kind} aria-pressed={filters.kind === kind} disabled={kind !== "all" && !counts[kind]}
          onClick={() => updateFilters({ kind })}>{kind === "all" ? "All" : <><KindIcon kind={kind} size={12} />{kindUi[kind].label}</>}
          <span>{(kind === "all" ? overview.concepts : counts[kind]).toLocaleString()}</span></button>)}
      </div>
      <div className="graph-controls">
        {mode.kind === "focus" && <>
          <div className="filters" aria-label="Distance">{([1, 2] as const).map(hops => <button key={hops} aria-pressed={mode.hops === hops}
            onClick={() => replace({ mode: { ...mode, hops } })}>{hops} {hops === 1 ? "hop" : "hops"}</button>)}</div>
          <select aria-label="Relationship direction" value={mode.direction} onChange={event => replace({ mode: { ...mode, direction: event.target.value as typeof mode.direction } })}>
            <option value="both">Both directions</option><option value="in">Pointing here</option><option value="out">From here</option></select>
        </>}
        <select aria-label="Relationship type" value={filters.label === null ? "" : `label:${filters.label}`} onChange={event => updateFilters({ label: event.target.value ? event.target.value.slice(6) : null })}>
          <option value="">All relationship types</option>{overview.labels.map(label => <option key={label} value={`label:${label}`}>{label}</option>)}</select>
        <select aria-label="Relationship origin" value={filters.origin} onChange={event => updateFilters({ origin: event.target.value as GraphFilters["origin"] })}>
          <option value="all">All links</option><option value="observed">Observed</option><option value="manual">Authored</option></select>
        <div className="graph-find">
          <label className="filter-input"><Search size={13} /><input ref={searchInput} role="combobox" aria-label={pathStart ? "Find a dependency path target" : "Find a concept"}
            aria-controls={results.length ? "graph-results" : undefined} aria-expanded={Boolean(results.length)} aria-autocomplete="list"
            aria-activedescendant={results[activeMatch] ? `graph-result-${activeMatch}` : undefined}
            placeholder={pathStart ? "Find a path target" : `Find in ${overview.concepts.toLocaleString()} concepts`} maxLength={200} value={query}
            onChange={event => { setQuery(event.target.value); setActiveMatch(0); }} onKeyDown={event => {
              if (event.key === "Enter" && results[activeMatch]) { event.preventDefault(); reveal(results[activeMatch].id); }
              if (event.key === "Escape") { setQuery(""); setPathStart(null); }
              if (results.length && (event.key === "ArrowDown" || event.key === "ArrowUp")) {
                event.preventDefault(); setActiveMatch(index => (index + (event.key === "ArrowDown" ? 1 : -1) + results.length) % results.length);
              }
            }} /></label>
          {results.length > 0 && <div id="graph-results" className="graph-found" role="listbox" aria-label="Matching concepts">{results.map((item, index) =>
            <button key={item.id} id={`graph-result-${index}`} role="option" aria-selected={activeMatch === index} onClick={() => reveal(item.id)}>
              <KindIcon kind={item.kind} size={13} /><span>{item.name}</span>{item.path && <small>{item.path.split("/").slice(0, -1).join("/")}</small>}</button>)}</div>}
          {needle && search?.text === needle && !results.length && <div className="graph-found graph-search-status" role="status">{search.error ?? "No matching concepts"}</div>}
        </div>
      </div>
    </div>
    {(mode.kind !== "map" || pathStart) && <div className="graph-focusbar"><Crosshair size={13} />
      {pathStart ? <span>Choose the destination in search.</span>
        : mode.kind === "path" ? <span>{focus?.points.length ? `Dependency path · ${focus.total} ${focus.total === 1 ? "link" : "links"}` : focusRequest.loading ? "Finding dependency path…"
          : focus?.truncated ? "No path found within the search limit" : "No dependency path with these filters"}</span>
        : <span>{focusName ? <>{mode.kind === "focus" && mode.hops === 2 ? "Two hops" : "Neighbourhood"} of <strong>{focusName}</strong> · {focus?.total.toLocaleString()} connected
          {focus?.truncated && <> · Showing nearest matches</>}</> : focusRequest.loading ? "Opening neighbourhood…" : "Concept unavailable"}</span>}
      {pathStart ? <button className="text-button" onClick={() => { setQuery(""); setPathStart(null); }}>Cancel</button>
        : <button className="text-button" onClick={returnToMap}>Return to map</button>}</div>}
    <div className={`graph-canvas level-${viewport.level}`} ref={canvas} onPointerDownCapture={interrupt} onTouchStartCapture={interrupt}>
      <div ref={titleBadge} className="graph-sticky-title" aria-hidden="true" hidden><span /><strong /></div>
      <svg className="graph-definitions" width="0" height="0" aria-hidden="true"><defs>
        <marker id={arrowMarker} viewBox="0 0 8 8" refX="8" refY="4" orient="auto" markerUnits="strokeWidth" markerWidth="6" markerHeight="6" overflow="visible">
          <path d="M0 0 8 4 0 8Z" fill="context-stroke" />
        </marker>
      </defs></svg>
      <ReactFlow nodes={view.nodes} edges={view.edges} nodeTypes={nodeTypes} edgeTypes={edgeTypes} nodesDraggable={false} nodesConnectable={false}
        edgesFocusable={false} elevateNodesOnSelect={false} elevateEdgesOnSelect={false} deleteKeyCode={null} zoomOnDoubleClick={false} zoomOnScroll={false}
        zoomOnPinch minZoom={minZoom} maxZoom={maxZoom} panOnDrag={panOnDrag} paneClickDistance={5} proOptions={proOptions}
        onNodesChange={onNodesChange} onPaneClick={onPaneClick} aria-label="Knowledge relationships graph"
        onInit={flow => {
          instance.current = flow;
          const pending = intent.current;
          fit(overview.bounds, false, undefined, MAP_FIT);
          intent.current = pending;
          setCameraReady(true);
        }}
        onMove={onMove} onNodeMouseEnter={onNodeMouseEnter} onNodeMouseLeave={onNodeMouseLeave} onEdgeClick={onEdgeClick}
        onNodeClick={onNodeClick} onNodeDoubleClick={onNodeDoubleClick} ariaLabelConfig={ariaLabels}>
        {mode.kind === "map" && <MiniMap bounds={overview.bounds} boxes={overview.boxes} selected={group?.id ?? conceptData?.point.area ?? null} onJump={jump} />}
      </ReactFlow>
      <div className="graph-zoom" aria-label="Camera controls">
        <button className="icon-button" aria-label="Zoom in" aria-keyshortcuts="+ =" data-tip="Zoom in +" data-tip-side="right" onClick={() => zoomBy(1.35)}><Plus size={14} /></button>
        <button className="icon-button" aria-label="Zoom out" aria-keyshortcuts="-" data-tip="Zoom out −" data-tip-side="right" onClick={() => zoomBy(1 / 1.35)}><Minus size={14} /></button>
        <button className="icon-button" aria-label="Fit view" aria-keyshortcuts="0" data-tip="Fit view 0" data-tip-side="right" onClick={fitCurrent}><Maximize size={13} /></button>
      </div>
      {(load.error || load.loading || bundleData.loading || bundleData.error) && <div className="graph-loading" role="status">
        {load.error ? <span>{load.error} <button className="text-button" onClick={load.retry}>Retry</button></span>
          : (load.loading || bundleData.loading) && <span>{bundleData.loading ? "Updating relationship filters…" : "Loading more detail…"}</span>}
        {bundleData.error && <span>{bundleData.error} <button className="text-button" onClick={bundleData.retry}>Retry filters</button></span>}
      </div>}
      {(selected || inspected) && <aside className={`graph-inspector panel-${panel}`} aria-label={inspected ? "Selected relationship" : group ? "Selected area" : "Selected concept"}>
        <div className="graph-inspector-head"><span className="concept-kicker">
          {inspected ? "Relationship" : group ? <><Layers size={14} />Area</> : conceptData ? <><KindIcon kind={conceptData.entity.kind} size={14} />{kindUi[conceptData.entity.kind].singular}</> : "Concept"}</span>
          {!group && !inspected && conceptData && <Status value={conceptData.entity.verification} />}
          <button className="icon-button graph-close" aria-label="Clear selection" data-tip="Clear selection" onClick={close}><X size={14} /></button>
        </div>
        {inspected ? <RelationshipDetails edge={inspected} endpoints={relationship.data} loading={relationship.loading} error={relationship.error}
          onRetry={relationship.retry} onReveal={reveal} onEvidence={(path, id, index) => { void evidence.open(path, workspace, id, index); }} /> : group ? <>
          <div className="graph-inspector-body"><strong>{group.name}</strong><p>{group.evidence}</p>
            {area.loading && <p role="status">Loading area concepts…</p>}
            {area.error && <button className="text-button" onClick={area.retry}>Retry area</button>}
            {area.data && <section className="inspector-group inspector-reach">
              <h3>Concepts <span>{area.data.total.toLocaleString()}</span></h3>
              {area.data.members.map(point => <button className="inspector-link" key={point.id} onClick={() => reveal(point.id)}>
                <KindIcon kind={point.kind} size={13} /><span>{point.name}</span></button>)}
              {!area.data.total && <p className="inspector-none">No concepts with this filter</p>}
              {area.data.total > graphAreaPageSize && <div className="graph-area-pages">
                <button className="icon-button" aria-label="Previous area page" data-tip="Previous page" disabled={page === 0} onClick={() => replace({ page: page - 1 })}><ArrowLeft size={14} /></button>
                <small>{page + 1} / {Math.ceil(area.data.total / graphAreaPageSize)}</small>
                <button className="icon-button" aria-label="Next area page" data-tip="Next page" disabled={(page + 1) * graphAreaPageSize >= area.data.total} onClick={() => replace({ page: page + 1 })}><ArrowRight size={14} /></button>
              </div>}
            </section>}
            {(["out", "in"] as const).map(direction => {
              const linked = bundles.filter(link => (direction === "out" ? link.from : link.to) === group.id);
              if (!linked.length) return null;
              return <section key={direction} className={`inspector-group inspector-reach ${direction}`}><h3><i aria-hidden="true" />{direction === "out" ? "Depends on" : "Used by"}</h3>
                {linked.slice(0, 12).map(item => {
                  const other = groups.get(direction === "out" ? item.to : item.from)!;
                  return <button key={other.id} className="inspector-link" onClick={() => go({ selected: other.id })}
                    onPointerEnter={() => emphasized(other.id)} onPointerLeave={() => emphasized(group.id)}><Layers size={13} /><span>{other.name}</span><small>{item.count}</small></button>;
                })}</section>;
            })}
          </div>
          <div className="graph-inspector-actions"><button className="button" onClick={() => exploreArea(group.id)}><Crosshair size={13} />Explore area</button>
            {((viewport.levels[areaIndex.get(group.id) ?? -1] ?? 0) > 0 || place.areas[group.id] === false) && <button className="button" onClick={() => replace({ areas: { ...place.areas, [group.id]: place.areas[group.id] === false } })}>
              {place.areas[group.id] === false ? <><Expand size={13} />Expand</> : <><Shrink size={13} />Collapse</>}</button>}</div>
        </> : conceptData ? <>
          <div className="graph-inspector-body"><strong>{conceptData.entity.name}</strong><small className="inspector-where">{groups.get(conceptData.point.area)?.name}</small>
            {conceptData.entity.observed && <p>{conceptData.entity.observed}</p>}
            <div className="inspector-sources">{conceptData.entity.sources.map((source, index) => <button key={`${source.path}:${index}`} className="inspector-link"
              onClick={() => void evidence.open(source.path, workspace, conceptData.entity.id, index)}><FileCode2 size={13} /><span>{source.path}</span><small>:{source.line}</small></button>)}</div>
            <div className="inspector-reach">{([{ direction: "out", name: "Points to", list: conceptData.outgoing, count: conceptData.outgoingCount },
              { direction: "in", name: "Pointed at by", list: conceptData.incoming, count: conceptData.incomingCount }]).map(side => <section key={side.direction} className={`inspector-group ${side.direction}`}>
                <h3><i aria-hidden="true" />{side.name} <span>{side.count.toLocaleString()}</span></h3>
                {side.list.map(({ edge, other }) => <div className="graph-relation-row" key={graphEdgeKey(edge)}>
                  <button className="inspector-link" onClick={() => reveal(other.id)} onPointerEnter={() => emphasized(other.id)} onPointerLeave={() => emphasized(selectedId)}>
                    <KindIcon kind={other.kind} size={13} /><span>{other.name}</span></button>
                  <button className="text-button graph-relation-type" aria-label={`Inspect ${edge.origin === "manual" ? "authored" : "observed"} ${edge.label} relationship with ${other.name}`}
                    onClick={() => replace({ inspected: edge })}>{edge.label}</button>
                </div>)}
                {!side.count && <p className="inspector-none">None</p>}
                {side.count > side.list.length && <button className="inspector-more" onClick={() => openFocus(conceptData.entity.id)}>Explore {side.count - side.list.length} more in the neighbourhood</button>}
              </section>)}</div>
          </div>
          <div className="graph-inspector-actions">
            {mode.kind === "focus" && mode.id !== conceptData.entity.id && focus?.points.some(point => point.id === conceptData.entity.id) &&
              <button className="button" disabled={mode.expanded.length >= 5 && !mode.expanded.includes(conceptData.entity.id)} onClick={() => {
                const id = conceptData.entity.id;
                replace({ mode: { ...mode, expanded: mode.expanded.includes(id) ? mode.expanded.filter(item => item !== id) : [...mode.expanded, id] } });
              }}>{mode.expanded.includes(conceptData.entity.id) ? <><Shrink size={13} />Collapse links</> : <><Expand size={13} />Expand links</>}</button>}
            {(mode.kind !== "focus" || mode.id !== conceptData.entity.id) && <button className="button" onClick={() => openFocus(conceptData.entity.id)}><Crosshair size={13} />Neighbourhood</button>}
            <button className="button" onClick={() => { setPathStart(conceptData.entity.id); searchInput.current?.focus(); }}>Find path</button>
            <Link className="button" href={hrefFor(workspace, "overview", conceptData.entity.id)}><BookOpen size={13} />Read</Link>
            <Link className="icon-button" href={hrefFor(workspace, conceptData.entity.kind, conceptData.entity.id)} aria-label="Open full record" data-tip="Full record"><ArrowUpRight size={14} /></Link>
          </div>
        </> : <p role="status">{concept.error ?? (concept.loading ? "Loading concept…" : "Concept unavailable")}
          {concept.error && <button className="text-button" onClick={concept.retry}>Retry concept</button>}</p>}
      </aside>}
    </div>
    <div className="graph-caption">
      <span className="graph-level">{mode.kind === "focus" ? "Neighbourhood" : mode.kind === "path" ? "Path" : levelNames[mapLevel]}</span>
      <span ref={titleLocation} className="graph-location" aria-label="Map location" hidden />
      <span ref={titleTotals} hidden={mode.kind !== "map"}>{overview.groups.length} areas · {overview.concepts.toLocaleString()} concepts · {overview.relationships.toLocaleString()} relationships</span>
      {mode.kind === "map" && !viewport.level && bundles.length > linkBudget(overview.groups.length) && <span>{linkBudget(overview.groups.length)} strongest links shown · select an area for all of its links</span>}
      <span className="graph-legend"><i className="legend-edge out" />Points to</span>
      <span className="graph-legend"><i className="legend-edge in" />Pointed at by</span>
      <span className="graph-legend"><i className="legend-line manual" />Authored</span>
      <span className="graph-hint">{mode.kind === "map" ? "Drag to pan · wheel to zoom · double-click to explore" : "Select a link to inspect its direction and evidence"}</span>
    </div>
    {evidence.evidence && <EvidenceDialog evidence={evidence.evidence} onClose={evidence.close} />}
  </div>;
}
