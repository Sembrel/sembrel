import assert from "node:assert/strict";
import sharp from "sharp";
import type { Cdp } from "./cdp.ts";

type Candidate = { x: number; y: number; dx: number; dy: number; length: number; stroke: number };
type RowSample = { left: number; top: number; right: number; bottom: number };
type Probe = { errors: string[]; candidates: Candidate[]; rowSamples: RowSample[]; edges: number; mixed: number; cards: number; rows: number; compact: number };
type Evaluate = <T>(expression: string) => Promise<T>;

/** Check actual screen coordinates, then compare the rendered arrow against the same frame with its marker removed. */
export async function checkGraphGeometry(evaluate: Evaluate, client: Cdp, screenshot: Buffer) {
  const probe = await evaluate<Probe>(`(() => {
    const canvas = document.querySelector('.graph-canvas').getBoundingClientRect();
    const errors = [], candidates = [];
    const nodes = new Map([...document.querySelectorAll('.react-flow__node[data-id]')].map(node =>
      [node.dataset.id, node.querySelector('.concept-face') || node]));
    const close = (a, b) => Math.abs(a - b) <= 1.4;
    const inside = (r, x, y) => x >= r.left && x <= r.right && y >= r.top && y <= r.bottom;
    function boundary(point, next, box) {
      const { x, y } = point;
      const dx = x - next.x, dy = y - next.y;
      const sides = [[box.left, x, dx, 1], [box.right, x, dx, -1], [box.top, y, dy, 1], [box.bottom, y, dy, -1]];
      if (x < box.left - 1.4 || x > box.right + 1.4 || y < box.top - 1.4 || y > box.bottom + 1.4) return false;
      return sides.some(([at, value, delta, sign]) => close(at, value) && delta * sign > 0);
    }
    const paths = [...document.querySelectorAll('.sema-path')];
    let mixed = 0;
    for (const [i, path] of paths.entries()) {
      const source = nodes.get(path.dataset.source)?.getBoundingClientRect();
      const target = nodes.get(path.dataset.target)?.getBoundingClientRect();
      const marker = document.getElementById(path.getAttribute('marker-end')?.slice(5, -1));
      if (!source || !target || !marker) { errors.push('Unresolved endpoint or marker at edge ' + i); continue; }
      if (path.closest('.mixed')) {
        const from = nodes.get(path.dataset.source).classList.contains('concept-face');
        const to = nodes.get(path.dataset.target).classList.contains('concept-face');
        if (from === to) errors.push('Mixed edge must join a concept and an area');
        mixed++;
      }
      if (marker.getAttribute('orient') !== 'auto' || marker.getAttribute('markerUnits') !== 'strokeWidth' ||
          marker.getAttribute('overflow') !== 'visible' || marker.getAttribute('refX') !== '8' || marker.getAttribute('refY') !== '4')
        errors.push('Incorrect marker geometry');
      const transform = path.getScreenCTM();
      const scale = Math.hypot(transform.a, transform.b);
      const length = path.getTotalLength();
      const sample = Math.min(length / 12, 1.2 / scale);
      const at = n => path.getPointAtLength(n).matrixTransform(transform);
      const start = at(0), end = at(length), before = at(length - sample);
      if (!boundary(start, at(sample), source)) errors.push('Source misses its outward boundary at edge ' + i);
      if (!boundary(end, before, target)) errors.push('Target misses its inward boundary at edge ' + i);
      const stroke = parseFloat(getComputedStyle(path).strokeWidth) * scale;
      const head = stroke * Number(marker.getAttribute('markerWidth'));
      if (head < 5 || head > 17) errors.push('Arrow outside intended pixel range at edge ' + i);
      const norm = Math.hypot(end.x - before.x, end.y - before.y);
      const dx = (end.x - before.x) / norm, dy = (end.y - before.y) / norm;
      const px = end.x - dx * head * 0.65, py = end.y - dy * head * 0.65;
      const hit = document.elementFromPoint(px, py);
      const overlay = hit?.closest('.graph-inspector,.graph-minimap,.graph-zoom,.concept-face,.sema-area.level-0') ||
        (path.closest('.bundle') && hit?.closest('.sema-area'));
      if (candidates.length < 20 && !overlay && inside(canvas, end.x, end.y) &&
          inside(canvas, px - head, py - head) && inside(canvas, px + head, py + head)) {
        candidates.push({ x: end.x, y: end.y, dx, dy, length: head, stroke });
      }
    }
    const cards = [...document.querySelectorAll('.concept-face')];
    for (const card of cards) {
      const face = card.getBoundingClientRect(), slot = card.closest('.sema-node').getBoundingClientRect();
      const icon = card.querySelector('.kind-icon').getBoundingClientRect(), text = card.querySelector('.graph-label > span:last-child').getBoundingClientRect();
      if (!close(face.left, slot.left) || !close(face.right, slot.right) || !close(face.bottom, slot.bottom) ||
          !close((icon.top + icon.bottom) / 2, (text.top + text.bottom) / 2) || text.right > face.right + 0.5)
        errors.push('Concept card or label alignment');
    }
    const rows = [...document.querySelectorAll('.graph-row-names tspan')];
    const rowSamples = [];
    for (const row of rows) {
      const { x, width } = row.getBBox();
      if (width > 194.1 || !Number.isFinite(x)) errors.push('Medium label outside row width');
      const left = Number(row.getAttribute('x')) - 10, top = Number(row.getAttribute('y')) - 17;
      const transform = row.getScreenCTM();
      const tl = new DOMPoint(left, top).matrixTransform(transform), br = new DOMPoint(left + 204, top + 34).matrixTransform(transform);
      const overlay = document.elementFromPoint(tl.x + 25, (tl.y + br.y) / 2)?.closest('.graph-inspector,.graph-minimap,.graph-zoom,.concept-face');
      if (rowSamples.length < 12 && !overlay && inside(canvas, tl.x - 2, tl.y - 2) && inside(canvas, br.x + 2, br.y + 2)) {
        rowSamples.push({ left: tl.x, top: tl.y, right: br.x, bottom: br.y });
      }
    }
    const compact = document.querySelectorAll('.sema-area.is-compact').length;
    return { errors: [...new Set(errors)], candidates, rowSamples, edges: paths.length, cards: cards.length, rows: rows.length, mixed, compact };
  })()`);
  assert.deepEqual(probe.errors, []);
  const { candidates, rowSamples, ...result } = probe;
  if (!candidates.length && !rowSamples.length) return { ...result, candidates: 0, painted: 0, labelsPainted: 0 };
  await evaluate(`(() => {
    const css = document.createElement('style'); css.id = 'check-marker-paint';
    css.textContent = '.sema-path { marker-end: none !important; } .graph-row-names { visibility: hidden !important; }'; document.head.append(css);
  })()`);
  try {
    const { data } = await client.send<{ data: string }>("Page.captureScreenshot", { format: "png" });
    const images = await Promise.all([screenshot, Buffer.from(data, "base64")].map(buffer => sharp(buffer).removeAlpha().raw().toBuffer({ resolveWithObject: true })));
    const [withMarker, withoutMarker] = images;
    const { width, height, channels } = withMarker.info;
    const differs = (x: number, y: number) => {
      const index = (y * width + x) * channels;
      return [0, 1, 2].reduce((sum, offset) => sum + Math.abs(withMarker.data[index + offset] - withoutMarker.data[index + offset]), 0) > 10;
    };
    const painted = candidates.filter(({ x, y, dx, dy, length, stroke }) => {
      for (let py = Math.max(0, Math.floor(y - length)); py < Math.min(height, y + length); py++) {
        for (let px = Math.max(0, Math.floor(x - length)); px < Math.min(width, x + length); px++) {
          const ox = px + 0.5 - x, oy = py + 0.5 - y;
          const back = -ox * dx - oy * dy, across = Math.abs(oy * dx - ox * dy);
          if (back < length * 0.2 || back > length * 0.94 || across <= stroke / 2 || across >= back / 2) continue;
          if (differs(px, py)) return true;
        }
      }
      return false;
    }).length;
    if (candidates.length) assert.ok(painted > 0, "Visible arrows must paint outside the centre line, on the incoming side of their endpoints");
    const labelsPainted = rowSamples.filter(({ left, top, right, bottom }) => {
      const ink: number[] = [];
      for (let y = Math.floor(top) - 1; y < Math.ceil(bottom) + 1; y++) {
        for (let x = Math.floor(left); x < Math.ceil(right); x++) if (differs(x, y)) ink.push(y + 0.5);
      }
      if (!ink.length) return false;
      const first = Math.min(...ink), last = Math.max(...ink);
      assert.ok(first >= top - 0.75 && last <= bottom + 0.75, "Label ink must stay inside its row");
      const offset = Math.abs((first + last - top - bottom) / 2);
      assert.ok(offset < (bottom - top) / 3, `Label ink is ${offset.toFixed(2)}px from the centre (row height ${(bottom - top).toFixed(2)}px)`);
      return true;
    }).length;
    if (rowSamples.length) assert.ok(labelsPainted > 0, "Visible medium rows must paint their labels");
    return { ...result, candidates: candidates.length, painted, labelsPainted };
  } finally {
    await evaluate("document.querySelector('#check-marker-paint')?.remove()");
  }
}
