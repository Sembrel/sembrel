/**
 * One loading system for the whole application.
 *
 * - Skeletons reuse the destination's real layout classes, so nothing moves when content arrives. They wait 140ms
 *   (CSS `--reveal`) before fading in, which keeps fast requests from flickering without delaying them.
 * - `Activity` is the inline acknowledgement for work in a region; `Progress` reports measured progress only.
 * - `Problem` is a recoverable failure: what happened, and the action that may fix it. It never hides behind a spinner.
 *
 * Nothing here invents progress, estimates time or decorates: placeholders are neutral fills, motion is opacity only.
 */
import { CircleAlert, RotateCw } from "lucide-react";
import type { CSSProperties, ReactNode } from "react";
import { kinds } from "../core/model.ts";
import { KindIcon, kindUi } from "./ui.tsx";

/** A neutral placeholder bar. `w` is a width (CSS length or percentage), `h` a height in px. */
export function Bone({ w, h, className = "" }: { w?: string | number; h?: number; className?: string }) {
  const style: CSSProperties = {};
  if (w !== undefined) style.width = typeof w === "number" ? `${w}px` : w;
  if (h !== undefined) style.height = `${h}px`;
  return <span className={`bone ${className}`} style={style} aria-hidden="true" />;
}

/** Lines of prose: the last is shorter, like a real paragraph. */
export function BoneText({ lines = 2, size = 10, last = "62%" }: { lines?: number; size?: number; last?: string }) {
  return <span className="bone-text" aria-hidden="true">{Array.from({ length: lines }, (_, index) =>
    <Bone key={index} h={size} w={index === lines - 1 ? last : "100%"} />)}</span>;
}

/**
 * Wraps a skeleton: announces once, is busy for assistive technology, and appears only after the reveal delay.
 * `immediate` skips the delay, for project switches where the previous project's content must disappear at once.
 */
export function Skeleton({ label, children, className = "", immediate = false, route = false, as: Tag = "div" }: Mode & {
  label: string; children: ReactNode; className?: string; as?: "div" | "section";
}) {
  return <Tag className={`skeleton-region ${className}`} data-skeleton="" data-immediate={immediate ? "" : undefined}
    data-route-skeleton={route ? "" : undefined} aria-busy="true">
    <span className="sr-only" role="status">{label}</span>
    {children}
  </Tag>;
}

/** Rows split by hairlines, shaped like the list they stand in for. */
export function SkeletonRows({ rows = 6, glyph = false, meta = true, className = "outlined" }: {
  rows?: number; glyph?: boolean; meta?: boolean; className?: string;
}) {
  return <div className={`skeleton-rows ${className}`} aria-hidden="true">
    {Array.from({ length: rows }, (_, index) => <div className="skeleton-row" key={index}>
      {glyph && <Bone w={16} h={16} className="glyph" />}
      <span className="skeleton-row-text"><Bone h={11} w={`${48 + (index * 17) % 36}%`} />{meta && <Bone h={9} w={`${22 + (index * 11) % 26}%`} />}</span>
      <Bone w={56} h={9} className="end" />
    </div>)}
  </div>;
}

function TitleBones({ action = false }: { action?: boolean }) {
  return <div className={`title-block${action ? " with-action" : ""}`} aria-hidden="true">
    <div><Bone h={20} w={180} className="title" /><BoneText lines={1} size={11} last="min(420px, 80%)" /></div>
    {action && <Bone h={28} w={132} className="control" />}
  </div>;
}

/** A small inline acknowledgement: spinner plus what is happening. Use `quiet` for secondary regions. */
export function Activity({ children, quiet = false, className = "" }: { children: ReactNode; quiet?: boolean; className?: string }) {
  return <p className={`activity${quiet ? " quiet" : ""} ${className}`} role="status"><span className="spinner" aria-hidden="true" /><span>{children}</span></p>;
}

/**
 * Measured progress. Without `max` the bar is indeterminate and says so; it never shows an invented percentage.
 * The visible text is the accessible value, so frequent updates are not announced on every change.
 */
export function Progress({ value, max, label, detail }: { value?: number; max?: number; label: string; detail?: ReactNode }) {
  const known = typeof value === "number" && typeof max === "number" && max > 0;
  const ratio = known ? Math.max(0, Math.min(1, value / max)) : 0;
  return <div className="progress" data-indeterminate={known ? undefined : ""}>
    <div className="progress-label"><span>{label}</span>{detail && <small>{detail}</small>}</div>
    <div className="progress-track" role="progressbar" aria-label={label} aria-valuemin={known ? 0 : undefined}
      aria-valuemax={known ? max : undefined} aria-valuenow={known ? value : undefined} aria-valuetext={known ? undefined : "In progress"}>
      <span style={known ? { transform: `scaleX(${ratio})` } : undefined} /></div>
  </div>;
}

/** Marks a region whose previous result stays visible while a newer one loads. */
export function Refreshing({ active, label = "Refreshing" }: { active: boolean; label?: string }) {
  return <span className="refreshing" data-active={active ? "" : undefined} role="status">
    {active && <><span className="spinner" aria-hidden="true" />{label}</>}</span>;
}

/** A recoverable failure in place of the content it blocks. Keep `title` short and put the cause in `children`. */
export function Problem({ title, children, onRetry, retryLabel = "Retry", actions, compact = false }: {
  title: string; children?: ReactNode; onRetry?: () => void; retryLabel?: string; actions?: ReactNode; compact?: boolean;
}) {
  return <div className={`problem${compact ? " compact" : ""}`} role="alert">
    <CircleAlert size={15} aria-hidden="true" />
    <div><strong>{title}</strong>{children && <div className="problem-detail">{children}</div>}
      {(onRetry || actions) && <div className="problem-actions">
        {onRetry && <button type="button" className="button" onClick={onRetry}><RotateCw size={13} aria-hidden="true" />{retryLabel}</button>}
        {actions}</div>}</div>
  </div>;
}

/* ---------- Destination skeletons, one per screen ---------- */

/** `immediate` skips the reveal delay; `route` marks a skeleton standing in for a whole destination view. */
export type Mode = { immediate?: boolean; route?: boolean };

export function AtlasSkeleton(mode: Mode) {
  return <Skeleton label="Loading product atlas" className="atlas" {...mode}>
    <div className="atlas-index" aria-hidden="true">
      <div className="atlas-index-head"><Bone h={30} w="100%" className="control" /></div>
      <div className="atlas-tree skeleton-tree">{kinds.map((kind, group) => <div className="atlas-section" key={kind}>
        <div className="atlas-group"><KindIcon kind={kind} size={13} /><span className="skeleton-group-label">{kindUi[kind].label}</span></div>
        {Array.from({ length: 4 - (group % 2) }, (_, index) => <div className="atlas-item" key={index}><Bone w={14} h={14} className="glyph" />
          <Bone h={10} w={`${52 + ((group + 1) * (index + 3) * 13) % 38}%`} /></div>)}
      </div>)}</div>
    </div>
    <div className="atlas-splitter skeleton-splitter" aria-hidden="true" />
    <div className="atlas-reader" aria-hidden="true">
      <div className="reader-bar"><Bone w={52} h={20} className="control" /><Bone w={160} h={10} /></div>
      <div className="atlas-page skeleton-reader">
        <Bone w={92} h={10} /><Bone h={26} w="58%" className="title" />
        <BoneText lines={3} size={12} last="44%" />
        <div className="skeleton-relations">{Array.from({ length: 5 }, (_, index) =>
          <div key={index}><Bone w={14} h={14} className="glyph" /><Bone h={10} w={`${30 + (index * 19) % 40}%`} /></div>)}</div>
      </div>
    </div>
  </Skeleton>;
}

export function KindSkeleton({ detail, ...mode }: Mode & { detail?: boolean }) {
  return <Skeleton label={detail ? "Loading concept" : "Loading concepts"} {...mode}>
    <TitleBones action />
    {detail ? <div className="skeleton-detail" aria-hidden="true">
      <BoneText lines={3} size={13} last="48%" />
      <div className="rail-card"><Bone w={120} h={11} /><BoneText lines={2} /></div>
      <div className="code-skeleton"><BoneText lines={5} size={9} last="36%" /></div>
    </div> : <SkeletonRows rows={8} glyph />}
  </Skeleton>;
}

/**
 * The graph keeps its frame while its data loads. The canvas states the stage that is actually running;
 * it never draws placeholder nodes, which could be mistaken for the architecture.
 */
export function GraphSkeleton({ stage = "Retrieving architecture map", ...mode }: Mode & { stage?: string }) {
  return <Skeleton label={stage} className="graph-frame" {...mode}>
    <div className="graph-toolbar" aria-hidden="true">
      <div className="graph-controls"><Bone w={96} h={28} className="control" /><Bone w={120} h={28} className="control" /><Bone w={88} h={28} className="control" /></div>
      <Bone w={200} h={28} className="control" />
    </div>
    <div className="graph-canvas graph-pending"><Activity quiet>{stage}…</Activity></div>
    <div className="graph-caption" aria-hidden="true"><Bone w={220} h={9} /></div>
  </Skeleton>;
}

export function ImpactSkeleton(mode: Mode) {
  return <Skeleton label="Loading task context" {...mode}>
    <TitleBones />
    <div className="impact-form" aria-hidden="true"><Bone w={170} h={11} />
      <div className="skeleton-inline"><Bone h={30} w="100%" className="control" /><Bone w={140} h={28} className="control" /></div>
      <Bone w={210} h={10} /></div>
  </Skeleton>;
}

export function ReviewSkeleton(mode: Mode) {
  return <Skeleton label="Loading review inbox" {...mode}>
    <TitleBones action />
    <div className="changes-grid" aria-hidden="true">
      <section>
        <div className="section-heading"><div><Bone w={110} h={14} /><Bone w={150} h={10} /></div><Bone w={190} h={28} className="control" /></div>
        <div className="proposal-list">{Array.from({ length: 3 }, (_, index) => <div className="proposal skeleton-proposal" key={index}>
          <div className="proposal-heading"><Bone w={`${36 + index * 9}%`} h={12} /><Bone w={84} h={9} /></div>
          <BoneText lines={2} size={10} last={`${40 + index * 12}%`} />
          <div className="skeleton-footer"><Bone w={120} h={9} /><span><Bone w={64} h={28} className="control" /><Bone w={112} h={28} className="control" /></span></div>
        </div>)}</div>
      </section>
      <aside className="changes-rail"><div className="rail-card"><Bone w={130} h={12} /><BoneText lines={3} /></div></aside>
    </div>
  </Skeleton>;
}

/** Coverage's table, row for row. Shared by the route transition and the report's own first load. */
export function CoverageRows({ rows = 6 }: { rows?: number }) {
  return <div className="outlined coverage-table skeleton-table" aria-hidden="true">
    <div className="coverage-row head"><span>Requirement</span><span>Status</span><span>Implementation</span><span>Tests</span></div>
    {Array.from({ length: rows }, (_, index) => <div className="coverage-row" key={index}>
      <span><Bone h={11} w={`${50 + (index * 13) % 40}%`} /><Bone h={9} w="38%" /></span>
      <span><Bone h={10} w={92} /></span><span><Bone h={18} w={`${40 + (index * 23) % 50}%`} className="chip" /></span><span><Bone h={18} w={72} className="chip" /></span>
    </div>)}
  </div>;
}

export function CoverageSkeleton(mode: Mode) {
  return <Skeleton label="Loading coverage" {...mode}><TitleBones /><CoverageRows /></Skeleton>;
}

export function SectionSkeleton({ label, lines = 3, ...mode }: Mode & { label: string; lines?: number }) {
  return <Skeleton label={label} className="section-skeleton" {...mode}>
    <Bone w={140} h={13} /><BoneText lines={lines} size={10} />
  </Skeleton>;
}

export function UnderstandingSkeleton(mode: Mode) {
  return <Skeleton label="Loading understanding" {...mode}>
    <div className="project-context" aria-hidden="true">
      <div className="context-toolbar"><Bone w={150} h={16} /></div><BoneText lines={1} size={10} last="min(380px, 80%)" />
      <div className="skeleton-stack"><Bone w={260} h={10} /><SkeletonRows rows={5} meta={false} /></div>
    </div>
  </Skeleton>;
}

/** Settings, members, connections: stacked cards that hold their place while independent data loads. */
export function CardsSkeleton({ label, cards = 3, aside = true, ...mode }: Mode & { label: string; cards?: number; aside?: boolean }) {
  return <Skeleton label={label} {...mode}>
    <TitleBones />
    <div className={aside ? "settings-grid" : "skeleton-stack"} aria-hidden="true">
      <div>{Array.from({ length: cards }, (_, index) => <div className="rail-card settings-card" key={index}>
        <div className="rail-label"><Bone w={16} h={16} className="glyph" /><Bone w={`${28 + index * 9}%`} h={12} /></div>
        <BoneText lines={2 + (index % 2)} size={10} />
      </div>)}</div>
      {aside && <aside><div className="rail-card settings-card"><Bone w={120} h={12} /><BoneText lines={3} /></div></aside>}
    </div>
  </Skeleton>;
}

/** Picks the skeleton for a destination view. Unknown views get a content-page skeleton, never a blank region. */
export function ViewSkeleton({ view, entity, ...mode }: Mode & { view: string; entity?: boolean }) {
  switch (view) {
    case "overview": return <AtlasSkeleton {...mode} />;
    case "graph": return <GraphSkeleton {...mode} />;
    case "impact": return <ImpactSkeleton {...mode} />;
    case "changes": return <ReviewSkeleton {...mode} />;
    case "coverage": return <CoverageSkeleton {...mode} />;
    case "understanding": return <UnderstandingSkeleton {...mode} />;
    case "settings": return <CardsSkeleton label="Loading settings" cards={4} {...mode} />;
    case "members": return <CardsSkeleton label="Loading members" cards={2} {...mode} />;
    case "integrations": case "github": case "linear": return <CardsSkeleton label="Loading connections" cards={3} aside={false} {...mode} />;
    case "project-context": return <CardsSkeleton label="Loading project context" cards={2} aside={false} {...mode} />;
    case "account": return <CardsSkeleton label="Loading account" cards={2} aside={false} {...mode} />;
    default:
      if ((kinds as readonly string[]).includes(view)) return <KindSkeleton detail={entity} {...mode} />;
      return <CardsSkeleton label="Loading view" cards={2} aside={false} {...mode} />;
  }
}
