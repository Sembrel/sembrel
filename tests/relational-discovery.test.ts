import assert from "node:assert/strict";
import { test } from "node:test";
import { checkSupports, classify, mine, type Sample } from "../eval/relational-discovery.ts";

function sample(id: string, prefix: string): Sample {
  const evidence = [{ path: `${id}.ts`, line: 4, blob: id }];
  const role = (value: string) => `value:${prefix}-${value}`;
  return { id, blob: id, observations: [
    { relation: "edge", roles: [role("a"), role("b")], evidence },
    { relation: "use", roles: [role("b")], evidence },
    { relation: "yield", roles: [role("a")], evidence },
  ] };
}

test("a learned abstraction preserves repeated roles across renames and abstains on ungrounded matches", () => {
  const a = sample("a", "first"), b = sample("b", "second"), c = sample("c", "third");
  const report = mine([a, b]);
  assert.equal(report.definitions.length, 1);
  const [definition] = report.definitions;
  assert.equal(classify(definition, c).status, "conditional");
  assert.deepEqual(mine([b, a]).definitions[0].atoms, definition.atoms);
  c.observations[2].roles[0] = "value:unrelated";
  assert.equal(classify(definition, c).status, "unresolved");
  const noEvidence = sample("d", "fourth");
  noEvidence.observations[1].evidence = [];
  assert.equal(classify(definition, noEvidence).status, "unresolved");
  assert.deepEqual(checkSupports(definition, new Map([["a", "changed"], ["b", "b"]])),
    { status: "tentative", present: ["b"], stale: ["a"] });
  assert.equal(mine([a, { ...b, blob: a.blob }]).definitions.length, 0);
});
