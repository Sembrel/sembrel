import { CARD } from "./graph.ts";
import type { Box, GroupBox } from "./graph.ts";

type Section = GroupBox["sections"][number];
type Block = GroupBox["subgroups"][number];
export type TitleScope = { area: GroupBox; section?: Section; block?: Block };
export const GRAPH_TITLE_HEIGHT = 26;

const right = (box: Box) => box.x + box.width;
const bottom = (box: Box) => box.y + box.height;

function intersection(a: Box, b: Box) {
  const x = Math.max(a.x, b.x), y = Math.max(a.y, b.y);
  return { x, y, width: Math.max(0, Math.min(right(a), right(b)) - x), height: Math.max(0, Math.min(bottom(a), bottom(b)) - y) };
}

/** Prefer the frame under the camera. Keep a previous frame across gutters or a small zoom reversal. */
function visibleFrame<T extends Box>(frames: readonly T[], view: Box, zoom: number, previous?: T, accept: (frame: T) => boolean = () => true) {
  const cx = view.x + view.width / 2, cy = view.y + view.height / 2;
  let closest: T | undefined, best = 0;
  for (const frame of frames) {
    if (!accept(frame)) continue;
    const part = intersection(frame, view);
    const held = frame === previous;
    if (part.width * zoom < (held ? 98 : 122) || part.height * zoom < (held ? 42 : 56)) continue;
    if (cx >= frame.x && cx <= right(frame) && cy >= frame.y && cy <= bottom(frame)) return frame;
    const share = part.width * part.height / (view.width * view.height);
    if (share < (held ? 0.12 : 0.23)) continue;
    const score = share + (held ? 0.08 : 0);
    if (score > best) { closest = frame; best = score; }
  }
  return closest;
}

export function graphTitleScope(areas: readonly GroupBox[], view: Box, zoom: number, previous?: TitleScope, framed?: (area: GroupBox) => boolean): TitleScope | undefined {
  const area = visibleFrame(areas, view, zoom, previous?.area);
  if (!area) return;
  const last = previous?.area === area ? previous : undefined;
  if (framed && !framed(area)) return last && !last.section && !last.block ? last : { area };
  const section = visibleFrame(area.sections, view, zoom, last?.section);
  const block = visibleFrame(area.subgroups, view, zoom, last?.block,
    block => Boolean(block.name) && (!section || block.section === section.name));
  return last && last.section === section && last.block === block ? last : { area, section, block };
}

/**
 * Pin the breadcrumb to the top of the innermost container whose own heading has left the view. The header is a layered
 * overlay: it floats above concept rows rather than waiting for clear space, so a dense container never loses its name.
 */
export function stickyGraphTitle(scope: TitleScope, view: Box, zoom: number, held: boolean, level: number): Box | undefined {
  const inset = 8 / zoom;
  const readable = (frame: Box, head: number, area = false) => {
    const tolerance = held ? 4 / zoom : 0;
    return frame.x >= view.x + tolerance && frame.y >= view.y + tolerance && frame.x + 78 / zoom <= right(view) &&
      frame.y + 22 / zoom <= bottom(view) && frame.width * zoom >= 78 &&
      (area ? level === 0 || zoom >= 11 / 24 : head * zoom >= 22);
  };
  const { area, section, block } = scope;
  const owner = block && !readable(block, block.head) ? block :
    section && !readable(section, section.head) ? section :
    !readable(area, CARD.head, true) ? area : null;
  if (!owner) return;
  const part = intersection(owner, view);
  // A sliver of a container is not "meaningfully visible"; the scope's own thresholds normally rule this out first.
  if (part.width * zoom < 96 || part.height * zoom < GRAPH_TITLE_HEIGHT + 16) return;
  return { x: part.x + inset, y: part.y + inset, width: Math.min(part.width - inset * 2, 420 / zoom), height: GRAPH_TITLE_HEIGHT / zoom };
}
