import assert from "node:assert/strict";
import test from "node:test";
import { graphTitleScope, stickyGraphTitle } from "../core/graph-titles.ts";
import type { GroupBox } from "../core/graph.ts";

const counts = { feature: 0, system: 100, requirement: 0, decision: 0 };
const section = { name: "Editor", x: 20, y: 104, width: 760, height: 650, head: 44, total: 100, counts, examples: [] };
const block = { ...section, name: "Browser", section: "Editor", x: 30, y: 155, width: 740, height: 580, kind: "system" as const };
const area: GroupBox = { id: "area:editor", x: 0, y: 0, width: 800, height: 780, scale: 1, sections: [section], subgroups: [block] };
const inside = (pin: { x: number; y: number; width: number; height: number }, box: { x: number; y: number; width: number; height: number }) =>
  pin.x >= box.x && pin.y >= box.y && pin.x + pin.width <= box.x + box.width && pin.y + pin.height <= box.y + box.height;

test("a dense container keeps a header pinned to the top of its visible region", () => {
  // Deep inside the block's concept rows: no clear space anywhere, every heading is above the view.
  for (const zoom of [2, 6, 18, 32]) {
    const view = { x: 200, y: 400, width: 1000 / zoom, height: 700 / zoom };
    const scope = graphTitleScope([area], view, zoom)!;
    assert.equal(scope.block, block, `zoom ${zoom}`);
    const pin = stickyGraphTitle(scope, view, zoom, false, 3)!;
    assert.ok(pin, `zoom ${zoom} keeps the header`);
    assert.ok(inside(pin, view) && inside(pin, block), `zoom ${zoom} stays inside the view and its container`);
    assert.ok(Math.abs((pin.y - view.y) * zoom - 8) < 1e-9, "same screen inset at every zoom");
    assert.ok(Math.abs(pin.height * zoom - 26) < 1e-9, "same screen height at every zoom");
  }
});

test("the header follows the container's top edge and yields to a readable inline heading", () => {
  const zoom = 2;
  const view = { x: 200, y: 140, width: 300, height: 200 }; // block heading at y 155 is on screen but cut on the left
  const pin = stickyGraphTitle(graphTitleScope([area], view, zoom)!, view, zoom, false, 3)!;
  assert.equal(pin.y, block.y + 4, "pinned at the block's own top edge");
  const whole = { x: -10, y: -10, width: 420, height: 300 }; // every heading readable in place
  assert.equal(stickyGraphTitle(graphTitleScope([area], whole, zoom)!, whole, zoom, false, 3), undefined);
});

test("context survives a small zoom reversal and switches to the next container across a boundary", () => {
  const full = { x: 40, y: 100, width: 400, height: 400 };
  const first = graphTitleScope([area], full, 1)!;
  assert.equal(graphTitleScope([area], full, 1, first), first);
  const narrow = { x: 690, y: 150, width: 260, height: 360 };
  assert.equal(graphTitleScope([area], narrow, 1), undefined);
  assert.equal(graphTitleScope([area], narrow, 1, first)?.area, area);
  const neighbour = { ...area, id: "area:neighbour", x: 820, sections: [], subgroups: [] };
  assert.equal(graphTitleScope([area, neighbour], { ...full, x: 790 }, 1, first)?.area, neighbour);
  assert.equal(graphTitleScope([area], { ...full, x: 800 }, 1, first), undefined);
});
