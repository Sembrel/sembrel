import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import type { BehaviorSummary } from "../core/behavior-summary.ts";
import { loadSummary, saveSummary, summaryProfile, summaryRevision } from "../core/behavior-summary-cache.ts";
import { runIntelligenceStep } from "../core/intelligence-jobs.ts";
import { intelligenceState } from "../core/intelligence-state.ts";
import { inspectIntelligence } from "../core/intelligence-synthesis.ts";
import { syncRepo } from "../core/service.ts";
import { Store } from "../core/store.ts";
import { coldWorkspace } from "./cold-start.ts";

const script = fileURLToPath(import.meta.url);
type Response = Partial<BehaviorSummary> & { incomplete?: string; sourceRevision?: string; metrics?: { derived: number; reused: number };
  persistence?: { status: string; artifactId?: string; invalidation?: { reason: string } } };
const root = { path: "entry.js", name: "entry" };
const fixtures = {
  "entry.js": "import { relay } from './relay.js'; export function entry(o, on) { return relay(o, on); }",
  "relay.js": "import { leaf } from './leaf.js'; export function relay(o, on) { return leaf(o, on); }",
  "leaf.js": "export function leaf(o, on) { if (on) o.flag = true; }",
  "other.js": "export function other(a) { return a; }",
  "unrelated.js": "export function note() { return 1; }",
  "missing.js": "import { late } from './late.js'; export function missing(a) { return late(a); }",
  "cycle.js": "export function cycle(a) { return cycle(a); }",
  "race.js": "export function race(a) { return a; }",
};

export async function evaluatePersistence() {
  const protocol = readFileSync(new URL("./research/checkpoint-7/protocol.md", import.meta.url), "utf8").replaceAll("\r\n", "\n");
  assert.equal(createHash("sha256").update(protocol).digest("hex"), "6f9b74f8ddabda86408d95ee81710e638627c1f46ec0d771e479b3f7868285ba");
  const scratch = mkdtempSync(join(tmpdir(), "sembrel-summary-eval-")), database = join(scratch, "summary.sqlite");
  try {
    const setup = coldWorkspace(fixtures, database);
    const { store, workspace } = setup;
    const elapsed = (from: number) => performance.now() - from;
    const run = promisify(execFile);
    const child = async (from: string) => {
      const started = performance.now();
      const { stdout } = await run(process.execPath, [script, "--worker", database, workspace, from], { timeout: 30_000 });
      return { ...JSON.parse(stdout) as { response: Response; queryMs: number; openMs: number; warmMs: number; peakRss: number }, processMs: elapsed(started) };
    };
    const counts = () => ({ rows: Number(store.get("SELECT count(*) AS n FROM intel_behavior_summaries WHERE workspace_id=?", workspace)?.n),
      payloadBytes: Number(store.get("SELECT coalesce(sum(length(CAST(payload AS BLOB))),0) AS n FROM intel_behavior_summaries WHERE workspace_id=?", workspace)?.n),
      pages: Number(store.get("PRAGMA page_count")?.page_count), pageSize: Number(store.get("PRAGMA page_size")?.page_size) });
    const ask = (from: string) => setup.ask({ operation: "summary", from }) as Response;
    const change = (path: string, text: string) => { writeFileSync(join(setup.root, path), text); syncRepo(store, workspace); };
    const publish = () => {
      const started = performance.now();
      for (let slice = 0; slice < 8 && !summaryRevision(store, workspace); slice++)
        runIntelligenceStep(store, workspace, { files: 1000, links: 1000, ms: 10_000 });
      assert.ok(summaryRevision(store, workspace));
      return elapsed(started);
    };
    try {
      const baseline = counts();
      const first = await child("entry.js#entry"), reopened = await child("entry.js#entry");
      assert.equal(first.response.persistence?.status, "stored");
      assert.equal(first.response.metrics?.derived, 3);
      assert.equal(reopened.response.persistence?.status, "reused");
      assert.equal(reopened.response.metrics?.derived, 0);
      assert.deepEqual(reopened.response.paths, first.response.paths);
      assert.equal(first.response.paths?.[0].conditions[0].argument, 1);
      assert.equal(first.response.paths?.[0].exit.kind, "unresolved");
      assert.equal(first.response.paths?.[0].effects[0].calls.length, 2);
      assert.equal(ask("other.js#other").persistence?.status, "stored");
      const semanticVersions = ["compiler", "contractPack", "rules"] as const;
      const previousRevision = summaryRevision(store, workspace)!;
      const previous = loadSummary(store, workspace, root);
      assert.ok(previous && "summary" in previous);
      for (const field of semanticVersions) {
        const profile = { ...summaryProfile, [field]: "previous-version" };
        assert.equal(saveSummary(store, workspace, previousRevision, previous.summary, profile).status, "stored");
        const refreshed = ask("entry.js#entry");
        assert.equal(refreshed.persistence?.status, "recomputed");
        assert.deepEqual(refreshed.persistence?.invalidation, { reason: "semantic-profile", changed: [field] });
        assert.equal(refreshed.metrics?.derived, 3);
      }
      change("unrelated.js", "export function note() { return 2; }");
      assert.ok(ask("entry.js#entry").incomplete);
      assert.equal(saveSummary(store, workspace, previousRevision, previous.summary).status, "superseded");
      runIntelligenceStep(store, workspace, { files: 1, links: 1, ms: 10_000 });
      assert.equal(intelligenceState(store, workspace, false).freshness, "partial");
      assert.ok(ask("entry.js#entry").incomplete);
      const unrelatedRefreshMs = publish();
      const unrelated = await child("entry.js#entry");
      assert.equal(unrelated.response.persistence?.artifactId, first.response.persistence?.artifactId);
      assert.notEqual(unrelated.response.sourceRevision, first.response.sourceRevision);
      change("leaf.js", "export function leaf(o, on) { if (on) throw o; }");
      const relevantRefreshMs = publish();
      assert.equal(saveSummary(store, workspace, previousRevision, previous.summary).status, "superseded");
      const relevant = await child("entry.js#entry");
      assert.equal(relevant.response.persistence?.status, "recomputed");
      assert.deepEqual(relevant.response.persistence?.invalidation?.reason, "dependencies");
      assert.equal(relevant.response.paths?.[0].exit.kind, "throw");
      assert.notEqual(relevant.response.paths?.[0].exit.source.blob, first.response.paths?.[0].exit.source.blob);
      assert.equal(ask("other.js#other").persistence?.status, "reused");
      assert.equal(ask("missing.js#missing").persistence?.status, "stored");
      assert.equal(ask("missing.js#missing").paths?.[0].exit.kind, "unresolved");
      change("late.js", "export function late(a) { return a; }");
      publish();
      assert.equal(ask("missing.js#missing").persistence?.status, "recomputed");
      assert.equal(ask("missing.js#missing").paths?.[0].exit.kind, "return");
      assert.equal(ask("cycle.js#cycle").persistence?.status, "unsupported");
      assert.equal(ask("cycle.js#cycle").paths?.[0].exit.kind, "unresolved");
      assert.equal(store.get("SELECT 1 FROM intel_behavior_summaries WHERE workspace_id=? AND name='cycle'", workspace), undefined);
      await run(process.execPath, [script, "--interrupt", database, workspace, "race.js#race"], { timeout: 30_000 });
      assert.equal(store.get("SELECT 1 FROM intel_behavior_summaries WHERE workspace_id=? AND name='race'", workspace), undefined);
      const paired = await Promise.all([child("race.js#race"), child("race.js#race")]);
      assert.ok(paired.every(result => ["stored", "reused"].includes(result.response.persistence?.status ?? "")));
      assert.equal(store.get("SELECT count(*) AS n FROM intel_behavior_summaries WHERE workspace_id=? AND name='race'", workspace)?.n, 1);
      assert.equal((await child("race.js#race")).response.persistence?.status, "reused");
      // Granularity diagnostic outside the frozen score. Isolate an edit elsewhere in the same source file.
      change("leaf.js", "export function leaf(o, on) { if (on) throw o; }\nexport function localNote() { return 3; }");
      publish();
      const sameFileDiagnostic = await child("entry.js#entry");
      assert.equal(sameFileDiagnostic.response.persistence?.status, "recomputed");
      assert.equal(sameFileDiagnostic.response.paths?.[0].exit.kind, "throw");
      change("entry.js", "export function entry(o) { return o; }");
      publish();
      const direct = await child("entry.js#entry");
      assert.equal(direct.response.persistence?.status, "recomputed");
      assert.equal(direct.response.metrics?.derived, 1);
      assert.equal(direct.response.paths?.[0].exit.kind, "return");
      return { first, reopened, unrelated, relevant, concurrent: paired, unrelatedRefreshMs, relevantRefreshMs, initialIndexMs: setup.indexMs,
        initialRefreshMs: setup.analysisMs, baseline, final: counts(), testedProfiles: semanticVersions, sameFileDiagnostic, direct };
    } finally { setup.dispose(); }
  } finally { rmSync(scratch, { recursive: true, force: true }); }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  if (process.argv[2] === "--worker" || process.argv[2] === "--interrupt") {
    const [, , , database, workspace, from] = process.argv;
    const start = performance.now(), store = new Store(database);
    try {
      if (process.argv[2] === "--interrupt") store.transaction(() => {
        const result = inspectIntelligence(store, workspace, { operation: "summary", from }) as Response;
        assert.equal(result.persistence?.status, "stored");
        process.exit(0); // Deliberately leave the outer SQLite transaction uncommitted.
      });
      const opened = performance.now(), response = inspectIntelligence(store, workspace, { operation: "summary", from });
      const returned = performance.now();
      inspectIntelligence(store, workspace, { operation: "summary", from });
      console.log(JSON.stringify({ response, openMs: opened - start, queryMs: returned - opened, warmMs: performance.now() - returned,
        peakRss: process.resourceUsage().maxRSS * 1024 }));
    } finally { store.close(); }
  } else console.log(JSON.stringify(await evaluatePersistence()));
}
