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

/** Place one breadcrumb within its owner's visible region, using only clear space above the grid. */
export function stickyGraphTitle(scope: TitleScope, view: Box, zoom: number, held: boolean, level: number): Box | undefined {
  const gap = 6 / zoom, height = GRAPH_TITLE_HEIGHT / zoom, minimum = 122 / zoom;
  const readable = (frame: Box, head: number, area = false) => {
    const tolerance = held ? 4 / zoom : 0;
    return frame.x >= view.x + tolerance && frame.y >= view.y + tolerance && frame.x + 78 / zoom <= right(view) &&
      frame.y + 22 / zoom <= bottom(view) && frame.width * zoom >= 78 &&
      (area ? level === 0 || zoom >= 11 / 24 : head * zoom >= 22);
  };
  const { area, section, block } = scope;
  const owner = !readable(area, CARD.head, true) ? area :
    section && !readable(section, section.head) ? section :
    block && !readable(block, block.head) ? block : null;
  if (!owner) return;
  const part = intersection(owner, view);
  const left = part.x + gap, end = right(part) - gap;
  if (end - left < minimum || part.height < height + gap * 2) return;

  const limit = Math.min(bottom(part) - height - gap, part.y + 104 / zoom);
  const obstacles: Box[] = [];
  const add = (box: Box) => {
    if (right(box) > left && box.x < end && bottom(box) > part.y && box.y < limit + height) obstacles.push(box);
  };
  // The ordinary heading and its summary can share the top of the visible region with the badge.
  add({ ...area, height: Math.min(area.height, (level > 0 ? 32 : 72) / zoom) });
  for (const item of area.sections) add({ ...item, height: Math.min(item.head, (level === 1 ? 39 : 24) / zoom) });
  for (const item of area.subgroups) add(item);
  obstacles.sort((a, b) => a.x - b.x);

  // Try the top of the visible region, then the clear line under each heading that crosses it.
  const rows = [part.y + gap, ...obstacles.map(box => bottom(box) + gap)].filter(y => y >= part.y + gap && y <= limit);
  for (const y of [...new Set(rows)].sort((a, b) => a - b)) {
    let x = left;
    for (const obstacle of obstacles) {
      if (obstacle.y >= y + height || bottom(obstacle) <= y) continue;
      if (obstacle.x - gap - x >= minimum) return { x, y, width: Math.min(300 / zoom, obstacle.x - gap - x), height };
      x = Math.max(x, right(obstacle) + gap);
      if (x > end - minimum) break;
    }
    if (end - x >= minimum) return { x, y, width: Math.min(300 / zoom, end - x), height };
  }
}
