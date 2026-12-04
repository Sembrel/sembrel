import assert from "node:assert/strict";
import test from "node:test";
import { briefingBudgetInput, buildProjectBriefing, projectBriefing } from "../core/briefing.ts";
import type { Entity, WorkspaceData } from "../core/model.ts";
import { Store } from "../core/store.ts";

function entity(id: string, kind: Entity["kind"], overrides: Partial<Entity> = {}): Entity {
  return {
    id,
    kind,
    name: id,
    description: "",
    expected: "",
    observed: "",
    verification: "unverified",
    parentId: null,
    updatedAt: "2026-12-01T00:00:00.000Z",
    version: 1,
    sources: [],
    extracted: false,
    ...overrides,
  };
}

function data(entities: Entity[] = []): WorkspaceData {
  return {
    workspace: {
      id: "workspace-1",
      name: "Example Project",
      repo: "owner/example",
      commit: "commit-current",
      snapshot: null,
      demo: 0,
      syncedAt: "2026-12-02T00:00:00.000Z",
      team: "team-1",
      sourceMode: "committed",
    },
    entities,
    relationships: [],
    proposals: [],
    revisions: [],
    syncs: [{ commit: "commit-current", changed: 0, indexed: 10, createdAt: "2026-12-02T00:00:00.000Z" }],
  };
}

test("briefing separates source observations, approved knowledge, proposals, and missing facts", () => {
  const observation = entity("system:auth", "system", {
    name: "Authentication",
    description: "Checks the current session.",
    observed: "Reads the session cookie.",
    extracted: true,
    sources: [{ path: "src/auth.ts", line: 12, blob: "blob-auth", commit: "commit-current" }],
  });
  const requirement = entity("requirement:session", "requirement", {
    name: "Session expiry",
    expected: "Sessions expire after the approved interval.",
    verification: "verified",
  });
  const unverified = entity("requirement:draft", "requirement", { expected: "A requirement draft." });
  const pending = data([observation, requirement, unverified]);
  pending.workspace.repo = "/synthetic/private/repository";
  pending.proposals = [{
    id: "proposal-1",
    entityId: requirement.id,
    origin: "agent",
    status: "pending",
    summary: "Review a proposed expiry change.",
    patch: {},
    baseVersion: 1,
    createdAt: "2026-12-03T00:00:00.000Z",
    deferredUntil: null,
    editVersion: 0,
  }];

  const result = buildProjectBriefing(pending, { budget: "expanded" });
  const sections = Object.fromEntries(result.sections.map(section => [section.id, section.items]));
  const observed = sections.orientation.find(item => item.id === observation.id)!;
  const approved = sections.requirements.find(item => item.id === requirement.id)!;

  assert.equal(observed.classification, "observation");
  assert.equal(observed.expected, undefined);
  assert.deepEqual(observed.sources?.[0], {
    path: "src/auth.ts", line: 12, blob: "blob-auth", commit: "commit-current",
  });
  assert.equal(approved.classification, "approved-knowledge");
  assert.equal(approved.expected, requirement.expected);
  assert.equal(sections["unreviewed-knowledge"][0].classification, "unreviewed-knowledge");
  assert.equal(sections.proposals[0].classification, "unreviewed-proposal");
  assert.equal(result.project.purpose, null);
  assert.equal(result.project.repository, null);
  assert.ok(sections["open-questions"].some(item => item.id === "gap:technology-stack"));
  assert.equal(sections.freshness[0].status, "current");
});

test("preset and custom budgets are bounded and report the serialized response size", () => {
  assert.equal(briefingBudgetInput.parse("compact"), "compact");
  assert.equal(briefingBudgetInput.parse(2_100), 2_100);
  assert.throws(() => briefingBudgetInput.parse(200));
  const entries = Array.from({ length: 80 }, (_, index) => entity(`feature:${index}`, "feature", {
    name: `Feature ${index}`,
    description: "A deliberately long description that must be progressively shortened to fit the selected context budget. ".repeat(4),
    sources: [{ path: `src/features/${index}.ts`, line: index + 1, blob: `blob-${index}`, commit: "commit-current" }],
  }));
  const compact = buildProjectBriefing(data(entries), { budget: "compact" });
  const standard = buildProjectBriefing(data(entries));
  const expanded = buildProjectBriefing(data(entries), { budget: "expanded" });
  const custom = buildProjectBriefing(data(entries), { budget: 2_100 });

  for (const result of [compact, standard, expanded, custom]) {
    const serializedCharacters = JSON.stringify(result).length;
    assert.equal(result.budget.serializedCharacters, serializedCharacters);
    assert.equal(result.budget.estimatedTokens, Math.ceil(serializedCharacters / 4));
    assert.ok(result.budget.estimatedTokens <= result.budget.target);
    assert.equal(result.budget.omittedCount > 0, !result.budget.complete);
  }
  assert.equal(compact.budget.target, 500);
  assert.equal(standard.budget.target, 1_500);
  assert.equal(expanded.budget.target, 3_000);
  assert.equal(custom.budget.target, 2_100);
  assert.ok(compact.sections[0].items.length <= standard.sections[0].items.length);
  assert.ok(standard.sections[0].items.length <= expanded.sections[0].items.length);
  assert.deepEqual(buildProjectBriefing(data(entries), { budget: "compact" }), compact);
  assert.equal(buildProjectBriefing(data(entries), { budget: 400 }).budget.target, 500);
  assert.equal(buildProjectBriefing(data(entries), { budget: 20_000 }).budget.target, 12_000);
});

test("briefing is deterministic and only reports freshness as current when revisions match", () => {
  const input = data([
    entity("feature:z", "feature", { name: "Zeta" }),
    entity("feature:a", "feature", { name: "Alpha" }),
  ]);
  const first = buildProjectBriefing(input, { budget: "expanded" });
  const second = buildProjectBriefing(input, { budget: "expanded" });
  assert.deepEqual(first, second);
  assert.deepEqual(first.sections.find(section => section.id === "orientation")?.items.map(item => item.id), ["feature:a", "feature:z"]);

  input.syncs[0].commit = "commit-older";
  const stale = buildProjectBriefing(input, { budget: "expanded" });
  assert.equal(stale.sections.find(section => section.id === "freshness")?.items[0].status, "potentially-stale");
});

test("DB wrapper reads bounded rows, excludes repository data, and caches by current input", () => {
  const store = new Store(":memory:");
  try {
    store.run(`INSERT INTO workspaces(id,name,repo,commit_id,team_id,source_mode)
      VALUES ('briefing-db','Database example','/synthetic/private/project','commit-current','local','live')`);
    for (let index = 0; index < 123; index++) {
      store.run(`INSERT INTO entities(workspace_id,id,kind,name,description,expected,observed,sources,
        verification,parent_id,version,updated_at)
        VALUES ('briefing-db',?,'feature',?,'Description','','Observed',?, 'unverified',NULL,1,?)`,
      `feature:${String(index).padStart(3, "0")}`, `Feature ${String(index).padStart(3, "0")}`,
      JSON.stringify([{ path: `src/feature-${index}.ts`, line: 2, blob: `blob-${index}`, commit: "commit-current" }]),
      "2026-12-04T00:00:00.000Z");
    }
    store.run(`INSERT INTO sync_runs(workspace_id,revision_id,changed,indexed,created_at,content_snapshot)
      VALUES ('briefing-db','commit-current',1,123,'2026-12-04T00:00:00.000Z',0)`);
    store.data = () => { throw new Error("briefing wrapper must not load Store.data"); };

    const initial = projectBriefing(store, "briefing-db", { budget: "expanded" });
    assert.equal(initial.project.repository, null);
    assert.equal(initial.budget.complete, false);
    assert.ok(initial.budget.omittedCount >= 3);
    assert.ok(initial.budget.omittedIds.includes("more:feature"));
    const original = structuredClone(initial);
    initial.project.name = "mutated response";
    assert.deepEqual(projectBriefing(store, "briefing-db", { budget: "expanded" }), original);

    store.run("UPDATE entities SET expected='Approved session rule',version=2 WHERE id='feature:000'");
    assert.notDeepEqual(projectBriefing(store, "briefing-db", { budget: "expanded" }), original);
  } finally {
    store.close();
  }
});
