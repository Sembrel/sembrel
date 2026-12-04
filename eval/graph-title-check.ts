import assert from "node:assert/strict";
import type { Session } from "./cdp.ts";

export async function checkGraphTitles(evaluate: Session["evaluate"], strict = true) {
  const result = await evaluate<{ errors: string[]; context: boolean; pinned: boolean; depth: number; cards: number }>(`(() => {
    const canvas = document.querySelector('.graph-canvas').getBoundingClientRect();
    const location = document.querySelector('.graph-location');
    const badge = document.querySelector('.graph-sticky-title');
    const inspector = document.querySelector('.graph-inspector')?.getBoundingClientRect();
    const areas = [...document.querySelectorAll('.sema-area')];
    const context = !location.hidden && Boolean(location.textContent.trim());
    const pinned = !badge.hidden;
    const cards = [...document.querySelectorAll('.concept-face, .graph-row-names tspan')];
    const errors = [];
    const intersects = (a,b) => a.left < b.right - 1 && b.left < a.right - 1 && a.top < b.bottom - 1 && b.top < a.bottom - 1;
    const contains = (a,b) => a.left <= b.left && a.right >= b.right && a.top <= b.top && a.bottom >= b.bottom;
    if (pinned) {
      const box = badge.getBoundingClientRect();
      const owners = areas.filter(area => contains(area.getBoundingClientRect(), box));
      if (!contains(canvas, box) || !owners.length) errors.push('Pinned header leaves the visible owning container');
      if (inspector && intersects(box, inspector)) errors.push('Pinned header overlaps the inspector');
      const size = parseFloat(getComputedStyle(badge).fontSize);
      if (size < 11 || size > 15) errors.push('Pinned title font is outside the reading range');
      if (box.width < 60 || box.height < 20) errors.push('Pinned header is too small to read');
      if (!badge.lastElementChild.textContent.trim()) errors.push('Pinned header has no title');
    }
    const visible = { left: canvas.left, right: canvas.right, top: canvas.top, bottom: canvas.bottom };
    if (inspector) {
      if (canvas.width < 720) {
        if (inspector.top < canvas.top + canvas.height / 2) visible.top = inspector.bottom;
        else visible.bottom = inspector.top;
      } else if (inspector.left < canvas.left + canvas.width / 2) visible.left = inspector.right;
      else visible.right = inspector.left;
    }
    const dominant = areas.find(area => {
      const box = area.getBoundingClientRect();
      const w = Math.min(box.right, visible.right) - Math.max(box.left, visible.left);
      const h = Math.min(box.bottom, visible.bottom) - Math.max(box.top, visible.top);
      return w > 160 && h > 96 && w * h > (visible.right - visible.left) * (visible.bottom - visible.top) * .67;
    });
    if (dominant && (!context || !location.textContent.startsWith(dominant.querySelector('.area-head strong').textContent))) {
      errors.push('A dominant visible area lost its readable context');
    }
    // The persistent header itself, not only the caption: when the area's own heading is off screen, a header must show it.
    if (dominant) {
      const head = dominant.querySelector('.area-head').getBoundingClientRect();
      const headShown = head.left >= visible.left - 1 && head.top >= visible.top - 1 && head.right <= visible.right + 1 && head.bottom <= visible.bottom + 1;
      if (!headShown && !pinned) errors.push('A dominant area whose heading is off screen has no persistent header');
      if (!headShown && pinned && !badge.textContent.startsWith(dominant.querySelector('.area-head strong').textContent)) {
        errors.push('The persistent header names a different area');
      }
    }
    if (!areas.some(area => intersects(area.getBoundingClientRect(), canvas)) && (pinned || context)) {
      errors.push('Context outlived its visible container');
    }
    return { errors, context, pinned, depth: context ? location.textContent.split(' / ').length : 0, cards: cards.length };
  })()`);
  if (strict) assert.deepEqual(result.errors, []);
  return result;
}
