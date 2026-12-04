import assert from "node:assert/strict";
import test from "node:test";
import { graphTitleScope, stickyGraphTitle } from "../core/graph-titles.ts";
import type { GroupBox } from "../core/graph.ts";

const counts = { feature: 0, system: 100, requirement: 0, decision: 0 };
const section = { name: "Editor", x: 20, y: 104, width: 760, height: 650, head: 44, total: 100, counts, examples: [] };
const block = { ...section, name: "Browser", section: "Editor", x: 30, y: 155, width: 740, height: 580, kind: "system" as const };
const area: GroupBox = { id: "area:editor", x: 0, y: 0, width: 800, height: 780, scale: 1, sections: [section], subgroups: [block] };

test("sticky titles stay inside the visible owner and use a gap above the concept grid", () => {
  const view = { x: 40, y: 78, width: 210, height: 150 };
  const scope = graphTitleScope([area], view, 2)!;
  assert.equal(scope.section, section);
  assert.equal(scope.block, block);
  const pin = stickyGraphTitle(scope, view, 2, false, 3)!;
  assert.ok(pin.x >= view.x && pin.y >= view.y);
  assert.ok(pin.x + pin.width <= view.x + view.width);
  assert.ok(pin.y + pin.height <= section.y || pin.y >= section.y + 12, "never covers the section heading");
  assert.ok(pin.y + pin.height <= block.y);
  assert.ok(pin.height * 2 === 26, "the badge keeps its screen-space height at any zoom");
  assert.equal(stickyGraphTitle(scope, { ...view, y: 175 }, 2, true, 3), undefined, "a packed grid keeps the caption instead");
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
