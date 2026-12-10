import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { DatabaseSync } from "node:sqlite";
import { loadSummary, saveSummary, summaryProfile, summaryRevision } from "../core/behavior-summary-cache.ts";
import { inspectIntelligence } from "../core/intelligence-synthesis.ts";
import { migrations } from "../core/migrations.ts";
import { Store } from "../core/store.ts";
import { evaluatePersistence } from "../eval/cognition-summary-persistence.ts";
import { coldWorkspace } from "../eval/cold-start.ts";

test("published summary artifacts survive processes, track semantic dependencies and reject partial revisions", async () => {
  await evaluatePersistence();
});

test("identical source evidence cannot share a summary across repositories in one database", () => {
  const parent = mkdtempSync(join(tmpdir(), "sembrel-summary-isolation-"));
  const files = { "entry.js": "export function entry(o) { return o; }" };
  const db = join(parent, "isolation.sqlite");
  try {
    const left = coldWorkspace(files, db);
    try {
      const right = coldWorkspace(files, db);
      try {
        const request = { operation: "summary", from: "entry.js#entry" } as const;
        for (const repo of [left, right]) assert.equal((repo.ask(request).persistence as { status: string }).status, "stored");
        for (const repo of [left, right]) assert.equal((repo.ask(request).persistence as { status: string }).status, "reused");
      } finally { right.dispose(); }
    } finally { left.dispose(); }
  } finally { rmSync(parent, { recursive: true, force: true }); }
});

test("derived strings stay opaque through aliases, transitive effects, both knowledge profiles and persistence", () => {
  const shaped = "AK" + "IA" + "0".repeat(16);
  const contextual = "example-password-used-only-in-this-fixture";
  const project = coldWorkspace({
    "direct.ts": `export function direct(flag) {
      const password = ${JSON.stringify(contextual)};
      if (flag) return password;
      return ${JSON.stringify(shaped)};
    }`,
    "entry.ts": "import { leaf } from './leaf.ts'; export function entry(o, run) { return leaf(o, run); }",
    "leaf.ts": `export function leaf(o, run) {
      const captured = ${JSON.stringify(shaped)};
      if (run) { o.value = captured; return 1; }
      return captured;
    }`,
    "keyed.ts": `const table = new Map(); export function keyed() {
      const prior = table.get(${JSON.stringify(contextual)});
      if (prior !== undefined) return prior;
      table.set(${JSON.stringify(contextual)}, 7); return 7;
    }`,
    "closure.ts": `export function factory() {
      const captured = ${JSON.stringify(contextual)};
      return () => captured;
    }`,
  });
  const digest = createHash("sha256").update(contextual).digest("hex");
  const safe = (value: unknown) => {
    const encoded = JSON.stringify(value);
    assert.ok([shaped, contextual, digest].every(secret => !encoded.includes(secret)), "derived disclosure leaked synthetic data");
  };
  try {
    for (const knowledge of [undefined, "baseline", "ecma262-2025"] as const) {
      const direct = project.ask({ operation: "summary", from: "direct.ts#direct", knowledge });
      safe(direct);
      const entry = project.ask({ operation: "summary", from: "entry.ts#entry", knowledge });
      safe(entry);
      const paths = entry.paths as { effects: { key: string; value: object; calls: object[] }[]; exit: { value: object } }[];
      const effect = paths.flatMap(path => path.effects)[0];
      assert.equal(effect.key, "value");
      assert.equal(effect.calls.length, 1);
      assert.deepEqual(effect.value, { kind: "opaque-literal", type: "string", ref: 1 });
      assert.deepEqual(paths.find(path => !path.effects.length)?.exit.value, effect.value);
      const values = (direct.paths as { exit: { value: { ref: number } } }[]).map(path => path.exit.value.ref);
      assert.deepEqual(new Set(values), new Set([1, 2]));
    }
    const keyed = project.ask({ operation: "summary", from: "keyed.ts#keyed", knowledge: "ecma262-2025" });
    safe(keyed);
    assert.match(JSON.stringify(keyed), /opaque-string:1/);
    const detailed = project.ask({ operation: "concepts", from: "keyed.ts#keyed", includeFacts: true });
    safe(detailed);
    assert.match(JSON.stringify(detailed), /opaque-string:1/);
    const closure = project.ask({ operation: "summary", from: "closure.ts#factory", knowledge: "ecma262-2025" });
    safe(closure);
    assert.equal((closure.paths as { exit: { kind: string } }[])[0].exit.kind, "unresolved");
    for (const row of project.store.all("SELECT payload FROM intel_behavior_summaries")) safe(row);
    const ref = { path: "entry.ts", name: "entry" };
    const prior = loadSummary(project.store, project.workspace, ref);
    assert.ok(prior && "summary" in prior);
    const revision = summaryRevision(project.store, project.workspace)!;
    assert.equal(saveSummary(project.store, project.workspace, revision, prior.summary,
      { ...summaryProfile, disclosure: "prior-test-policy" }).status, "stored");
    const refreshed = project.ask({ operation: "summary", from: "entry.ts#entry" });
    safe(refreshed);
    assert.deepEqual((refreshed.persistence as { invalidation: object }).invalidation,
      { reason: "semantic-profile", changed: ["disclosure"] });
  } finally { project.dispose(); }
});

test("a database upgrade discards legacy summaries and rejects an older connection's writes", () => {
  const parent = mkdtempSync(join(tmpdir(), "sembrel-summary-disclosure-")), db = join(parent, "legacy.sqlite");
  const shaped = "AK" + "IA" + "1".repeat(16);
  try {
    const project = coldWorkspace({ "entry.ts": `export function entry() { return "${shaped}"; }` }, db);
    const { workspace } = project;
    try {
      const query = { operation: "summary", from: "entry.ts#entry" } as const;
      const initial = project.ask(query);
      assert.ok(!JSON.stringify(initial).includes(shaped));
      const stale = new DatabaseSync(db);
      try {
        const disclosureMigration = migrations.findIndex(migration => migration.includes("DROP TABLE intel_behavior_summaries;"));
        assert.ok(disclosureMigration > 0);
        // Recreate the historical schema before exercising a normal Store upgrade.
        stale.exec(`PRAGMA journal_mode=WAL;
          DROP INDEX intel_entries_name;
          DROP INDEX intel_entries_type;
          ALTER TABLE intel_edges DROP COLUMN site;
          DROP TABLE intel_behavior_summaries;`);
        stale.exec(migrations[disclosureMigration - 1]);
        stale.exec(`PRAGMA user_version=${disclosureMigration}`);
        const oldProfile = JSON.stringify({ ...summaryProfile, format: 1 });
        const oldPayload = JSON.stringify({ literal: shaped });
        const insert = () => stale.prepare("INSERT INTO intel_behavior_summaries VALUES (?,?,?,?,?,?,?,?)")
          .run(workspace, "entry.ts", "entry", oldProfile, "obsolete", 1, null, oldPayload);
        insert();
        const upgraded = new Store(db);
        try {
          assert.equal(upgraded.get("SELECT count(*) AS count FROM intel_behavior_summaries")?.count, 0);
          assert.throws(insert, /CHECK constraint/);
          const response = inspectIntelligence(upgraded, workspace, { ...query, knowledge: "ecma262-2025" });
          assert.ok(!JSON.stringify(response).includes(shaped));
          const clean = upgraded.get("SELECT profile,payload FROM intel_behavior_summaries")!;
          assert.ok(!String(clean.payload).includes(shaped));
          // A valid digest and current profile cannot make an unprojected response readable.
          const forged = String(clean.payload).replace(/\{"kind":"opaque-literal","type":"string","ref":1\}/, JSON.stringify({ literal: shaped }));
          assert.ok(forged.includes(shaped));
          const stamp = createHash("sha256").update(String(clean.profile)).update("\0").update(forged).digest("hex");
          upgraded.run("UPDATE intel_behavior_summaries SET artifact_id=?,payload=?", stamp, forged);
          const result = inspectIntelligence(upgraded, workspace, query) as { persistence: { invalidation: object } };
          assert.deepEqual(result.persistence.invalidation, { reason: "invalid-artifact" });
          assert.ok(!JSON.stringify(result).includes(shaped));
          assert.ok(!String(upgraded.get("SELECT payload FROM intel_behavior_summaries")?.payload).includes(shaped));
        } finally { upgraded.close(); }
      } finally { stale.close(); }
      const reopened = new Store(db);
      try {
        const response = inspectIntelligence(reopened, workspace, query) as { persistence: { status: string } };
        assert.equal(response.persistence.status, "reused");
        assert.ok(!JSON.stringify(response).includes(shaped));
        const cli = execFileSync(process.execPath, ["bin/sembrel.js", "--db", db, "--workspace", workspace,
          "intelligence", "summary", "entry.ts#entry", "--knowledge", "ecma262-2025", "--json"],
        { encoding: "utf8", timeout: 20_000, env: { ...process.env, SEMBREL_MODE: "local" } });
        assert.ok(!cli.includes(shaped));
        assert.equal(JSON.parse(cli).paths[0].exit.value.kind, "opaque-literal");
      } finally { reopened.close(); }
    } finally { project.dispose(); }
  } finally { rmSync(parent, { recursive: true, force: true }); }
});
