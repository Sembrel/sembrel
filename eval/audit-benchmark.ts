import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { availableParallelism, cpus, platform, release, tmpdir, totalmem } from "node:os";
import { dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { inspectIntelligence } from "../core/intelligence-synthesis.ts";
import { analyzerVersion } from "../core/code-analysis.ts";
import { architectureRevision } from "../core/architecture-investigation.ts";
import { Store } from "../core/store.ts";
import { buildAuditCorpus } from "./audit-corpus.ts";
import { answerContains, answerSurface, observableAnswer, validateAuditResponse } from "./audit-metrics.ts";
import { assessAuditTruth } from "./audit-truth.ts";
import { runIntelligenceStep } from "../core/intelligence-jobs.ts";
import { intelligenceState } from "../core/intelligence-state.ts";

interface AuditCase {
  id: string;
  family: string;
  repo: string;
  query: string;
  mustIncludeAll?: string[];
  mustIncludeAny?: string[];
  mustReject?: string[];
  expectedKind?: string;
  expectedIntent?: string;
  mustAbstain?: boolean;
  expectValidationReject?: boolean;
}

const { values } = parseArgs({
  options: {
    scratch: { type: "string" },
    "neutronide-db": { type: "string" },
    "neutronide-ws": { type: "string" },
    "extra-repos": { type: "string" },
    "holdout-dir": { type: "string" },
    mode: { type: "string", default: "main" },
    out: { type: "string" },
    "cold-architecture": { type: "boolean", default: false },
    "refresh-analysis": { type: "boolean", default: false },
    "check": { type: "boolean", default: false },
    "capture": { type: "string" },
    "evidence-chars": { type: "string", default: "7200" },
    "repo": { type: "string" },
    "implementation": { type: "string" },
  },
});

const scratch = resolve(values.scratch ?? join(tmpdir(), "sembrel-audit-corpus"));
const corpus = buildAuditCorpus(scratch, {
  extraReposDir: values["extra-repos"],
  holdoutDir: values["holdout-dir"],
});

const suitePath = new URL(values.mode === "holdout" ? "./audit-holdout.json" : "./audit-cases.json", import.meta.url);
const suite = JSON.parse(readFileSync(suitePath, "utf8")) as { version: string; cases: AuditCase[] };

const corpusStore = new Store(corpus.dbPath);
const neutronideDb = values["neutronide-db"] && existsSync(values["neutronide-db"]) ? values["neutronide-db"] : undefined;
const neutronideStore = neutronideDb ? new Store(neutronideDb) : undefined;
const neutronideWs = values["neutronide-ws"] ?? "58eb07bc-5159-489c-bb44-f961402bbec2";
const evidenceChars = Number(values["evidence-chars"]);
if (!Number.isInteger(evidenceChars) || evidenceChars < 100 || evidenceChars > 100_000) throw new Error("Use an evidence character budget from 100 to 100000.");
if (!["main", "holdout"].includes(values.mode!)) throw new Error("Use --mode main or --mode holdout.");
if (values.out) mkdirSync(dirname(resolve(values.out)), { recursive: true });
if (values.capture) mkdirSync(resolve(values.capture), { recursive: true });
const inspect = values.implementation ? (await import(pathToFileURL(resolve(values.implementation)).href)).inspectIntelligence as typeof inspectIntelligence : inspectIntelligence;
const suiteDigest = createHash("sha256").update(readFileSync(suitePath)).digest("hex");
const size = (path: string) => ["", "-wal", "-shm"].reduce((sum, suffix) => sum + (existsSync(path + suffix) ? statSync(path + suffix).size : 0), 0);
const initialDbBytes = size(corpus.dbPath) + (neutronideDb ? size(neutronideDb) : 0);

function lexicalSearch(files: Record<string, string> | undefined, query: string, mustAny: string[], mustAll: string[], mustReject: string[]) {
  if (!files) return { available: false, matched: false, leaked: [] as string[], ms: 0 };
  const t0 = performance.now();
  const terms = query.toLowerCase().match(/[a-z][a-z0-9]{2,}/g) ?? [];
  const hits = Object.entries(files)
    .flatMap(([path, content]) => content.split("\n").map((line, i) => ({
      path,
      line: `${path}:${i + 1} ${line.trim()}`,
      score: terms.reduce((s, t) => s + Number(line.toLowerCase().includes(t) || path.toLowerCase().includes(t)), 0),
    })))
    .filter(x => x.score > 0)
    .sort((a, b) => b.score - a.score || a.path.localeCompare(b.path) || a.line.localeCompare(b.line));
  const text = hits.map(h => h.line).join("\n").slice(0, evidenceChars);
  const okAll = mustAll.every(n => text.includes(n));
  const okAny = !mustAny.length || mustAny.some(n => text.includes(n));
  const leaked = mustReject.filter(n => text.includes(n));
  return { available: true, matched: okAll && okAny && !leaked.length, leaked, ms: Math.round((performance.now() - t0) * 10) / 10,
    characters: text.length, estimatedTokens: Math.ceil(text.length / 4), budgetChars: evidenceChars,
    scope: "Lexical lines from the same published files, truncated to the evidence character budget. Search/ranking compute is not matched to the investigation compute. This is a retrieval comparison, not a comprehension score." };
}

try {
  const results = [];
  const skipped: { id: string; repo: string; reason: string }[] = [];
  const selectedCases = suite.cases.filter(item => !values.repo || item.repo === values.repo);
  const analysis: Record<string, { versions: { analyzer: number; files: number }[]; status: string; freshness: string; refreshMs?: number }> = {};
  for (const name of new Set(selectedCases.map(item => item.repo))) {
    const store = name === "neutronide" ? neutronideStore : corpusStore;
    const workspace = name === "neutronide" ? neutronideWs : corpus.workspaces[name];
    if (!store || !workspace) continue;
    let refreshMs: number | undefined;
    if (values["refresh-analysis"]) {
      const started = performance.now();
      // Persisted corpora may need multiple parse/link slices and synthesis stages.
      // A ready current corpus is reusable; never reset its published analysis.
      for (let slices = 0; ; slices++) {
        const state = intelligenceState(store, workspace, false);
        if (state.status === "ready" && state.freshness === "current") break;
        if (["paused", "cancelled", "failed"].includes(state.status)) throw new Error(`${name}: analysis ${state.status}; refusing to score unpublished output.`);
        if (slices >= 4000 || performance.now() - started > 3_600_000) throw new Error(`${name}: analysis exceeded the 4000-slice / one-hour evaluation limit.`);
        const lease = store.get("SELECT owner,lease_until FROM intel_jobs WHERE workspace_id=?", workspace);
        if (lease?.owner && Number(lease.lease_until) > Date.now()) throw new Error(`${name}: analysis is leased by another worker; retry after it publishes.`);
        runIntelligenceStep(store, workspace, { files: 128, links: 128, ms: 2000 });
      }
      refreshMs = Math.round(performance.now() - started);
    }
    const current = intelligenceState(store, workspace, false);
    const versions = store.all("SELECT analyzer,count(*) AS files FROM intel_files WHERE workspace_id=? GROUP BY analyzer ORDER BY analyzer", workspace)
      .map(row => ({ analyzer: Number(row.analyzer), files: Number(row.files) }));
    analysis[name] = { versions, status: current.status, freshness: current.freshness, ...(refreshMs === undefined ? {} : {refreshMs}) };
  }
  const startMemory = process.memoryUsage();
  for (const item of selectedCases) {
    if (item.repo === "neutronide" && !neutronideStore) { skipped.push({ id: item.id, repo: item.repo, reason: "No neutronide database was supplied." }); continue; }
    const store = item.repo === "neutronide" ? neutronideStore! : corpusStore;
    const ws = item.repo === "neutronide" ? neutronideWs : corpus.workspaces[item.repo];
    if (!ws) { skipped.push({ id: item.id, repo: item.repo, reason: "The requested corpus repository was unavailable." }); continue; }
    const derived = analysis[item.repo];
    if (derived?.versions.some(version => version.analyzer !== analyzerVersion) || derived?.freshness !== "current") {
      skipped.push({ id: item.id, repo: item.repo, reason: "Derived analysis is not current. Rebuild on a disposable database with --refresh-analysis before measuring this implementation." });
      continue;
    }
    if (values["cold-architecture"]) store.run("DELETE FROM intel_synthesis WHERE workspace_id=? AND kind='architecture'", ws);

    const cpuStart = process.cpuUsage();
    const t0 = performance.now();
    let response: Record<string, unknown> | undefined;
    let error: string | undefined;
    let rejectedByValidation = false;
    try {
      response = inspect(store, ws, { operation: "investigate", query: item.query }) as Record<string, unknown>;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (item.expectValidationReject && /Small|Too small|invalid|>=1|at least 1/i.test(msg)) {
        rejectedByValidation = true;
      } else {
        error = msg;
      }
    }
    const ms = Math.round((performance.now() - t0) * 10) / 10;
    const cpu = process.cpuUsage(cpuStart), memory = process.memoryUsage();

    let passed = false;
    const reasons: string[] = [];
    let actualKind = "";
    let actualIntent = "";
    let abstained = false;

    if (item.expectValidationReject) {
      passed = rejectedByValidation;
      if (!passed) reasons.push(error ? `unexpected error: ${error}` : "expected validation rejection");
    } else if (error || !response) {
      reasons.push(`threw: ${error}`);
    } else {
      actualKind = String(response.kind ?? "");
      const ans = response.answer as Record<string, unknown> | undefined;
      actualIntent = String(ans?.intent ?? response.intent ?? "");
      abstained = ans?.status === "insufficient" || Boolean(response.noEvidence) || Boolean(response.incomplete) ||
        (actualKind === "research" && Array.isArray(response.symbols) && response.symbols.length === 0 && Array.isArray(response.entryPoints) && response.entryPoints.length === 0);

      const focusText = JSON.stringify(answerSurface(response));

      if (item.mustAbstain) {
        if (!abstained) reasons.push(`expected abstention (kind=${actualKind}, status=${String(ans?.status ?? "")})`);
      } else {
        if (abstained) reasons.push("unexpected abstention");
      }
      if (item.expectedKind && actualKind !== item.expectedKind) {
        reasons.push(`kind=${actualKind}, expected=${item.expectedKind}`);
      }
      if (item.expectedIntent && actualIntent !== item.expectedIntent) {
        reasons.push(`intent=${actualIntent}, expected=${item.expectedIntent}`);
      }
      for (const req of item.mustIncludeAll ?? []) {
        if (!answerContains(response, req)) reasons.push(`missing required "${req}" from answer surface`);
      }
      if (item.mustIncludeAny?.length && !item.mustIncludeAny.some(req => answerContains(response!, req))) {
        reasons.push(`missing any of [${item.mustIncludeAny.join(", ")}]`);
      }
      for (const bad of item.mustReject ?? []) {
        // Reject if present in workflow/components/directAnswer (primary surface)
        const primaryCheck = ans ? JSON.stringify({ directAnswer: ans.directAnswer, workflow: ans.workflow, components: ans.components }) : focusText;
        if (primaryCheck.includes(bad)) reasons.push(`leaked rejected "${bad}"`);
      }
      passed = reasons.length === 0;
    }
    const expectationPassed = passed;
    const validation = response && !response.incomplete ? validateAuditResponse(store, ws, item.query, response) : undefined;
    if (validation?.issues.length) for (const issue of validation.issues) reasons.push(`${issue.code}: ${issue.detail}`);
    const functional = response ? assessAuditTruth(item.id, item.repo, corpus.filesByRepo[item.repo], response) : undefined;
    if (functional && !functional.passed) for (const failure of functional.reasons) reasons.push(`functional-obligation: ${failure}`);
    let repeat: { ms: number; cache: unknown; stable: boolean; error?: string } | undefined;
    if (response && !response.incomplete) {
      const repeatStart = performance.now();
      try {
        const again = inspect(store, ws, { operation: "investigate", query: item.query }) as Record<string, unknown>;
        repeat = { ms: Math.round((performance.now() - repeatStart) * 10) / 10, cache: (again.answer as Record<string, unknown> | undefined)?.knowledgeStatus, stable: observableAnswer(again) === observableAnswer(response) };
        if (!repeat.stable) reasons.push("cache-repeat: unchanged source produced a different observable answer");
      } catch (error) {
        repeat = { ms: Math.round((performance.now() - repeatStart) * 10) / 10, cache: null, stable: false, error: error instanceof Error ? error.message : String(error) };
        reasons.push(`cache-repeat: ${repeat.error}`);
      }
    }
    passed = reasons.length === 0;
    const answerChars = response ? JSON.stringify(answerSurface(response)).length : 0;
    const boundedSurface = response ? JSON.stringify(answerSurface(response)).slice(0, evidenceChars) : "";
    const boundedMatches = (item.mustIncludeAll ?? []).every(needle => boundedSurface.includes(needle)) && (!(item.mustIncludeAny?.length) || item.mustIncludeAny.some(needle => boundedSurface.includes(needle)));
    if (response && values.capture) writeFileSync(resolve(values.capture, `${item.id}.json`), JSON.stringify(response, null, 2));

    const lex = lexicalSearch(
      corpus.filesByRepo[item.repo],
      item.query,
      item.mustIncludeAny ?? [],
      item.mustIncludeAll ?? [],
      item.mustReject ?? [],
    );

    results.push({
      id: item.id,
      family: item.family,
      repo: item.repo,
      query: item.query,
      passed,
      expectationPassed,
      ms,
      actualKind,
      actualIntent,
      abstained,
      reasons,
      sourceRevision: response?.sourceRevision,
      generation: response?.generation,
      knowledgeStatus: (response?.answer as Record<string, unknown> | undefined)?.knowledgeStatus,
      evidenceAudit: validation,
      functionalAudit: functional,
      repeat,
      output: { characters: answerChars, estimatedTokens: Math.ceil(answerChars / 4), budgetChars: evidenceChars, requiredTermsWithinBudget: boundedMatches },
      work: (response?.answer as Record<string, unknown> | undefined)?.work,
      cost: { cpuUserMs: Math.round(cpu.user / 100) / 10, cpuSystemMs: Math.round(cpu.system / 100) / 10, rssBytesAfter: memory.rss, heapBytesAfter: memory.heapUsed },
      lexical: lex,
    });
  }

  const total = results.length;
  const passedCount = results.filter(r => r.passed).length;
  const byFamily: Record<string, { total: number; passed: number }> = {};
  for (const r of results) {
    byFamily[r.family] ??= { total: 0, passed: 0 };
    byFamily[r.family].total++;
    if (r.passed) byFamily[r.family].passed++;
  }
  const summary = {
    suite: suite.version,
    evaluator: "audit-evidence-1",
    suiteDigest,
    mode: values.mode,
    implementation: values.implementation ? resolve(values.implementation) : "current",
    versions: { analyzer: analyzerVersion, architecture: architectureRevision },
    casesDeclared: suite.cases.length,
    casesSelected: selectedCases.length,
    complete: selectedCases.length > 0 && skipped.length === 0 && results.length === selectedCases.length,
    skipped,
    corpus: corpus.provenance,
    analysis,
    machine: { node: process.version, platform: platform(), osRelease: release(), cpu: cpus()[0]?.model, logicalCpus: cpus().length, availableParallelism: availableParallelism(), totalMemoryBytes: totalmem() },
    protocol: { cache: values["cold-architecture"] ? "Per-case architecture cache cleared; source/analysis/OS caches stay warm." : "Existing cache state retained and recorded per case.", repeat: "Immediate repeat on unchanged published source.", comparison: "Both retrieval arms use a 4-characters-per-estimated-token display budget. Investigation compute and returned full answer size are reported separately; equal compute is not established.", semanticScope: "Substring expectations and provenance/graph invariants are mechanical checks. Passing is not an independent judgment of comprehension or useful completeness." },
    total,
    passed: passedCount,
    failed: total - passedCount,
    passRate: total ? Math.round((passedCount / total) * 1000) / 10 : 0,
    expectationPassed: results.filter(r => r.expectationPassed).length,
    invalidEvidenceCases: results.filter(r => r.evidenceAudit?.issues.length).length,
    functionalAudit: { total: results.filter(r => r.functionalAudit).length, passed: results.filter(r => r.functionalAudit?.passed).length,
      failures: results.filter(r => r.functionalAudit && !r.functionalAudit.passed).map(r => ({ id: r.id, reasons: r.functionalAudit!.reasons })) },
    evidenceIssues: results.flatMap(r => r.evidenceAudit?.issues.map(issue => ({ id: r.id, ...issue })) ?? []),
    repeatFailures: results.filter(r => r.repeat && !r.repeat.stable).map(r => r.id),
    p50Ms: [...results].sort((a, b) => a.ms - b.ms)[Math.floor(total / 2)]?.ms ?? 0,
    p95Ms: [...results].sort((a, b) => a.ms - b.ms)[Math.floor(total * 0.95)]?.ms ?? 0,
    repeatP50Ms: [...results].filter(r => r.repeat).map(r => r.repeat!.ms).sort((a, b) => a - b)[Math.floor(results.filter(r => r.repeat).length / 2)] ?? 0,
    memory: { rssBytesStart: startMemory.rss, rssBytesEnd: process.memoryUsage().rss, processLifetimeMaxRssKiB: process.resourceUsage().maxRSS, scope: "Process maximum includes corpus preparation and validation; this is not isolated peak investigation memory." },
    database: { bytesBefore: initialDbBytes, bytesAfter: size(corpus.dbPath) + (neutronideDb ? size(neutronideDb) : 0) },
    byFamily,
    failures: results.filter(r => !r.passed).map(r => ({
      id: r.id, family: r.family, repo: r.repo, query: r.query, reasons: r.reasons, ms: r.ms,
    })),
    results,
  };
  if (values.out) writeFileSync(values.out, JSON.stringify(summary, null, 2));
  console.log(JSON.stringify({ ...summary, results: undefined }, null, 2));
  if (values.check && (summary.failed || !summary.complete || !summary.total)) process.exitCode = 1;
} finally {
  corpusStore.close();
  neutronideStore?.close();
}
