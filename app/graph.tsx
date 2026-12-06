"use client";

/**
 * Architecture explorer. One bounded scope at a time (Project → area → section → group → concept), laid out on the server
 * and drawn here as DOM nodes over one SVG edge layer, under a camera that only writes a transform. Four perspectives share
 * the selection, history and inspector: Systems (the scope hierarchy), Dependencies (a concept's multi-hop neighbourhood),
 * Behavior (static behaviour paths from code intelligence) and Impact (mapped change impact). Grouping and layout are
 * presentation only; nothing here writes knowledge.
 */
import { memo, useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { CSSProperties, KeyboardEvent as ReactKeyboardEvent, PointerEvent as ReactPointerEvent } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { ArrowLeft, ArrowRight, ArrowUpRight, BadgeCheck, BookOpen, ChevronLeft, ChevronRight, CircleDot, FileCode2, Filter, GitBranch,
  Layers, Maximize, Minimize, Minus, PanelRightClose, PanelRightOpen, Plus, RefreshCw, Route, Scan, Search, Workflow, X } from "lucide-react";
import { kinds } from "../core/model.ts";
import type { Entity, Kind, Relationship } from "../core/model.ts";
import { graphDefaults, graphEdgeKey } from "../core/graph-delivery.ts";
import type { GraphConcept, GraphFilters, GraphMapOverview } from "../core/graph-delivery.ts";
import type { FocusView, ScopeEdge, ScopeNode, ScopeView } from "../core/graph-scope.ts";
import { EvidenceDialog, useEvidence, type Request } from "./evidence.tsx";
import { readGraph, useGraphRead } from "./graph-requests.ts";
import type { GraphRead } from "./graph-requests.ts";
import { Problem } from "./loading-ui.tsx";
import { Empty, hrefFor, KindIcon, kindUi, Status } from "./ui.tsx";

type Perspective = "systems" | "dependencies" | "behavior" | "impact";
type Selection = { type: "node"; id: string } | { type: "edge"; from: string; to: string; relationship?: Relationship } | null;
type Place = {
  perspective: Perspective; scope: string; page: number; focus: string | null; hops: 1 | 2 | 3; direction: "in" | "out" | "both";
  path: { from: string; to: string } | null; selected: Selection; filters: GraphFilters; reveal?: string;
};
type Camera = { x: number; y: number; zoom: number };
type Entry = { key: number; place: Place; camera?: Camera };
type History = { entries: Entry[]; at: number };
type Box = { x: number; y: number; width: number; height: number };
type SearchMatch = Pick<Entity, "id" | "name" | "kind" | "verification"> & { path?: string | null };
type Between = { total: number; offset: number; items: (Relationship & { source: Ref; target: Ref })[] };
type Ref = { id: string; name: string; kind: Kind; path?: string; verification: Entity["verification"] };
export type InitialGraph = GraphMapOverview & { scope?: ScopeView | null };

const perspectives: { id: Perspective; label: string; icon: typeof Layers; key: string }[] = [
  { id: "systems", label: "Systems", icon: Layers, key: "1" },
  { id: "dependencies", label: "Dependencies", icon: GitBranch, key: "2" },
  { id: "behavior", label: "Behavior", icon: Workflow, key: "3" },
  { id: "impact", label: "Impact", icon: Scan, key: "4" },
];
const typeNames: Record<ScopeNode["type"], string> = { area: "Area", section: "Section", block: "Group", concept: "Concept", external: "Outside this scope" };
const scopeNames: Record<ScopeView["type"], string> = { project: "Project", area: "Area", section: "Section", block: "Group" };
const MAX_ZOOM = 2.5;
/** Below this zoom 13px names render under 8px. */
const READABLE_ZOOM = 0.68;
const INSPECTOR_MIN = 280, INSPECTOR_MAX = 560;
const reducedMotion = () => typeof window !== "undefined" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
const plural = (count: number, one: string, many = `${one}s`) => `${count.toLocaleString()} ${count === 1 ? one : many}`;
const edgeKey = (from: string, to: string) => `${from}\u0000${to}`;

/* ---------- Geometry helpers ---------- */

/** An orthogonal polyline with rounded corners. */
function routePath(points: { x: number; y: number }[], radius = 6) {
  if (points.length < 2) return "";
  let d = `M${points[0].x} ${points[0].y}`;
  for (let i = 1; i < points.length - 1; i++) {
    const prev = points[i - 1], at = points[i], next = points[i + 1];
    const inLength = Math.hypot(at.x - prev.x, at.y - prev.y), outLength = Math.hypot(next.x - at.x, next.y - at.y);
    const r = Math.min(radius, inLength / 2, outLength / 2);
    if (r < 0.5) { d += `L${at.x} ${at.y}`; continue; }
    const ax = at.x - (at.x - prev.x) / inLength * r, ay = at.y - (at.y - prev.y) / inLength * r;
    const bx = at.x + (next.x - at.x) / outLength * r, by = at.y + (next.y - at.y) / outLength * r;
    d += `L${ax} ${ay}Q${at.x} ${at.y} ${bx} ${by}`;
  }
  const last = points[points.length - 1];
  return `${d}L${last.x} ${last.y}`;
}

function midpoint(points: { x: number; y: number }[]) {
  let total = 0;
  for (let i = 1; i < points.length; i++) total += Math.hypot(points[i].x - points[i - 1].x, points[i].y - points[i - 1].y);
  let left = total / 2;
  for (let i = 1; i < points.length; i++) {
    const length = Math.hypot(points[i].x - points[i - 1].x, points[i].y - points[i - 1].y);
    if (left <= length) { const t = length ? left / length : 0; return { x: points[i - 1].x + (points[i].x - points[i - 1].x) * t, y: points[i - 1].y + (points[i].y - points[i - 1].y) * t }; }
    left -= length;
  }
  return points[0];
}

const bounds = (nodes: Box[]): Box | null => {
  if (!nodes.length) return null;
  const x = Math.min(...nodes.map(node => node.x)), y = Math.min(...nodes.map(node => node.y));
  return { x, y, width: Math.max(...nodes.map(node => node.x + node.width)) - x, height: Math.max(...nodes.map(node => node.y + node.height)) - y };
};

/** The node nearest to all others: where a view too large to read at fit opens, so the most of it is in sight. */
function medoid(nodes: ScopeNode[]) {
  let best: ScopeNode | undefined, score = Infinity;
  const centre = (node: Box) => ({ x: node.x + node.width / 2, y: node.y + node.height / 2 });
  for (const node of nodes) {
    const a = centre(node);
    let total = 0;
    for (const other of nodes) { const b = centre(other); total += Math.hypot(a.x - b.x, a.y - b.y); }
    if (total < score) { score = total; best = node; }
  }
  return best;
}

/* ---------- Nodes ---------- */

function Distribution({ counts }: { counts: Record<Kind, number> }) {
  return <span className="x-bar" aria-hidden="true">{kinds.filter(kind => counts[kind]).map(kind => <i key={kind} className={kind} style={{ flexGrow: counts[kind] }} />)}</span>;
}

const describeCounts = (counts: Record<Kind, number>) => kinds.filter(kind => counts[kind])
  .map(kind => `${counts[kind].toLocaleString()} ${(counts[kind] === 1 ? kindUi[kind].singular : kindUi[kind].label).toLowerCase()}`).join(" · ");

function nodeLabel(node: ScopeNode) {
  if (node.type === "concept") return `${kindUi[node.kind!].singular}: ${node.name}${node.verification === "verified" ? ", approved" : node.verification === "inferred" ? ", inferred" : ""}${node.path ? `, ${node.path}` : ""}`;
  if (node.type === "external") return `${typeNames.external}: ${node.name}, ${node.outbound} out, ${node.inbound} in`;
  return `${typeNames[node.type]}: ${node.name}, ${plural(node.total ?? 0, "concept")}. Press Enter to open.`;
}

const NodeView = memo(function NodeView({ node, state, focus, onClick, onDoubleClick }: {
  node: ScopeNode; state: "selected" | "related" | "dim" | "rest"; focus: boolean;
  onClick: (id: string) => void; onDoubleClick: (id: string) => void;
}) {
  const style = { left: node.x, top: node.y, width: node.width, height: node.height } as CSSProperties;
  const className = `x-node ${node.type}${node.kind ? ` ${node.kind}` : ""}${node.verification ? ` v-${node.verification}` : ""} is-${state}${focus ? " is-focus" : ""}`;
  return <button type="button" className={className} style={style} data-id={node.id} aria-label={nodeLabel(node)} aria-pressed={state === "selected"}
    data-tip={node.name.length > 26 ? node.name : undefined} onClick={() => onClick(node.id)} onDoubleClick={() => onDoubleClick(node.id)}>
    {node.type === "concept" ? <>
      <span className="x-title"><KindIcon kind={node.kind!} size={13} /><span className="x-name">{node.name}</span>
        {node.verification === "verified" && <BadgeCheck className="x-approved" size={13} aria-hidden="true" />}
        {node.cyclic && <RefreshCw className="x-cycle" size={11} aria-hidden="true" />}</span>
      <span className="x-meta">{node.path ?? kindUi[node.kind!].singular}</span>
    </> : node.type === "external" ? <>
      <span className="x-title"><ArrowUpRight size={13} aria-hidden="true" /><span className="x-name">{node.name}</span></span>
      <span className="x-meta">Outside · {node.outbound > 0 && `${node.outbound.toLocaleString()} out`}{node.outbound > 0 && node.inbound > 0 && " · "}{node.inbound > 0 && `${node.inbound.toLocaleString()} in`}</span>
    </> : <>
      <span className="x-title"><Layers size={13} aria-hidden="true" /><span className="x-name">{node.name}</span>
        {node.cyclic && <RefreshCw className="x-cycle" size={11} aria-hidden="true" />}<span className="x-total">{(node.total ?? 0).toLocaleString()}</span></span>
      <span className="x-meta">{typeNames[node.type]} · {describeCounts(node.counts!)}</span>
      <Distribution counts={node.counts!} />
    </>}
  </button>;
});

/* ---------- Edges ---------- */

function edgeState(edge: ScopeEdge, selection: Selection, hover: string | null) {
  const anchor = hover ?? (selection?.type === "node" ? selection.id : null);
  if (selection?.type === "edge") return selection.from === edge.from && selection.to === edge.to ? "selected" : "dim";
  if (!anchor) return "rest";
  if (edge.from === anchor) return "out";
  if (edge.to === anchor) return "in";
  return "dim";
}

const EdgeLayer = memo(function EdgeLayer({ edges, width, height, selection, hover, marker, onSelect }: {
  edges: ScopeEdge[]; width: number; height: number; selection: Selection; hover: string | null; marker: string;
  onSelect: (edge: ScopeEdge) => void;
}) {
  // Routes only change with the view; selection and hover only change classes.
  const shapes = useMemo(() => edges.map(edge => ({ d: routePath(edge.points), mid: edge.count > 1 ? midpoint(edge.points) : null,
    weight: Math.min(3.2, 1 + Math.log2(edge.count) * 0.45) })), [edges]);
  return <svg className="x-edges" width={Math.max(1, width + 40)} height={Math.max(1, height + 40)} aria-hidden="true">
    <defs>
      <marker id={marker} viewBox="0 0 8 8" refX="7.5" refY="4" orient="auto" markerUnits="userSpaceOnUse" markerWidth="8" markerHeight="8">
        <path d="M0 0 8 4 0 8Z" fill="context-stroke" />
      </marker>
      <marker id={`${marker}-cycle`} viewBox="0 0 6 6" refX="3" refY="3" markerUnits="userSpaceOnUse" markerWidth="6" markerHeight="6">
        <circle cx="3" cy="3" r="2.4" fill="none" stroke="context-stroke" strokeWidth="1.2" />
      </marker>
    </defs>
    {edges.map((edge, index) => {
      const state = edgeState(edge, selection, hover);
      const { d, weight, mid } = shapes[index];
      const authoredOnly = edge.authored > 0 && edge.observed === 0;
      return <g key={edge.id} data-from={edge.from} data-to={edge.to} className={`x-edge is-${state}${authoredOnly ? " authored" : ""}${edge.cyclic ? " cyclic" : ""}`}>
        <path className="x-edge-line" d={d} style={{ strokeWidth: weight } as CSSProperties} markerEnd={`url(#${marker})`} markerStart={edge.cyclic ? `url(#${marker}-cycle)` : undefined} />
        <path className="x-edge-hit" d={d} onClick={() => onSelect(edge)} />
        {mid && <text className="x-edge-count" x={mid.x} y={mid.y - 5} textAnchor="middle">{edge.count.toLocaleString()}</text>}
      </g>;
    })}
  </svg>;
});

/* ---------- Camera ---------- */

/**
 * The camera is plain imperative state outside React: gestures write a transform on the world element, never a render.
 * Pinch (ctrl-wheel) and mouse wheels zoom at the cursor; two-finger trackpad scrolls pan; drags pan after 5px; two
 * pointers pinch. Animations are interruptible and skipped under reduced motion.
 */
class CameraController {
  state: Camera = { x: 0, y: 0, zoom: 1 };
  private viewport: HTMLDivElement | null = null;
  private world: HTMLDivElement | null = null;
  private frame = 0;
  private settle = 0;
  private wheelFrame = 0;
  private pending: Camera | null = null;
  private limits = { min: 0.1, max: MAX_ZOOM };
  private pointers = new Map<number, { x: number; y: number }>();
  private gesture: { moved: boolean; start: { x: number; y: number }; camera: Camera; distance?: number; mid?: { x: number; y: number } } | null = null;

  attachViewport = (element: HTMLDivElement | null) => {
    if (element) element.addEventListener("wheel", this.wheel, { passive: false });
    else if (this.viewport) { this.viewport.removeEventListener("wheel", this.wheel); this.stop(); cancelAnimationFrame(this.wheelFrame); window.clearTimeout(this.settle); }
    this.viewport = element;
  };
  attachWorld = (element: HTMLDivElement | null) => {
    this.world = element;
    if (element) element.style.transform = this.transform(this.state);
  };
  /** The visible part of the viewport: on phones the inspector is a sheet over its lower part. */
  private area() {
    const element = this.viewport!;
    const sheet = element.parentElement?.querySelector<HTMLElement>(".x-inspector");
    const covered = sheet && getComputedStyle(sheet).position === "absolute" ? sheet.offsetHeight : 0;
    return { width: element.clientWidth, height: Math.max(120, element.clientHeight - covered) };
  }
  private transform = (camera: Camera) => `translate(${camera.x}px, ${camera.y}px) scale(${camera.zoom})`;
  private clamp = (zoom: number) => Math.min(this.limits.max, Math.max(this.limits.min, zoom));
  apply = (next: Camera) => {
    this.state = next;
    const element = this.world;
    if (!element) return;
    element.style.transform = this.transform(next);
    // Promote while moving, drop at rest so text is re-rasterized sharp at the final scale.
    if (element.dataset.moving !== "true") element.dataset.moving = "true";
    window.clearTimeout(this.settle);
    this.settle = window.setTimeout(() => { delete element.dataset.moving; }, 140);
  };
  stop = () => { cancelAnimationFrame(this.frame); this.frame = 0; };
  animate = (target: Camera, animated = true) => {
    this.stop();
    const from = this.state, started = performance.now();
    if (!animated || reducedMotion() || Math.abs(from.zoom - target.zoom) < 1e-4 && Math.hypot(from.x - target.x, from.y - target.y) < 1) { this.apply(target); return; }
    const tick = (now: number) => {
      const t = Math.min(1, (now - started) / 220), ease = 1 - (1 - t) ** 3;
      this.apply({ x: from.x + (target.x - from.x) * ease, y: from.y + (target.y - from.y) * ease, zoom: from.zoom + (target.zoom - from.zoom) * ease });
      this.frame = t < 1 ? requestAnimationFrame(tick) : 0;
    };
    this.frame = requestAnimationFrame(tick);
  };
  zoomBy = (factor: number) => {
    if (!this.viewport) return;
    const { width, height } = this.area(), now = this.state, zoom = this.clamp(now.zoom * factor), ratio = zoom / now.zoom;
    const ax = width / 2, ay = height / 2;
    this.animate({ x: ax - (ax - now.x) * ratio, y: ay - (ay - now.y) * ratio, zoom });
  };
  /**
   * Fits the box. With `anchor`, a view too large to read when fitted opens at a readable zoom centred on the anchor (its
   * best-connected node) instead; Fit view (0) still shows everything.
   */
  fit = (box: Box | null, animated = true, anchor?: Box) => {
    if (!this.viewport || !box) return;
    const { width, height } = this.area(), padding = width < 600 ? 20 : 48;
    const zoom = Math.min(1, Math.max(0.05, Math.min((width - padding * 2) / Math.max(1, box.width), (height - padding * 2) / Math.max(1, box.height))));
    this.limits = { min: Math.min(0.5, zoom * 0.6), max: MAX_ZOOM };
    if (anchor && zoom < READABLE_ZOOM) { this.centre(anchor, READABLE_ZOOM, animated, true); return; }
    this.animate({ x: (width - box.width * zoom) / 2 - box.x * zoom, y: (height - box.height * zoom) / 2 - box.y * zoom, zoom }, animated);
  };
  /** Centres the box at the current zoom, raised to `minZoom`; with `exact`, at exactly that zoom. */
  centre = (box: Box, minZoom = 0.9, animated = true, exact = false) => {
    if (!this.viewport) return;
    const zoom = this.clamp(exact ? minZoom : Math.max(this.state.zoom, minZoom)), { width, height } = this.area();
    this.animate({ x: width / 2 - (box.x + box.width / 2) * zoom, y: height / 2 - (box.y + box.height / 2) * zoom, zoom }, animated);
  };
  private wheel = (event: WheelEvent) => {
    const element = this.viewport;
    if (!element || !(event.target instanceof Element) || event.target.closest(".x-controls")) return;
    event.preventDefault();
    this.stop();
    const rect = element.getBoundingClientRect(), base = this.pending ?? this.state;
    const unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? element.clientHeight : 1;
    const trackpad = event.deltaMode === 0 && (event.deltaX !== 0 || Math.abs(event.deltaY) < 45 && !Number.isInteger(event.deltaY / 4));
    if (trackpad && !event.ctrlKey && !event.metaKey) this.pending = { ...base, x: base.x - event.deltaX, y: base.y - event.deltaY };
    else {
      const change = Math.max(-0.35, Math.min(0.35, -event.deltaY * unit * (event.ctrlKey ? 0.006 : 0.0018)));
      const zoom = this.clamp(base.zoom * Math.exp(change)), ratio = zoom / base.zoom;
      const ax = event.clientX - rect.left, ay = event.clientY - rect.top;
      this.pending = { x: ax - (ax - base.x) * ratio, y: ay - (ay - base.y) * ratio, zoom };
    }
    this.wheelFrame ||= requestAnimationFrame(() => { this.wheelFrame = 0; if (this.pending) this.apply(this.pending); this.pending = null; });
  };
  onPointerDown = (event: ReactPointerEvent) => {
    if (event.button !== 0 && event.pointerType === "mouse") return;
    this.stop();
    this.pointers.set(event.pointerId, { x: event.clientX, y: event.clientY });
    const list = [...this.pointers.values()];
    if (list.length === 2) {
      const [a, b] = list, mid = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
      this.gesture = { moved: true, start: mid, camera: this.state, distance: Math.hypot(a.x - b.x, a.y - b.y), mid };
    } else this.gesture = { moved: false, start: { x: event.clientX, y: event.clientY }, camera: this.state };
  };
  onPointerMove = (event: ReactPointerEvent) => {
    const active = this.gesture;
    if (!active || !this.pointers.has(event.pointerId) || !this.viewport) return;
    this.pointers.set(event.pointerId, { x: event.clientX, y: event.clientY });
    const list = [...this.pointers.values()];
    if (list.length >= 2 && active.distance && active.mid) {
      const rect = this.viewport.getBoundingClientRect();
      const [a, b] = list, distance = Math.hypot(a.x - b.x, a.y - b.y), mid = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
      const zoom = this.clamp(active.camera.zoom * distance / active.distance), ratio = zoom / active.camera.zoom;
      const ax = active.mid.x - rect.left, ay = active.mid.y - rect.top;
      this.apply({ x: ax - (ax - active.camera.x) * ratio + (mid.x - active.mid.x), y: ay - (ay - active.camera.y) * ratio + (mid.y - active.mid.y), zoom });
      return;
    }
    const dx = event.clientX - active.start.x, dy = event.clientY - active.start.y;
    if (!active.moved && Math.hypot(dx, dy) < 5) return;
    if (!active.moved) { active.moved = true; this.viewport.setPointerCapture(event.pointerId); }
    this.apply({ ...active.camera, x: active.camera.x + dx, y: active.camera.y + dy });
  };
  onPointerUp = (event: ReactPointerEvent) => {
    this.pointers.delete(event.pointerId);
    if (!this.pointers.size) window.setTimeout(() => { this.gesture = null; }, 0);
    else if (this.gesture) this.gesture = { moved: true, start: [...this.pointers.values()][0], camera: this.state };
  };
  /** True right after a drag or pinch, so the click that ends it does not select. */
  dragged = () => this.gesture?.moved ?? false;
}

/* ---------- Explorer ---------- */

export default function Graph({ workspace, initialFocus, overview, request }: {
  workspace: string; initialFocus?: string; overview: InitialGraph; request: Request;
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
  const token = useId();
  const marker = `${token.replace(/:/g, "")}-arrow`;
  const sequence = useRef(0);
  const [trail, setTrail] = useState<History>(() => ({ at: 0, entries: [{ key: 0, place: {
    perspective: "systems", scope: "", page: 0, focus: initialFocus ?? null, hops: 1, direction: "both", path: null,
    selected: initialFocus ? { type: "node", id: initialFocus } : null, filters: graphDefaults, reveal: initialFocus,
  } }] }));
  const trailRef = useRef(trail);
  const { key, place } = trail.entries[trail.at];
  const { perspective, filters, selected } = place;
  const [inspectorOpen, setInspectorOpen] = useState(true);
  const [inspectorWidth, setInspectorWidth] = useState(() => {
    try { const saved = Number(localStorage.getItem("sembrel-inspector-width")); return saved >= INSPECTOR_MIN && saved <= INSPECTOR_MAX ? saved : 340; } catch { return 340; }
  });
  const [hover, setHover] = useState<string | null>(null);
  const [fullscreen, setFullscreen] = useState(false);
  const [filtersOpen, setFiltersOpen] = useState(false);
  const frameRef = useRef<HTMLDivElement>(null);
  const searchInput = useRef<HTMLInputElement>(null);
  const evidence = useEvidence(request);
  const [camera] = useState(() => new CameraController());
  const { attachViewport, attachWorld, onPointerDown: panStart, onPointerMove: panMove, onPointerUp: panEnd } = camera;

  const publish = useCallback((next: History) => { trailRef.current = next; setTrail(next); }, []);
  const replace = useCallback((patch: Partial<Place>) => {
    const current = trailRef.current, entries = [...current.entries];
    entries[current.at] = { ...entries[current.at], place: { ...entries[current.at].place, ...patch } };
    publish({ entries, at: current.at });
  }, [publish]);
  const go = useCallback((patch: Partial<Place>) => {
    camera.stop();
    const current = trailRef.current;
    const entries = current.entries.slice(0, current.at + 1);
    entries[current.at] = { ...entries[current.at], camera: camera.state };
    const key = ++sequence.current;
    entries.push({ key, place: { ...entries[current.at].place, reveal: undefined, ...patch } });
    window.history.pushState({ ...window.history.state, semaGraph: { token, key } }, "");
    const kept = entries.slice(-50);
    publish({ entries: kept, at: kept.length - 1 });
  }, [camera, publish, token]);
  const restoreCamera = useRef<Camera | null>(null);
  useEffect(() => {
    window.history.replaceState({ ...window.history.state, semaGraph: { token, key: 0 } }, "");
    const restore = (event: PopStateEvent) => {
      const next = event.state?.semaGraph;
      if (next?.token !== token) return;
      const current = trailRef.current, at = current.entries.findIndex(entry => entry.key === next.key);
      if (at < 0) return;
      const entries = [...current.entries];
      entries[current.at] = { ...entries[current.at], camera: camera.state };
      restoreCamera.current = entries[at].camera ?? null;
      publish({ entries, at });
    };
    window.addEventListener("popstate", restore);
    return () => window.removeEventListener("popstate", restore);
  }, [token, publish, camera]);
  const travel = useCallback((step: number) => {
    const current = trailRef.current;
    if (current.entries[current.at + step]) window.history.go(step);
  }, []);

  /* ----- Data ----- */
  const scopeQuery = perspective === "systems" ? { kind: "scope", id: place.reveal ? "" : place.scope, page: place.page, filters, ...(place.reveal ? { reveal: place.reveal } : {}) } : null;
  const initialScope = overview.scope && !initialFocus ? overview.scope : undefined;
  const isInitial = key === 0 && !place.reveal && place.scope === "" && place.page === 0 && filters === graphDefaults;
  const scopeRead = useGraphRead<ScopeView | null>(read, namespace, isInitial && initialScope ? null : scopeQuery, "scope");
  const scopeView: ScopeView | null | undefined = isInitial && initialScope && perspective === "systems" ? initialScope : scopeRead.data === undefined ? scopeRead.previous : scopeRead.data;
  // A revealed concept settles into the scope and page that show it, so Back returns there.
  useEffect(() => {
    if (place.reveal && scopeRead.data) replace({ scope: scopeRead.data.id, page: scopeRead.data.page, reveal: undefined });
  }, [place.reveal, scopeRead.data, replace]);
  const dependencyQuery = perspective === "dependencies" && place.focus
    ? place.path ? { kind: "path", from: place.path.from, to: place.path.to, filters } : { kind: "dependencies", id: place.focus, hops: place.hops, direction: place.direction, filters } : null;
  const dependencyRead = useGraphRead<(FocusView & { found?: boolean }) | null>(read, namespace, dependencyQuery, "dependencies");
  const dependency = dependencyRead.data === undefined ? dependencyRead.previous : dependencyRead.data;
  const selectedNodeId = selected?.type === "node" ? selected.id : null;
  const activeGraph = perspective === "systems" ? scopeView : perspective === "dependencies" ? dependency : null;
  const nodeById = useMemo(() => new Map((activeGraph?.nodes ?? []).map(node => [node.id, node])), [activeGraph]);
  const relatedTo = useRelated(activeGraph?.edges);
  const selectedNode = selectedNodeId ? nodeById.get(selectedNodeId) : undefined;
  const conceptId = selectedNodeId && (selectedNode?.type === "concept" || (!selectedNode && !selectedNodeId.startsWith("a:") && !selectedNodeId.startsWith("x:"))) ? selectedNodeId : null;
  const conceptRead = useGraphRead<GraphConcept | null>(read, namespace, conceptId ? { kind: "concept", id: conceptId, filters } : null, "concept");
  const concept = conceptRead.data === undefined ? conceptRead.previous : conceptRead.data;
  const focusRead = useGraphRead<GraphConcept | null>(read, namespace, place.focus && perspective !== "systems" ? { kind: "concept", id: place.focus, filters: graphDefaults } : null, "focus");
  const focusConcept = focusRead.data ?? undefined;
  const edgeSelection = selected?.type === "edge" ? selected : null;
  const betweenRead = useGraphRead<Between | null>(read, namespace, edgeSelection ? { kind: "between", from: edgeSelection.from, to: edgeSelection.to, filters, offset: 0 } : null, "between");

  /* ----- Camera intent: fit a new view; restore history cameras; centre a revealed selection ----- */
  const fittedFor = useRef<string>("");
  const layoutKey = activeGraph ? `${perspective}:${"id" in activeGraph ? `${activeGraph.id}:${activeGraph.page}` : `${(activeGraph as FocusView).focus}:${(activeGraph as FocusView).hops}:${(activeGraph as FocusView).direction}`}:${JSON.stringify(filters)}:${activeGraph.width}x${activeGraph.height}` : "";
  useLayoutEffect(() => {
    if (!activeGraph || fittedFor.current === `${key}:${layoutKey}`) return;
    const first = !fittedFor.current;
    fittedFor.current = `${key}:${layoutKey}`;
    const saved = restoreCamera.current ?? trailRef.current.entries[trailRef.current.at].camera;
    restoreCamera.current = null;
    if (saved) { camera.animate(saved, false); return; }
    const target = selectedNodeId ? nodeById.get(selectedNodeId) : undefined;
    const hub = medoid(activeGraph.nodes);
    const focusNode = perspective === "dependencies" ? nodeById.get((activeGraph as FocusView).focus) : undefined;
    camera.fit(bounds(activeGraph.nodes), !first && !reducedMotion(), target ?? focusNode ?? hub);
  }, [activeGraph, layoutKey, key, camera, nodeById, selectedNodeId, perspective]);
  const announcement = !activeGraph ? "" : perspective === "systems" && scopeView
    ? `${scopeView.name}: ${plural(scopeView.nodes.length, "item")}${scopeView.pages > 1 ? `, page ${scopeView.page + 1} of ${scopeView.pages}` : ""}`
    : dependency ? `Dependencies: ${plural(dependency.nodes.length, "concept")}` : "";

  /* ----- Actions ----- */
  const openScope = useCallback((scope: string, page = 0) => go({ perspective: "systems", scope, page, selected: null, path: null }), [go]);
  const select = useCallback((selection: Selection) => replace({ selected: selection }), [replace]);
  const openNode = useCallback((id: string) => {
    const node = nodeById.get(id);
    if (!node) return;
    if (node.scope) openScope(node.scope);
    else if (node.type === "concept") go({ perspective: "dependencies", focus: id, selected: { type: "node", id }, path: null });
  }, [nodeById, openScope, go]);
  const reveal = useCallback((id: string) => {
    if (perspective === "systems") go({ reveal: id, selected: { type: "node", id }, focus: id, page: 0 });
    else go({ focus: id, selected: { type: "node", id }, path: null });
  }, [perspective, go]);
  const switchPerspective = useCallback((next: Perspective) => {
    if (next === perspective) return;
    const focus = conceptId ?? place.focus;
    go({ perspective: next, focus, selected: focus ? { type: "node", id: focus } : null, path: null });
  }, [perspective, conceptId, place.focus, go]);
  const updateFilters = (patch: Partial<GraphFilters>) => replace({ filters: { ...filters, ...patch }, page: 0 });
  const fitView = useCallback(() => camera.fit(bounds(activeGraph?.nodes ?? []), true), [camera, activeGraph]);
  const fitSelection = useCallback(() => { if (selectedNode) camera.centre(selectedNode, 1); }, [camera, selectedNode]);
  const zoomBy = camera.zoomBy;
  const toggleFullscreen = useCallback(() => {
    const element = frameRef.current;
    if (!element) return;
    if (document.fullscreenElement) void document.exitFullscreen();
    else void element.requestFullscreen?.().catch(() => setFullscreen(value => !value));
  }, []);
  useEffect(() => {
    const change = () => setFullscreen(Boolean(document.fullscreenElement));
    document.addEventListener("fullscreenchange", change);
    return () => document.removeEventListener("fullscreenchange", change);
  }, []);
  const upScope = useCallback(() => {
    const crumbs = scopeView?.trail ?? [];
    if (perspective === "systems" && crumbs.length > 1) openScope(crumbs[crumbs.length - 2].id);
  }, [scopeView, perspective, openScope]);

  /* ----- Search ----- */
  const [query, setQuery] = useState("");
  const [search, setSearch] = useState<{ text: string; items: SearchMatch[]; error?: string }>();
  const [activeMatch, setActiveMatch] = useState(0);
  const [pathFrom, setPathFrom] = useState<string | null>(null);
  const needle = query.trim().slice(0, 200);
  useEffect(() => {
    if (!needle) return;
    const controller = new AbortController();
    const timer = setTimeout(() => request<SearchMatch[]>({ action: "knowledge-find", workspace, query: needle }, controller.signal).then(items => {
      if (!controller.signal.aborted) setSearch({ text: needle, items });
    }).catch(error => { if (!controller.signal.aborted) setSearch({ text: needle, items: [], error: (error as Error).message }); }), 120);
    return () => { controller.abort(); clearTimeout(timer); };
  }, [needle, workspace, request]);
  const results = search?.text === needle && needle ? search.items : [];
  const choose = (id: string) => {
    if (pathFrom) { go({ perspective: "dependencies", focus: pathFrom, path: { from: pathFrom, to: id }, selected: { type: "node", id: pathFrom } }); setPathFrom(null); }
    else reveal(id);
    setQuery(""); setActiveMatch(0);
  };

  /* ----- Keyboard ----- */
  useEffect(() => {
    const keys = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      if (event.defaultPrevented || event.altKey && event.key !== "ArrowUp" || event.metaKey || event.ctrlKey) return;
      if (target?.closest("input, textarea, select, [contenteditable=true], dialog")) return;
      if (!frameRef.current?.isConnected) return;
      if (event.key === "[" || event.key === "]") { event.preventDefault(); travel(event.key === "[" ? -1 : 1); return; }
      if (event.key === "Escape") {
        if (filtersOpen) { setFiltersOpen(false); return; }
        if (pathFrom) { setPathFrom(null); return; }
        if (selected?.type === "edge") { replace({ selected: null }); return; }
        if (selected) { replace({ selected: null }); return; }
        return;
      }
      if (event.altKey && event.key === "ArrowUp" || event.key === "Backspace") { event.preventDefault(); upScope(); return; }
      const index = perspectives.findIndex(item => item.key === event.key);
      if (index >= 0 && !target?.closest(".x-world")) { event.preventDefault(); switchPerspective(perspectives[index].id); return; }
      if (["+", "=", "-", "0", "f"].includes(event.key) && !target?.closest(".x-inspector")) {
        event.preventDefault();
        if (event.key === "0") fitView(); else if (event.key === "f") fitSelection(); else zoomBy(event.key === "-" ? 1 / 1.3 : 1.3);
      }
    };
    window.addEventListener("keydown", keys);
    return () => window.removeEventListener("keydown", keys);
  }, [travel, replace, selected, filtersOpen, pathFrom, upScope, switchPerspective, fitView, fitSelection, zoomBy]);

  /** Arrow keys move between nodes by position: the nearest node in that direction. Enter opens, Space selects. */
  const onWorldKey = (event: ReactKeyboardEvent) => {
    const id = (event.target as HTMLElement).closest<HTMLElement>("[data-id]")?.dataset.id;
    const node = id ? nodeById.get(id) : undefined;
    if (!node || !activeGraph) return;
    if (event.key === "Enter") { event.preventDefault(); openNode(node.id); return; }
    const directions: Record<string, [number, number]> = { ArrowRight: [1, 0], ArrowLeft: [-1, 0], ArrowDown: [0, 1], ArrowUp: [0, -1] };
    const direction = directions[event.key];
    if (!direction || event.altKey) return;
    event.preventDefault();
    const cx = node.x + node.width / 2, cy = node.y + node.height / 2;
    let best: ScopeNode | undefined, score = Infinity;
    for (const other of activeGraph.nodes) {
      if (other.id === node.id) continue;
      const dx = other.x + other.width / 2 - cx, dy = other.y + other.height / 2 - cy;
      const along = dx * direction[0] + dy * direction[1], across = Math.abs(dx * direction[1] - dy * direction[0]);
      if (along <= 1) continue;
      const value = along + across * 2.5;
      if (value < score) { score = value; best = other; }
    }
    if (!best) return;
    select({ type: "node", id: best.id });
    frameRef.current?.querySelector<HTMLElement>(`.x-world [data-id="${CSS.escape(best.id)}"]`)?.focus({ preventScroll: true });
    camera.centre(best, camera.state.zoom, true);
  };

  /* ----- Pointer: clicks select, drags pan ----- */
  const onNodeClick = useCallback((id: string) => {
    if (camera.dragged()) return;
    replace({ selected: { type: "node", id } });
  }, [camera, replace]);
  const onEdgeSelect = useCallback((edge: ScopeEdge) => {
    if (camera.dragged()) return;
    replace({ selected: { type: "edge", from: edge.from, to: edge.to, relationship: edge.relationship } });
  }, [camera, replace]);
  const onBackgroundClick = (event: React.MouseEvent) => {
    if (camera.dragged() || (event.target as Element).closest(".x-node, .x-edge-hit")) return;
    if (selected) replace({ selected: null });
  };
  const onWorldPointerOver = (event: React.PointerEvent) => {
    if (event.pointerType !== "mouse") return;
    const id = (event.target as Element).closest<HTMLElement>("[data-id]")?.dataset.id ?? null;
    if (id !== hover) setHover(id);
  };

  /* ----- Inspector resize ----- */
  const resize = useRef<{ start: number; width: number } | null>(null);
  const setWidth = (value: number) => {
    const width = Math.round(Math.min(INSPECTOR_MAX, Math.max(INSPECTOR_MIN, value)));
    setInspectorWidth(width);
    try { localStorage.setItem("sembrel-inspector-width", String(width)); } catch { /* per-viewer convenience only */ }
  };

  if (!overview.concepts) return <div className="graph-frame"><h1 className="sr-only">Architecture explorer</h1>
    <Empty title="No graph to display">Create knowledge or import a repository to map its relationships.</Empty></div>;

  const nodeState = (node: ScopeNode): "selected" | "related" | "dim" | "rest" => {
    if (selected?.type === "edge") return node.id === selected.from || node.id === selected.to ? "related" : "dim";
    const anchor = hover ?? selectedNodeId;
    if (!anchor || !nodeById.has(anchor)) return "rest";
    if (node.id === selectedNodeId) return "selected";
    if (node.id === anchor) return "related";
    return relatedTo.get(anchor)?.has(node.id) ? "related" : "dim";
  };
  const crumbs = scopeView?.trail ?? [];
  const loading = perspective === "systems" ? scopeRead.loading && !(isInitial && initialScope) : perspective === "dependencies" ? dependencyRead.loading : false;
  const failure = perspective === "systems" ? scopeRead.error : perspective === "dependencies" ? dependencyRead.error : undefined;
  const inspectorShown = inspectorOpen;
  const columnHeads = perspective === "dependencies" && dependency ? columns(dependency) : [];

  return <div ref={frameRef} className={`graph-frame x-frame${fullscreen ? " is-fullscreen" : ""}`} style={{ "--inspector": `${inspectorShown ? inspectorWidth : 0}px` } as CSSProperties}>
    <h1 className="sr-only">Architecture explorer</h1>
    <div className="sr-only" role="status" aria-live="polite">{announcement}</div>
    <div className="x-toolbar">
      <div className="x-history">
        <button className="icon-button" aria-label="Back" aria-keyshortcuts="[" data-tip="Back [" disabled={trail.at === 0} onClick={() => travel(-1)}><ArrowLeft size={15} /></button>
        <button className="icon-button" aria-label="Forward" aria-keyshortcuts="]" data-tip="Forward ]" disabled={trail.at === trail.entries.length - 1} onClick={() => travel(1)}><ArrowRight size={15} /></button>
      </div>
      <div className="x-perspectives" role="tablist" aria-label="Perspective">
        {perspectives.map(item => <button key={item.id} role="tab" aria-selected={perspective === item.id} aria-keyshortcuts={item.key}
          data-tip={`${item.label} ${item.key}`} onClick={() => switchPerspective(item.id)}><item.icon size={14} aria-hidden="true" /><span>{item.label}</span></button>)}
      </div>
      <div className="x-find">
        <label className="filter-input"><Search size={13} aria-hidden="true" /><input ref={searchInput} role="combobox" aria-label={pathFrom ? "Find the path destination" : "Find a concept"}
          aria-controls={results.length ? "x-results" : undefined} aria-expanded={Boolean(results.length)} aria-autocomplete="list"
          aria-activedescendant={results[activeMatch] ? `x-result-${activeMatch}` : undefined} maxLength={200} value={query}
          placeholder={pathFrom ? "Path to…" : `Find in ${overview.concepts.toLocaleString()} concepts`}
          onChange={event => { setQuery(event.target.value); setActiveMatch(0); }} onKeyDown={event => {
            if (event.key === "Enter" && results[activeMatch]) { event.preventDefault(); choose(results[activeMatch].id); }
            if (event.key === "Escape") { event.preventDefault(); if (query) setQuery(""); else { setPathFrom(null); (event.target as HTMLInputElement).blur(); } }
            if (results.length && (event.key === "ArrowDown" || event.key === "ArrowUp")) {
              event.preventDefault(); setActiveMatch(index => (index + (event.key === "ArrowDown" ? 1 : -1) + results.length) % results.length);
            }
          }} /></label>
        {results.length > 0 && <div id="x-results" className="x-results" role="listbox" aria-label="Matching concepts">{results.map((item, index) =>
          <button key={item.id} id={`x-result-${index}`} role="option" aria-selected={activeMatch === index} onPointerDown={event => event.preventDefault()} onClick={() => choose(item.id)}>
            <KindIcon kind={item.kind} size={13} /><span className="x-result-name">{item.name}</span>
            <small>{kindUi[item.kind].singular}{item.path ? ` · ${item.path}` : ""}</small></button>)}</div>}
        {needle && search?.text !== needle && !results.length && <div className="x-results x-search-status" role="status"><span className="x-loading">Searching…</span></div>}
        {needle && search?.text === needle && !results.length && <div className="x-results x-search-status" role="status">{search.error ?? "No matching concepts"}</div>}
      </div>
      <div className="x-tools">
        <button className="icon-button" aria-label="Filters" aria-expanded={filtersOpen} data-tip="Filters" aria-pressed={filters.kind !== "all" || filters.label !== null || filters.origin !== "all"}
          onClick={() => setFiltersOpen(open => !open)}><Filter size={14} /></button>
        <button className="icon-button" aria-label={inspectorShown ? "Hide inspector" : "Show inspector"} data-tip={inspectorShown ? "Hide inspector" : "Show inspector"}
          onClick={() => setInspectorOpen(open => !open)}>{inspectorShown ? <PanelRightClose size={14} /> : <PanelRightOpen size={14} />}</button>
        <button className="icon-button" aria-label={fullscreen ? "Exit full screen" : "Full screen"} data-tip={fullscreen ? "Exit full screen" : "Full screen"} onClick={toggleFullscreen}>
          {fullscreen ? <Minimize size={14} /> : <Maximize size={14} />}</button>
      </div>
    </div>
    {filtersOpen && <div className="x-filters" role="group" aria-label="Filters">
      <div className="filters" aria-label="Concept kind">{(["all", ...kinds] as const).map(kind => <button key={kind} aria-pressed={filters.kind === kind}
        disabled={kind !== "all" && !overview.counts[kind]} onClick={() => updateFilters({ kind })}>
        {kind === "all" ? "All" : <><KindIcon kind={kind} size={12} />{kindUi[kind].label}</>}<span>{(kind === "all" ? overview.concepts : overview.counts[kind]).toLocaleString()}</span></button>)}</div>
      <select aria-label="Relationship type" value={filters.label ?? ""} onChange={event => updateFilters({ label: event.target.value || null })}>
        <option value="">All relationship types</option>{overview.labels.map(label => <option key={label} value={label}>{label}</option>)}</select>
      <select aria-label="Relationship origin" value={filters.origin} onChange={event => updateFilters({ origin: event.target.value as GraphFilters["origin"] })}>
        <option value="all">Extracted and authored</option><option value="observed">Extracted ({overview.origins.observed.toLocaleString()})</option>
        <option value="manual">Authored ({overview.origins.manual.toLocaleString()})</option></select>
      {(filters.kind !== "all" || filters.label !== null || filters.origin !== "all") && <button className="text-button" onClick={() => updateFilters(graphDefaults)}>Clear filters</button>}
    </div>}
    <div className="x-context">
      {perspective === "systems" ? <nav className="x-crumbs" aria-label="Scope">
        <ol>{crumbs.map((crumb, index) => <li key={crumb.id || "project"}>{index < crumbs.length - 1
          ? <button className="x-crumb" onClick={() => openScope(crumb.id)}>{crumb.name}</button>
          : <span className="x-crumb is-current" aria-current="page">{crumb.name}</span>}</li>)}</ol>
        {scopeView && <span className="x-scope-meta">{scopeNames[scopeView.type]} · {plural(scopeView.total, "concept")}
          {scopeView.pages > 1 && <span className="x-pages">
            <button className="icon-button" aria-label="Previous page" data-tip="Previous page" disabled={scopeView.page === 0} onClick={() => go({ page: scopeView.page - 1, selected: null })}><ChevronLeft size={14} /></button>
            <span>Page {scopeView.page + 1} of {scopeView.pages}</span>
            <button className="icon-button" aria-label="Next page" data-tip="Next page" disabled={scopeView.page + 1 >= scopeView.pages} onClick={() => go({ page: scopeView.page + 1, selected: null })}><ChevronRight size={14} /></button>
          </span>}</span>}
      </nav> : <div className="x-focusbar">
        {focusConcept ? <><span className="x-focus-name"><KindIcon kind={focusConcept.entity.kind} size={13} /><strong>{focusConcept.entity.name}</strong></span>
          {perspective === "dependencies" && !place.path && <>
            <div className="filters" aria-label="Depth">{([1, 2, 3] as const).map(hops => <button key={hops} aria-pressed={place.hops === hops} onClick={() => replace({ hops })}>{hops} {hops === 1 ? "hop" : "hops"}</button>)}</div>
            <div className="filters" aria-label="Direction">{([["both", "Both"], ["in", "Dependents"], ["out", "Dependencies"]] as const).map(([value, label]) =>
              <button key={value} aria-pressed={place.direction === value} onClick={() => replace({ direction: value })}>{label}</button>)}</div>
          </>}
          {perspective === "dependencies" && place.path && <span className="x-note"><Route size={13} aria-hidden="true" />Shortest path to <strong>{nodeById.get(place.path.to)?.name ?? "…"}</strong>
            <button className="text-button" onClick={() => replace({ path: null })}>Show dependencies</button></span>}
          {perspective === "dependencies" && <button className="text-button" onClick={() => { setPathFrom(place.focus); searchInput.current?.focus(); }}>Find path…</button>}
          <button className="text-button" onClick={() => go({ perspective: "systems", reveal: place.focus!, selected: { type: "node", id: place.focus! } })}>Show in system</button>
        </> : place.focus ? <span>{focusRead.error ?? "Loading concept…"}</span> : <span>Select a concept in Systems or search for one to explore its {perspective === "dependencies" ? "dependencies" : perspective === "behavior" ? "behaviour" : "change impact"}.</span>}
      </div>}
      <div className="x-status" role="status">{loading ? <span className="x-loading">{perspective === "systems" ? "Opening scope…" : "Tracing relationships…"}</span>
        : perspective === "dependencies" && dependency ? <span>{plural(dependency.nodes.length - 1, "concept")}{dependency.truncated ? ` of ${dependency.total.toLocaleString()} (nearest shown)` : ""}{dependency.cycles ? ` · ${plural(dependency.cycles, "edge")} in cycles` : ""}</span>
        : perspective === "systems" && scopeView ? <span>{plural(scopeView.edges.length, "connection")} drawn{scopeView.limits.hiddenEdges ? ` · ${scopeView.limits.hiddenEdges.toLocaleString()} weaker not drawn` : ""}</span> : null}</div>
    </div>
    <div className="x-body">
      {(perspective === "systems" || perspective === "dependencies") && <div ref={attachViewport} className={`x-viewport${loading ? " is-loading" : ""}`}
        onPointerDown={panStart} onPointerMove={panMove} onPointerUp={panEnd} onPointerCancel={panEnd} onClick={onBackgroundClick}>
        {activeGraph && activeGraph.nodes.length > 0 ? <div ref={attachWorld} className="x-world" role="group" aria-label={perspective === "systems" ? `${scopeView?.name ?? "Scope"} map` : "Dependency map"}
          onKeyDown={onWorldKey} onPointerOver={onWorldPointerOver} onPointerLeave={() => setHover(null)}>
          {columnHeads.map(head => <div key={head.distance} className="x-column-head" style={{ left: head.x, top: head.y, width: head.width }}>{head.label}</div>)}
          <EdgeLayer edges={activeGraph.edges} width={activeGraph.width} height={activeGraph.height} selection={selected} hover={hover} marker={marker} onSelect={onEdgeSelect} />
          {activeGraph.nodes.map(node => <NodeView key={node.id} node={node} state={nodeState(node)} focus={perspective === "dependencies" && node.id === place.focus}
            onClick={onNodeClick} onDoubleClick={openNode} />)}
        </div> : !loading && !failure && <div className="x-empty">{perspective === "dependencies" && !place.focus ? null
          : perspective === "dependencies" && place.path ? <Empty title="No path">No directed path within ten hops with these filters.</Empty>
          : <Empty title="Nothing to show">No concepts match these filters in this scope.</Empty>}</div>}
        {failure && <div className="x-problem"><Problem title="This view could not load" onRetry={perspective === "systems" ? scopeRead.retry : dependencyRead.retry}>{failure}</Problem></div>}
        <div className="x-controls" aria-label="Camera">
          <button className="icon-button" aria-label="Zoom in" aria-keyshortcuts="+" data-tip="Zoom in +" data-tip-side="right" onClick={() => zoomBy(1.3)}><Plus size={14} /></button>
          <button className="icon-button" aria-label="Zoom out" aria-keyshortcuts="-" data-tip="Zoom out −" data-tip-side="right" onClick={() => zoomBy(1 / 1.3)}><Minus size={14} /></button>
          <button className="icon-button" aria-label="Fit view" aria-keyshortcuts="0" data-tip="Fit view 0" data-tip-side="right" onClick={fitView}><Maximize size={13} /></button>
          <button className="icon-button" aria-label="Fit selection" aria-keyshortcuts="f" data-tip="Fit selection F" data-tip-side="right" disabled={!selectedNode} onClick={fitSelection}><CircleDot size={13} /></button>
        </div>
      </div>}
      {perspective === "behavior" && <BehaviorPanel key={focusConcept?.entity.id ?? ""} request={request} workspace={workspace} focus={focusConcept} />}
      {perspective === "impact" && <ImpactPanel request={request} workspace={workspace} focus={focusConcept} onReveal={reveal} />}
      {inspectorShown && <aside className="x-inspector" aria-label="Inspector">
        <div className="x-resize" role="separator" aria-orientation="vertical" aria-label="Resize inspector" aria-valuemin={INSPECTOR_MIN} aria-valuemax={INSPECTOR_MAX} aria-valuenow={inspectorWidth} tabIndex={0}
          onKeyDown={event => { if (event.key === "ArrowLeft" || event.key === "ArrowRight") { event.preventDefault(); setWidth(inspectorWidth + (event.key === "ArrowLeft" ? 24 : -24)); } }}
          onPointerDown={event => { resize.current = { start: event.clientX, width: inspectorWidth }; (event.currentTarget as HTMLElement).setPointerCapture(event.pointerId); }}
          onPointerMove={event => { if (resize.current) setWidth(resize.current.width + resize.current.start - event.clientX); }}
          onPointerUp={() => { resize.current = null; }} />
        <Inspector
          perspective={perspective} selected={selected} node={selectedNode} concept={conceptId ? concept : undefined} conceptRead={conceptRead}
          scope={perspective === "systems" ? scopeView ?? undefined : undefined} graph={activeGraph ?? undefined} between={betweenRead}
          workspace={workspace} version={overview.version} nodeById={nodeById}
          onClose={() => replace({ selected: null })} onSelect={select} onOpenScope={openScope} onReveal={reveal}
          onPerspective={(next, id) => go({ perspective: next, focus: id, selected: { type: "node", id }, path: null })}
          onPath={id => { setPathFrom(id); searchInput.current?.focus(); }}
          onEvidence={(path, id, index) => void evidence.open(path, workspace, id, index)} />
      </aside>}
    </div>
    {evidence.evidence && <EvidenceDialog evidence={evidence.evidence} onClose={evidence.close} />}
  </div>;

  function columns(view: FocusView) {
    const byDistance = new Map<number, ScopeNode[]>();
    for (const node of view.nodes) (byDistance.get(node.distance ?? 0) ?? byDistance.set(node.distance ?? 0, []).get(node.distance ?? 0)!).push(node);
    const top = Math.min(...view.nodes.map(node => node.y));
    return [...byDistance].sort((a, b) => a[0] - b[0]).map(([distance, list]) => ({
      distance, x: Math.min(...list.map(node => node.x)), y: top - 30, width: Math.max(...list.map(node => node.width)),
      label: distance === 0 ? "Focus" : distance < 0 ? `${plural(-distance, "hop")} · depends on focus` : `${plural(distance, "hop")} · focus depends on`,
    }));
  }
}

/* The neighbours of each node in a view, so hover and selection can light them up without walking edges per node. */
function useRelated(edges: ScopeEdge[] | undefined) {
  return useMemo(() => {
    const map = new Map<string, Set<string>>();
    for (const edge of edges ?? []) {
      (map.get(edge.from) ?? map.set(edge.from, new Set()).get(edge.from)!).add(edge.to);
      (map.get(edge.to) ?? map.set(edge.to, new Set()).get(edge.to)!).add(edge.from);
    }
    return map;
  }, [edges]);
}

/* ---------- Inspector ---------- */

function Inspector({ perspective, selected, node, concept, conceptRead, scope, graph, between, workspace, version, nodeById, onClose, onSelect, onOpenScope, onReveal, onPerspective, onPath, onEvidence }: {
  perspective: Perspective; selected: Selection; node?: ScopeNode; concept?: GraphConcept | null; conceptRead: { loading: boolean; error?: string; retry: () => void };
  scope?: ScopeView; graph?: ScopeView | FocusView; between: { data?: Between | null; loading: boolean; error?: string; retry: () => void };
  workspace: string; version: number; nodeById: Map<string, ScopeNode>;
  onClose: () => void; onSelect: (selection: Selection) => void; onOpenScope: (id: string) => void; onReveal: (id: string) => void;
  onPerspective: (perspective: Perspective, id: string) => void; onPath: (id: string) => void; onEvidence: (path: string, id: string, index: number) => void;
}) {
  if (selected?.type === "edge") {
    const edge = graph?.edges.find(item => item.from === selected.from && item.to === selected.to);
    const items = between.data?.items ?? [];
    const single = between.data?.total === 1 ? items[0] : undefined;
    const end = (id: string, side: "source" | "target") => nodeById.get(id)?.name ?? (items.length && items.every(item => item[side].id === items[0][side].id) ? items[0][side].name : "…");
    const fromName = end(selected.from, "source"), toName = end(selected.to, "target");
    const labels = edge?.labels ?? Object.fromEntries([...new Set(items.map(item => item.label))].map(label => [label, items.filter(item => item.label === label).length]));
    const observed = edge?.observed ?? items.filter(item => item.origin === "observed").length, authored = edge?.authored ?? items.filter(item => item.origin === "manual").length;
    const count = edge?.count ?? between.data?.total ?? 0;
    return <div className="x-inspector-body">
      <header className="x-inspector-head"><span className="x-kicker"><ArrowRight size={13} aria-hidden="true" />{count > 1 ? "Relationships" : "Relationship"}</span>
        <button className="icon-button" aria-label="Clear selection" data-tip="Clear selection" onClick={onClose}><X size={14} /></button></header>
      <h2 className="x-heading">{fromName} <span className="x-arrow" aria-label="points to">→</span> {toName}</h2>
      <section className="x-section">
        {single ? <p><strong>{single.source.name}</strong> {single.label} <strong>{single.target.name}</strong>.</p>
          : count > 0 && <p>{plural(count, "relationship")} from concepts in <strong>{fromName}</strong> to concepts in <strong>{toName}</strong>.</p>}
        {between.loading && <p role="status" className="x-loading">Loading relationships…</p>}
        {between.error && <Problem compact title="Relationships could not load" onRetry={between.retry}>{between.error}</Problem>}
      </section>
      {items.length > 0 && <section className="x-section"><h3>Evidence {between.data!.total > 1 && <span>{between.data!.total.toLocaleString()}</span>}</h3>
        {items.map(item => <div key={graphEdgeKey(item)} className="x-evidence-row">
          <div className="x-rel">
            <button className="x-link" onClick={() => onReveal(item.source.id)}><KindIcon kind={item.source.kind} size={12} /><span>{item.source.name}</span></button>
            <span className={`x-rel-label ${item.origin}`}>{item.label}</span>
            <button className="x-link" onClick={() => onReveal(item.target.id)}><KindIcon kind={item.target.kind} size={12} /><span>{item.target.name}</span></button>
          </div>
          {item.origin === "observed" && item.source.path ? <button className="x-link mono" onClick={() => onEvidence(item.source.path!, item.source.id, 0)}>
            <FileCode2 size={13} /><span>{item.source.path}</span></button> : <small className="x-none">{item.origin === "manual" ? "Authored by a person; no source line." : "No cited source."}</small>}
        </div>)}
        {between.data && between.data.total > items.length && <p className="x-note-text">Showing the first {items.length.toLocaleString()}. Open either end to narrow the scope.</p>}
      </section>}
      <section className="x-section"><h3>Meaning</h3>
        <dl className="x-facts">
          <dt>Direction</dt><dd>{fromName} points to {toName}{edge?.reversed ? " (drawn right to left)" : ""}</dd>
          <dt>Types</dt><dd>{Object.entries(labels).map(([label, value]) => `${label}${count > 1 ? ` ${value.toLocaleString()}` : ""}`).join(" · ") || "…"}</dd>
          <dt>Origin</dt><dd>{observed > 0 && <span className="x-origin observed">Extracted{count > 1 ? ` ${observed.toLocaleString()}` : ""}</span>}
            {authored > 0 && <span className="x-origin authored">Authored{count > 1 ? ` ${authored.toLocaleString()}` : ""}</span>}</dd>
          {edge?.cyclic && <><dt>Cycle</dt><dd>Both ends are in one cycle of this view: each can reach the other.</dd></>}
          <dt>Freshness</dt><dd>Published graph version {version}</dd>
        </dl>
        <p className="x-note-text">Extracted relationships were read from published source by the indexer, for example an import statement; authored ones were written by a person.
          A relationship records its endpoints, type and origin but not the line it was read from, so the evidence shown is the cited source of the concept it starts from.
          Neither is approved intent.</p>
      </section>
    </div>;
  }
  if (selected?.type === "node" && node && node.type !== "concept") {
    const outgoing = graph?.edges.filter(edge => edge.from === node.id) ?? [], incoming = graph?.edges.filter(edge => edge.to === node.id) ?? [];
    const hidden = scope?.connections.filter(edge => edge.from === node.id || edge.to === node.id) ?? [];
    return <div className="x-inspector-body">
      <header className="x-inspector-head"><span className="x-kicker"><Layers size={13} aria-hidden="true" />{typeNames[node.type]}</span>
        <button className="icon-button" aria-label="Clear selection" data-tip="Clear selection" onClick={onClose}><X size={14} /></button></header>
      <h2 className="x-heading">{node.name}</h2>
      {node.counts && <section className="x-section"><p>{plural(node.total ?? 0, "concept")}: {describeCounts(node.counts)}</p><Distribution counts={node.counts} /></section>}
      {node.type === "external" && <p className="x-note-text">A neighbour outside this scope. Counts are relationships between it and the concepts shown here.</p>}
      <Connections title="Points to" direction="out" edges={outgoing} nodeById={nodeById} other={edge => edge.to} onSelect={onSelect} />
      <Connections title="Pointed at by" direction="in" edges={incoming} nodeById={nodeById} other={edge => edge.from} onSelect={onSelect} />
      {hidden.length > 0 && <section className="x-section"><h3>Weaker connections not drawn <span>{hidden.length}</span></h3>
        {hidden.slice(0, 16).map(edge => <button key={edgeKey(edge.from, edge.to)} className="x-link" onClick={() => onSelect({ type: "edge", from: edge.from, to: edge.to })}>
          <span>{edge.from === node.id ? `→ ${nodeById.get(edge.to)?.name}` : `← ${nodeById.get(edge.from)?.name}`}</span><small>{edge.count.toLocaleString()}</small></button>)}</section>}
      <div className="x-actions"><button className="button" onClick={() => node.scope && onOpenScope(node.scope)}><Layers size={13} />Open</button></div>
    </div>;
  }
  if (selected?.type === "node") {
    if (!concept) return <div className="x-inspector-body"><header className="x-inspector-head"><span className="x-kicker">Concept</span>
      <button className="icon-button" aria-label="Clear selection" data-tip="Clear selection" onClick={onClose}><X size={14} /></button></header>
      {conceptRead.error ? <Problem compact title="Concept could not load" onRetry={conceptRead.retry}>{conceptRead.error}</Problem>
        : <p role="status">{conceptRead.loading ? "Loading concept…" : "This concept is not in the current graph."}</p>}</div>;
    const { entity } = concept;
    return <div className="x-inspector-body">
      <header className="x-inspector-head"><span className="x-kicker"><KindIcon kind={entity.kind} size={13} />{kindUi[entity.kind].singular}</span>
        <Status value={entity.verification} />
        <button className="icon-button" aria-label="Clear selection" data-tip="Clear selection" onClick={onClose}><X size={14} /></button></header>
      <h2 className="x-heading">{entity.name}</h2>
      <p className="x-where">{concept.area}</p>
      {entity.observed && <section className="x-section"><h3>Observed</h3><p>{entity.observed}</p>
        <p className="x-note-text">{entity.verification === "verified" ? "Approved by a person." : entity.extracted ? "Extracted from source; not approved intent." : "Written by a person; not yet approved."}</p></section>}
      {entity.sources.length > 0 && <section className="x-section"><h3>Evidence</h3>
        {entity.sources.map((source, index) => <button key={`${source.path}:${index}`} className="x-link mono" onClick={() => onEvidence(source.path, entity.id, index)}>
          <FileCode2 size={13} /><span>{source.path}</span><small>:{source.line}</small></button>)}</section>}
      {([{ direction: "out" as const, title: "Points to", list: concept.outgoing, count: concept.outgoingCount }, { direction: "in" as const, title: "Pointed at by", list: concept.incoming, count: concept.incomingCount }]).map(side =>
        <section key={side.direction} className={`x-section x-reach ${side.direction}`}><h3><i aria-hidden="true" />{side.title} <span>{side.count.toLocaleString()}</span></h3>
          {side.list.map(({ edge, other }) => <div className="x-rel" key={graphEdgeKey(edge)}>
            <button className="x-link" onClick={() => onReveal(other.id)}><KindIcon kind={other.kind} size={12} /><span>{other.name}</span></button>
            <button className={`text-button x-rel-label ${edge.origin}`} aria-label={`Inspect ${edge.origin === "manual" ? "authored" : "extracted"} ${edge.label} relationship with ${other.name}`}
              onClick={() => onSelect({ type: "edge", from: edge.from, to: edge.to, relationship: edge })}>{edge.label}</button></div>)}
          {!side.count && <p className="x-none">None</p>}
          {side.count > side.list.length && <button className="text-button" onClick={() => onPerspective("dependencies", entity.id)}>All {side.count.toLocaleString()} in Dependencies</button>}
        </section>)}
      <div className="x-actions">
        {perspective !== "dependencies" && <button className="button" onClick={() => onPerspective("dependencies", entity.id)}><GitBranch size={13} />Dependencies</button>}
        {perspective !== "behavior" && <button className="button" onClick={() => onPerspective("behavior", entity.id)}><Workflow size={13} />Behavior</button>}
        {perspective !== "impact" && <button className="button" onClick={() => onPerspective("impact", entity.id)}><Scan size={13} />Impact</button>}
        <button className="button" onClick={() => onPath(entity.id)}><Route size={13} />Find path</button>
        <Link className="button" href={hrefFor(workspace, "overview", entity.id)}><BookOpen size={13} />Read</Link>
        <Link className="icon-button" href={hrefFor(workspace, entity.kind, entity.id)} aria-label="Open full record" data-tip="Full record"><ArrowUpRight size={14} /></Link>
      </div>
    </div>;
  }
  if (scope) return <div className="x-inspector-body">
    <header className="x-inspector-head"><span className="x-kicker"><Layers size={13} aria-hidden="true" />{scopeNames[scope.type]}</span></header>
    <h2 className="x-heading">{scope.name}</h2>
    <section className="x-section"><p>{plural(scope.total, "concept")} · {plural(scope.children, scope.childType === "concept" ? "item" : "part")}{scope.pages > 1 ? `, ${scope.pages} pages ordered by connections` : ""}</p></section>
    <section className="x-section"><h3>Grouping basis</h3><p>{scope.basis}</p>
      <p className="x-note-text">Grouping and layout are presentation only. They never change a concept, its relationships or its approval.</p></section>
    <section className="x-section"><h3>This view</h3><dl className="x-facts">
      <dt>Drawn</dt><dd>{plural(scope.edges.length, "connection")}{scope.limits.hiddenEdges ? `; ${plural(scope.limits.hiddenEdges, "weaker connection")} (${scope.limits.hiddenRelationships.toLocaleString()} relationships) listed per node, not drawn` : ""}</dd>
      {scope.limits.externalTotal > 0 && <><dt>Outside</dt><dd>{plural(scope.limits.externalShown, "neighbour")} shown of {scope.limits.externalTotal.toLocaleString()}, {plural(scope.limits.externalRelationships, "relationship")}</dd></>}
      {scope.limits.hiddenByFilter > 0 && <><dt>Filtered</dt><dd>{plural(scope.limits.hiddenByFilter, "relationship")} hidden by filters</dd></>}
      {scope.limits.selfLoops > 0 && <><dt>Internal</dt><dd>{plural(scope.limits.selfLoops, "relationship")} inside a single node</dd></>}
      <dt>Layout</dt><dd>{scope.engine === "elk" ? "ELK layered" : "Built-in layered"}, {scope.layoutMs} ms</dd>
    </dl></section>
    <p className="x-hint">Select to inspect · double-click or Enter to open · arrows move · Backspace goes up · [ ] history</p>
  </div>;
  if (graph && "focus" in graph) return <div className="x-inspector-body">
    <header className="x-inspector-head"><span className="x-kicker"><GitBranch size={13} aria-hidden="true" />Dependencies</span></header>
    <section className="x-section"><p>Columns are hops from the focus: concepts to the right are what it depends on; to the left, what depends on it. Edges follow recorded direction.</p>
      <dl className="x-facts"><dt>Shown</dt><dd>{plural(graph.nodes.length - 1, "concept")}{graph.truncated ? ` of ${graph.total.toLocaleString()}; nearest and best connected first` : ""}</dd>
        <dt>Cycles</dt><dd>{graph.cycles ? `${plural(graph.cycles, "edge")} lie on cycles (marked with a ring)` : "None in this view"}</dd></dl></section>
    <p className="x-hint">Select a concept or a relationship to inspect it.</p>
  </div>;
  return <div className="x-inspector-body"><p className="x-hint">{perspective === "behavior" ? "Behaviour paths are read from static analysis of published source." : perspective === "impact" ? "Impact follows indexed relationships and linked intent." : "Select something to inspect it."}</p></div>;
}

function Connections({ title, direction, edges, nodeById, other, onSelect }: {
  title: string; direction: "in" | "out"; edges: ScopeEdge[]; nodeById: Map<string, ScopeNode>; other: (edge: ScopeEdge) => string; onSelect: (selection: Selection) => void;
}) {
  return <section className={`x-section x-reach ${direction}`}><h3><i aria-hidden="true" />{title} <span>{edges.length}</span></h3>
    {edges.toSorted((a, b) => b.count - a.count).slice(0, 24).map(edge => <button key={edge.id} className="x-link" onClick={() => onSelect({ type: "edge", from: edge.from, to: edge.to, relationship: edge.relationship })}>
      {nodeById.get(other(edge))?.type === "concept" ? <KindIcon kind={nodeById.get(other(edge))!.kind!} size={12} /> : <Layers size={12} aria-hidden="true" />}
      <span>{nodeById.get(other(edge))?.name}</span><small>{edge.count.toLocaleString()}</small></button>)}
    {!edges.length && <p className="x-none">None drawn</p>}</section>;
}

/* ---------- Behavior ---------- */

type BehaviorStep = { depth: number; kind: string; symbol: string; detail: string; source: { path: string; line: number; blob?: string }; conditional: boolean; inference?: string; resolution?: string; target?: string };
type BehaviorResult = { steps?: BehaviorStep[]; entryPoint?: { name: string; type: string } | null; start?: string; startSelection?: string; alternatives?: string[];
  truncated?: boolean; ordering?: string; notice?: string; incomplete?: string; sourceRevision?: string; freshness?: string; unresolved?: { detail: string }[];
  sideEffects?: unknown[]; authorization?: unknown[] };

function BehaviorPanel({ request, workspace, focus }: { request: Request; workspace: string; focus?: GraphConcept }) {
  const [from, setFrom] = useState<string | null>(null);
  const start = from ?? focus?.entity.name ?? null;
  const [result, setResult] = useState<{ key: string; data?: BehaviorResult; error?: string }>();
  useEffect(() => {
    if (!start) return;
    const controller = new AbortController();
    request<BehaviorResult>({ action: "code-intelligence", workspace, query: { operation: "path", from: start, depth: 5, steps: 60 } }, controller.signal)
      .then(data => { if (!controller.signal.aborted) setResult({ key: start, data }); })
      .catch(error => { if (!controller.signal.aborted) setResult({ key: start, error: (error as Error).message }); });
    return () => controller.abort();
  }, [request, workspace, start]);
  if (!focus) return <div className="x-panel"><Empty title="Choose a starting point">Select a route, feature or system in Systems, or search for one, then open Behavior.</Empty></div>;
  const current = result?.key === start ? result : undefined;
  const data = current?.data;
  return <div className="x-panel" aria-label="Behaviour path">
    <div className="x-panel-head"><h2>Possible path from {data?.entryPoint?.name ?? data?.start ?? start}</h2>
      <p className="x-note-text">Source order from static analysis of the published revision{data?.sourceRevision ? ` ${data.sourceRevision.slice(0, 10)}` : ""}. Steps show what the code can do, not what ran: conditional steps may not execute, and nothing here is a runtime trace or a test result.</p></div>
    {!current && <p role="status" className="x-loading">Reading code intelligence…</p>}
    {current?.error && <Problem compact title="No behaviour path">{current.error}</Problem>}
    {data?.incomplete && <p className="x-notice" role="status"><strong>Analysis is not complete.</strong> {data.incomplete}</p>}
    {data?.startSelection && <p className="x-note-text">{data.startSelection}</p>}
    {data?.steps && <ol className="x-steps">{data.steps.map((step, index) => <li key={index} className={`x-step ${step.kind}${step.conditional ? " conditional" : ""}`} style={{ "--depth": Math.min(step.depth, 8) } as CSSProperties}>
      <span className="x-step-kind">{step.kind}</span>
      <span className="x-step-detail">{step.detail}{step.target && step.kind === "call" ? <> → <code>{step.target}</code></> : null}</span>
      <small className="x-step-meta">{step.conditional ? "conditional · " : ""}{step.inference ?? step.resolution ?? ""}{step.resolution && step.inference ? ` · ${step.resolution}` : ""}</small>
      <small className="x-step-source mono">{step.source.path}:{step.source.line}</small>
    </li>)}</ol>}
    {data?.steps && !data.steps.length && <p className="x-none">No steps were recorded from this starting point.</p>}
    {data?.truncated && <p className="x-note-text">The path was cut at the step budget.</p>}
    {data?.alternatives && data.alternatives.length > 0 && <section className="x-section"><h3>Other starting points</h3>
      {data.alternatives.slice(0, 8).map(item => <button key={item} className="x-link mono" onClick={() => setFrom(item)}><Workflow size={12} /><span>{item}</span></button>)}</section>}
  </div>;
}

/* ---------- Impact ---------- */

type ImpactResult = {
  revision?: string; mapped: { id: string; name: string; kind: Kind; approved: boolean; distance: number; staleEvidence: boolean; sources: { path: string; line: number }[] }[];
  requirements: { id: string; name: string; approved: boolean; tests: unknown[]; verification: string; staleResults: boolean; signal: string; details: string[] }[];
  decisions: { id: string; name: string; kind: Kind; approved: boolean }[]; totals: { mapped: number; requirements: number; decisions: number }; note: string;
};

function ImpactPanel({ request, workspace, focus, onReveal }: { request: Request; workspace: string; focus?: GraphConcept; onReveal: (id: string) => void }) {
  const id = focus?.entity.id;
  const [result, setResult] = useState<{ id: string; data?: ImpactResult; error?: string }>();
  useEffect(() => {
    if (!id) return;
    const controller = new AbortController();
    request<ImpactResult>({ action: "change-impact", workspace, type: "entity", value: id }, controller.signal)
      .then(data => { if (!controller.signal.aborted) setResult({ id, data }); })
      .catch(error => { if (!controller.signal.aborted) setResult({ id, error: (error as Error).message }); });
    return () => controller.abort();
  }, [request, workspace, id]);
  if (!focus) return <div className="x-panel"><Empty title="Choose a concept">Select a concept in Systems, or search for one, to see what a change to it could reach.</Empty></div>;
  const current = result?.id === id ? result : undefined;
  const data = current?.data;
  const bands = new Map<number, ImpactResult["mapped"]>();
  for (const item of data?.mapped ?? []) (bands.get(item.distance) ?? bands.set(item.distance, []).get(item.distance)!).push(item);
  return <div className="x-panel" aria-label="Change impact">
    <div className="x-panel-head"><h2>Changing {focus.entity.name}</h2>
      <p className="x-note-text">Possible impact follows indexed relationships to what depends on this concept; it is not established until linked intent and tests are reviewed.</p></div>
    {!current && <p role="status" className="x-loading">Mapping impact…</p>}
    {current?.error && <Problem compact title="Impact could not load">{current.error}</Problem>}
    {data && <>
      <div className="x-bands">{[...bands].sort((a, b) => a[0] - b[0]).map(([distance, items]) => <section key={distance} className="x-band">
        <h3>{distance === 0 ? "This concept" : `${plural(distance, "step")} away`} <span>{items.length}</span></h3>
        {items.map(item => <button key={item.id} className="x-link" onClick={() => onReveal(item.id)}><KindIcon kind={item.kind} size={12} /><span>{item.name}</span>
          {item.approved && <BadgeCheck size={12} aria-label="approved" />}{item.staleEvidence && <small>stale evidence</small>}</button>)}
      </section>)}</div>
      {data.totals.mapped > data.mapped.length && <p className="x-note-text">Showing the nearest {data.mapped.length} of {data.totals.mapped.toLocaleString()} mapped concepts.</p>}
      <section className="x-section"><h3>Linked requirements <span>{data.totals.requirements}</span></h3>
        {data.requirements.map(item => <div key={item.id} className="x-impact-row"><button className="x-link" onClick={() => onReveal(item.id)}><KindIcon kind="requirement" size={12} /><span>{item.name}</span></button>
          <small>{item.approved ? "Approved" : "Not approved"} · {item.tests.length ? plural(item.tests.length, "test") : "no tests"} · {item.signal === "potential-drift" ? "potential drift" : item.signal === "stale-evidence" ? "stale evidence" : "review impact"}{item.staleResults ? " · stale results" : ""}</small></div>)}
        {!data.requirements.length && <p className="x-none">No linked requirements.</p>}</section>
      <section className="x-section"><h3>Related decisions <span>{data.totals.decisions}</span></h3>
        {data.decisions.map(item => <button key={item.id} className="x-link" onClick={() => onReveal(item.id)}><KindIcon kind="decision" size={12} /><span>{item.name}</span></button>)}
        {!data.decisions.length && <p className="x-none">No related decisions.</p>}</section>
      <p className="x-note-text">{data.note}</p>
    </>}
  </div>;
}
