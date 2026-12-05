import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { inspectIntelligence } from "../core/intelligence-synthesis.ts";
import { intelligenceState } from "../core/intelligence-state.ts";
import { runIntelligenceStep } from "../core/intelligence-jobs.ts";
import { refreshIntelligence } from "../core/intelligence.ts";
import { openLiveProject, syncRepo } from "../core/service.ts";
import { Store } from "../core/store.ts";
import { conditions, harborline, truth } from "./cold-start-fixture.ts";
import type { Condition } from "./cold-start-fixture.ts";

/**
 * Cold-start intelligence benchmark: how much correct architectural and behavioural knowledge is reconstructed from
 * source alone, in a new workspace and database with no concepts, requirements, sessions or embeddings.
 *
 *   npm run eval:cold                 # fixture, conditions A–D, counterfactual, incremental refresh, restart
 *   npm run eval:cold -- --json       # machine-readable
 *   npm run eval:cold -- --repo PATH  # additionally analyse a local checkout in a throwaway database (timings only)
 *
 * Conditions E (local reasoning) and F (agent-enriched) need a local model or an agent run and are not executed here.
 */
type Json = Record<string, unknown>;
const ratio = (hit: number, total: number) => ({ hit, total, value: total ? Math.round((hit / total) * 100) / 100 : null });
const time = <T>(fn: () => T) => { const started = performance.now(); const result = fn(); return { result, ms: Math.round(performance.now() - started) }; };

export function writeProject(root: string, files: Record<string, string>) {
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
  }
}

export function finishIntelligence(store: Store, workspace: string) {
  const budget = { files: 1_000_000, links: 1_000_000, ms: 600_000 };
  const result = runIntelligenceStep(store, workspace, budget);
  if (!result || result.pending || result.linking) throw new Error("Fixture did not reach synthesis within the evaluation budget.");
  for (let slice = 0; slice < 4 && intelligenceState(store, workspace, false).status !== "ready"; slice++) {
    runIntelligenceStep(store, workspace, budget);
  }
  if (intelligenceState(store, workspace, false).status !== "ready") throw new Error("Fixture did not publish its synthesis.");
  return result;
}

/** Indexes a file set into a fresh in-memory database and returns a query function over its intrinsic analysis. */
export function coldWorkspace(files: Record<string, string>, database = ":memory:") {
  const root = mkdtempSync(join(tmpdir(), "sembrel-cold-"));
  writeProject(root, files);
  const store = new Store(database);
  const indexed = time(() => openLiveProject(store, { paths: [root], name: "cold-start" }));
  const workspace = indexed.result.id;
  const analysed = time(() => finishIntelligence(store, workspace));
  const ask = (query: Parameters<typeof inspectIntelligence>[2]) => inspectIntelligence(store, workspace, query) as Json;
  return { root, store, workspace, ask, indexMs: indexed.ms, analysisMs: analysed.ms, refresh: analysed.result, dispose: () => { store.close(); rmSync(root, { recursive: true, force: true }); } };
}

export function score(condition: Condition, options: { unguardedRenew?: boolean } = {}) {
  const project = coldWorkspace(harborline(condition, options));
  try {
    const { ask, store, workspace } = project;
    const edges = store.all("SELECT path,source,target_path,target,resolution,detail FROM intel_edges WHERE workspace_id=? AND kind IN ('calls','instantiates')", workspace);
    const single = new Set(edges.filter(edge => edge.resolution === "resolved" || edge.resolution === "inferred").map(edge => `${edge.path}#${edge.source}>${edge.target_path}#${edge.target}`));
    const expected = truth.calls.map(([from, to]) => `${from}>${to}`);
    const claimed = [...single].filter(key => !key.includes("#test: ") && !key.split(">")[0].startsWith("tests/"));
    // A claimed single-target call is correct when it is in the hand-written list or targets a declaration that the
    // caller really names: constructors, the db wrapper and error classes are checked by the names in the call detail.
    const dynamicClaims = truth.dynamicCalls.filter(([from, word]) => edges.some(edge => `${edge.path}#${edge.source}` === from && String(edge.detail).includes(word) && (edge.resolution === "resolved" || edge.resolution === "inferred")));
    const entryPoints = (ask({ operation: "entry-points", limit: 50 }).items as { name: string; type: string }[]).filter(item => item.type === "http-route").map(item => item.name);
    const features = ask({ operation: "features", limit: 30 }).features as { name: string; writes: { name: string }[]; entryPoints: { name: string }[]; tests: { test: string }[] }[];
    const names = features.map(feature => feature.name);
    const writes = Object.entries(truth.writes).map(([routeName, tables]) => {
      const path = ask({ operation: "path", from: routeName, steps: 150, depth: 6 });
      const found = new Set((path.sideEffects as { kind: string; target?: string }[]).filter(effect => effect.kind === "db-write").map(effect => effect.target));
      const guard = (path.authorization as unknown[]).length > 0;
      return { route: routeName, expected: tables, found: [...found], missing: tables.filter(table => !found.has(table)), extra: [...found].filter(table => !tables.includes(String(table))), guard,
        unresolved: (path.unresolved as unknown[]).length };
    });
    const invariants = ask({ operation: "invariants", limit: 50 }).invariants as { statement: string; level: string; exceptions: { entryPoint: string }[] }[];
    const boundary = invariants.find(item => item.statement.startsWith("Entry points that write persistent state"));
    const patterns = (ask({ operation: "patterns" }).patterns as { pattern: string }[]).map(item => item.pattern);
    const absent = truth.absentFeatures.map(term => {
      const found = ask({ operation: "search", query: term, limit: 5 });
      return { term, symbols: (found.symbols as unknown[]).length, entryPoints: (found.entryPoints as unknown[]).length, featureClaimed: names.some(name => term.includes(name) || name.includes(term.split(" ")[0])) };
    });
    const tests = condition === "C" || condition === "D" ? truth.testAssociations.map(([id, name]) => ((ask({ operation: "symbol", id }).tests as { test: string }[]) ?? []).some(item => item.test === name)) : [];
    const retry = truth.retry.map(id => (ask({ operation: "symbol", id }).behaviour as { type: string }[]).some(item => item.type === "retry"));
    const status = ask({ operation: "status" });
    const guardedFound = writes.filter(item => item.guard).map(item => item.route);
    return {
      condition, label: conditions[condition].label, inputs: conditions[condition].inputs, counterfactual: options.unguardedRenew ? "renew route registered without its session middleware" : null,
      files: (status.files as Json), symbols: status.symbols, relationships: status.relationships,
      timing: { structuralIndexMs: project.indexMs, symbolAndLinkMs: project.analysisMs },
      entryPoints: { recall: ratio(truth.routes.filter(name => entryPoints.includes(name)).length, truth.routes.length), precision: ratio(entryPoints.filter(name => truth.routes.includes(name)).length, entryPoints.length) },
      callResolution: { recall: ratio(expected.filter(key => single.has(key)).length, expected.length), missed: expected.filter(key => !single.has(key)),
        singleTargetCallsClaimed: claimed.length, dynamicCallsWronglyResolved: dynamicClaims.length, dynamicCallsTotal: truth.dynamicCalls.length },
      persistence: { routes: writes.length, exact: writes.filter(item => !item.missing.length && !item.extra.length).length, tablesRecall: ratio(writes.reduce((total, item) => total + item.expected.length - item.missing.length, 0), writes.reduce((total, item) => total + item.expected.length, 0)),
        unsupportedTables: writes.flatMap(item => item.extra.map(table => `${item.route}: ${table}`)), missing: writes.flatMap(item => item.missing.map(table => `${item.route}: ${table}`)) },
      authorization: { guardedRoutesFound: ratio(truth.guardedRoutes.filter(name => guardedFound.includes(name)).length, truth.guardedRoutes.length),
        falselyGuarded: guardedFound.filter(name => !truth.guardedRoutes.includes(name)), boundaryLevel: boundary?.level ?? null, boundaryExceptions: boundary?.exceptions.map(item => item.entryPoint) ?? [] },
      features: { found: names, recall: ratio(truth.features.filter(name => names.includes(name)).length, truth.features.length), precision: ratio(names.filter(name => truth.features.includes(name)).length, names.length),
        backgroundRecall: ratio(truth.backgroundFeatures.filter(name => names.includes(name)).length, truth.backgroundFeatures.length) },
      absentFeatures: { asked: absent.length, claimedAsFeature: absent.filter(item => item.featureClaimed).map(item => item.term), termsWithAnyMatch: absent.filter(item => item.symbols || item.entryPoints).map(item => item.term) },
      retryDetected: ratio(retry.filter(Boolean).length, retry.length), patterns,
      testAssociation: tests.length ? ratio(tests.filter(Boolean).length, tests.length) : "no tests supplied in this condition",
    };
  } finally { project.dispose(); }
}

/** Edits one file, checks that only it and its dependents are reanalysed, then reopens the database from disk. */
export function incremental() {
  const directory = mkdtempSync(join(tmpdir(), "sembrel-cold-db-")), database = join(directory, "cold.sqlite");
  const project = coldWorkspace(harborline("C"), database);
  try {
    const { ask, store, workspace, root } = project;
    const before = ask({ operation: "subsystems", limit: 50 }).items as { key: string; computedAtGeneration: number }[];
    const pathBefore = ask({ operation: "path", from: "POST /berths" });
    const file = join(root, "src/berths/handlers.ts");
    writeFileSync(file, harborline("C")["src/berths/handlers.ts"].replace('  requireRole(context, "harbourmaster");\n', ""));
    const sync = time(() => syncRepo(store, workspace));
    const refresh = finishIntelligence(store, workspace);
    const pathAfter = ask({ operation: "path", from: "POST /berths" });
    const after = ask({ operation: "subsystems", limit: 50 }).items as { key: string; computedAtGeneration: number }[];
    const recomputed = after.filter(item => before.find(prior => prior.key === item.key)?.computedAtGeneration !== item.computedAtGeneration).map(item => item.key);
    const files = Number(store.get("SELECT count(*) AS total FROM intel_files WHERE workspace_id=?", workspace)?.total);
    const generation = Number(store.get("SELECT generation FROM intel_state WHERE workspace_id=?", workspace)?.generation);
    store.close();
    const reopened = new Store(database);
    const restart = time(() => refreshIntelligence(reopened, workspace));
    const persisted = inspectIntelligence(reopened, workspace, { operation: "path", from: "POST /berths" }) as Json;
    reopened.close();
    return { change: "removed requireRole() from addBerth", syncMs: sync.ms, refreshMs: refresh.ms, filesAnalysed: refresh.analyzed, filesRelinked: refresh.relinked, filesTotal: files, fullRelink: refresh.fullRelink,
      roleCheckBefore: (pathBefore.authorization as { detail: string }[]).some(item => item.detail.includes("requireRole")),
      roleCheckAfter: (pathAfter.authorization as { detail: string }[]).some(item => item.detail.includes("requireRole")),
      subsystemsRecomputed: recomputed, subsystemsKept: after.length - recomputed.length,
      restart: { reanalysed: restart.result.analyzed.length, generationKept: restart.result.generation === generation, ms: restart.ms,
        pathStillAvailable: (persisted.steps as unknown[]).length > 0 } };
  } finally { rmSync(project.root, { recursive: true, force: true }); rmSync(directory, { recursive: true, force: true }); }
}

/** Analyses a local checkout in a throwaway database. Reports sizes and timings only; no ground truth is assumed. */
export function measureRepository(path: string) {
  const directory = mkdtempSync(join(tmpdir(), "sembrel-cold-repo-")), store = new Store(join(directory, "repo.sqlite"));
  try {
    const memory = process.memoryUsage().rss;
    const indexed = time(() => openLiveProject(store, { paths: [resolve(path)], name: "cold-repository" }));
    const workspace = indexed.result.id;
    const analysed = time(() => finishIntelligence(store, workspace));
    const ask = (query: Parameters<typeof inspectIntelligence>[2]) => time(() => inspectIntelligence(store, workspace, query) as Json);
    const overview = ask({ operation: "overview" }), features = ask({ operation: "features" }), again = ask({ operation: "overview" });
    const status = ask({ operation: "status" }).result;
    const size = (table: string) => Number(store.get(`SELECT coalesce(sum(pgsize),0) AS bytes FROM dbstat WHERE name LIKE '${table}%'`)?.bytes ?? 0);
    return { files: status.files, symbols: status.symbols, relationships: status.relationships, entryPoints: status.entryPoints,
      timing: { structuralIndexMs: indexed.ms, symbolAndLinkMs: analysed.ms, firstOverviewMs: overview.ms, featuresMs: features.ms, cachedOverviewMs: again.ms },
      rssDeltaMb: Math.round((process.memoryUsage().rss - memory) / 1_048_576), intelligenceTablesBytes: size("intel_"),
      overviewBytes: JSON.stringify(overview.result).length, subsystems: overview.result.subsystemsTotal, featureCandidates: (features.result.features as unknown[]).length };
  } finally { store.close(); rmSync(directory, { recursive: true, force: true }); }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2), repo = args.includes("--repo") ? args[args.indexOf("--repo") + 1] : undefined;
  const report = {
    fixture: "Harborline (unpublished, written for this benchmark)",
    conditions: (["A", "B", "C", "D"] as Condition[]).map(condition => score(condition)),
    notRun: { E: "Local reasoning: no local generative model is configured.", F: "Agent-enriched knowledge: requires an agent run; not executed by this script." },
    counterfactual: score("B", { unguardedRenew: true }),
    incremental: incremental(),
    ...(repo ? { repository: measureRepository(repo) } : {}),
  };
  if (args.includes("--json")) console.log(JSON.stringify(report, null, 2));
  else {
    const cell = (value: { hit: number; total: number } | string) => typeof value === "string" ? value : `${value.hit}/${value.total}`;
    console.log(`Cold-start intelligence — ${report.fixture}\n`);
    console.log("cond  routes  calls  dyn-wrong  tables  guarded  features(P)  features(R)  absent-claimed  tests");
    for (const row of report.conditions) {
      console.log([row.condition.padEnd(4), cell(row.entryPoints.recall).padEnd(6), cell(row.callResolution.recall).padEnd(5), `${row.callResolution.dynamicCallsWronglyResolved}/${row.callResolution.dynamicCallsTotal}`.padEnd(9),
        cell(row.persistence.tablesRecall).padEnd(6), cell(row.authorization.guardedRoutesFound).padEnd(7), cell(row.features.precision).padEnd(11), cell(row.features.recall).padEnd(11),
        String(row.absentFeatures.claimedAsFeature.length).padEnd(14), cell(row.testAssociation)].join("  "));
    }
    console.log(`\nCounterfactual (${report.counterfactual.counterfactual}): boundary ${report.counterfactual.authorization.boundaryLevel}, exceptions ${JSON.stringify(report.counterfactual.authorization.boundaryExceptions)}`);
    console.log(`Incremental: ${JSON.stringify(report.incremental)}`);
    if (report.repository) console.log(`Repository: ${JSON.stringify(report.repository)}`);
    console.log(`\nNot run: E — ${report.notRun.E} F — ${report.notRun.F}`);
  }
}
