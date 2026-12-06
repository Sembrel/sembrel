import { createHash, randomUUID } from "node:crypto";
import { z } from "zod";
import { requirementCoverage } from "./coverage.ts";
import type { RequirementCoverage } from "./coverage.ts";
import { reach } from "./milestones.ts";
import { locate } from "./service.ts";
import type { Store } from "./store.ts";

export const levels = ["unit", "integration", "e2e", "manual", "other"] as const;
export const outcomes = ["passed", "failed", "skipped"] as const;
export type Level = (typeof levels)[number];
export type Outcome = (typeof outcomes)[number];
export type VerificationSource = "ci" | "agent" | "person";

/**
 * How far a requirement's behavior has been checked, from weakest to strongest:
 * untested → associated (tests exist) → executed but stale/failing → passing (fresh results) → verified (passing and approved).
 */
export type VerificationState = "untested" | "associated" | "stale" | "failing" | "passing" | "verified";

export interface VerificationRecord {
  id: string; requirement: string; level: Level; outcome: Outcome; test: string | null; commit: string | null; runUrl: string | null;
  snapshot?: string;
  source: VerificationSource; actor: string; note: string | null; recordedAt: number;
  /** Implementation and test paths with the blob indexed when the result was recorded. */
  fingerprint: Record<string, string>;
  /** Paths whose indexed content changed since the result was recorded. */
  changed: string[];
  stale: boolean;
  scope?: string;
  explicit: boolean;
}

export interface VerificationSummary {
  state: VerificationState; passed: number; failed: number; stale: number; lastRecordedAt: number | null; levels: Level[];
  latest: VerificationRecord[];
}

const commit = z.string().trim().regex(/^[a-f0-9]{7,64}$/i, "Use a Git commit SHA.").transform(value => value.toLowerCase());
const snapshot = z.string().regex(/^sha256:[a-f0-9]{64}$/, "Use a content snapshot ID.");
const runUrl = z.string().trim().max(500).url().refine(value => /^https?:\/\//.test(value), "Use an http(s) link to the run.");
export const manualInput = z.object({
  requirement: z.string().trim().min(1).max(300), outcome: z.enum(outcomes), note: z.string().trim().min(8).max(1_000),
  level: z.enum(levels).default("manual"), test: z.string().trim().max(500).optional(), commit: commit.optional(), snapshot: snapshot.optional(), runUrl: runUrl.optional(),
}).refine(value => !value.commit || !value.snapshot, "Supply a commit or a content snapshot.");
const resultInput = z.object({
  path: z.string().trim().max(1_000).optional(), name: z.string().trim().max(500).optional(), outcome: z.enum(outcomes),
  requirement: z.string().trim().max(300).optional(), level: z.enum(levels).optional(),
}).refine(item => item.path || item.name, "Each result needs a test path or name.");
export const reportInput = z.object({
  format: z.enum(["junit", "json"]),
  report: z.string().min(1).max(4 * 1024 * 1024),
  commit: commit.optional(), runUrl: runUrl.optional(),
});
export const resultsInput = z.object({
  results: z.array(resultInput).min(1).max(500), commit: commit.optional(), snapshot: snapshot.optional(), runUrl: runUrl.optional(),
  command: z.string().trim().max(300).optional(),
}).refine(value => !value.commit || !value.snapshot, "Supply a commit or a content snapshot.");

export function levelFor(path: string | null | undefined): Level {
  if (!path) return "other";
  const lower = path.toLowerCase().replaceAll("\\", "/");
  if (/(?:^|\/)(?:e2e|playwright|cypress)(?:\/|\.)|\.e2e\./.test(lower)) return "e2e";
  if (/(?:^|\/)(?:integration|api-tests?)(?:\/)|\.integration\./.test(lower)) return "integration";
  return "unit";
}

const decode = (value: string) => value.replace(/&(lt|gt|quot|apos|amp|#\d+|#x[\da-f]+);/gi, (_, code: string) => {
  const named: Record<string, string> = { lt: "<", gt: ">", quot: "\"", apos: "'", amp: "&" };
  if (named[code.toLowerCase()]) return named[code.toLowerCase()];
  const number = code[1] === "x" || code[1] === "X" ? parseInt(code.slice(2), 16) : parseInt(code.slice(1), 10);
  return Number.isFinite(number) && number < 0x110000 ? String.fromCodePoint(number) : "";
});

/** Parses the testcase elements of a JUnit XML report. Only names, paths and outcomes are read; output text is ignored. */
export function parseJUnit(xml: string) {
  const cases: z.input<typeof resultInput>[] = [];
  let current: z.input<typeof resultInput> | undefined;
  let suite = false;
  let cursor = 0;
  while ((cursor = xml.indexOf("<", cursor)) !== -1) {
    const terminator = xml.startsWith("<!--", cursor) ? "-->" : xml.startsWith("<![CDATA[", cursor) ? "]]>" : xml.startsWith("<?", cursor) ? "?>" : null;
    if (terminator) {
      const end = xml.indexOf(terminator, cursor + 2);
      if (end < 0) throw new Error("Incomplete JUnit XML.");
      cursor = end + terminator.length;
      continue;
    }
    let quote: string | undefined;
    let end = cursor + 1;
    for (; end < xml.length; end++) {
      const char = xml[end];
      if (quote) { if (char === quote) quote = undefined; }
      else if (char === '"' || char === "'") quote = char;
      else if (char === ">") break;
      else if (char === "<") throw new Error("Invalid JUnit XML tag.");
    }
    if (end === xml.length || xml[cursor + 1] === "!") throw new Error("Invalid JUnit XML or unsupported declaration.");
    const tag = xml.slice(cursor + 1, end);
    cursor = end + 1;
    const name = /^[\w:-]+/.exec(tag)?.[0];
    if (name === "testsuite" || name === "testsuites") suite = true;
    if (name === "testcase") {
      if (current) throw new Error("Nested testcase in JUnit XML.");
      const attributes = Object.fromEntries([...tag.matchAll(/([\w:-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g)]
        .map(([, key, double, single]) => [key, decode(double ?? single)]));
      const path = attributes.file ?? attributes.filepath ?? (/[\\/]|\.\w+$/.test(attributes.classname ?? "") ? attributes.classname : undefined);
      current = { path: path?.slice(0, 1_000), name: (attributes.name ?? attributes.classname ?? "").slice(0, 500) || undefined, outcome: "passed" };
    } else if (current && (name === "failure" || name === "error")) current.outcome = "failed";
    else if (current && name === "skipped" && current.outcome !== "failed") current.outcome = "skipped";
    if (current && (/^\/testcase\s*$/.test(tag) || (name === "testcase" && tag.endsWith("/")))) {
      if (cases.length >= 20_000) throw new Error("The report has more than 20,000 test cases. Split it per suite.");
      if (current.path || current.name) cases.push(current);
      current = undefined;
    }
  }
  if (current) throw new Error("Incomplete JUnit testcase.");
  if (!suite) throw new Error("This does not look like a JUnit XML report.");
  return cases;
}

/** Indexed blob for each path, used to detect results recorded against code that has since changed. */
function indexedBlobs(store: Store, workspace: string) {
  return new Map(store.all("SELECT path, blob FROM file_index WHERE workspace_id=?", workspace).map(row => [String(row.path), String(row.blob)]));
}

function fingerprint(item: RequirementCoverage, test: string | null, blobs: Map<string, string>, revision: string | null, indexed: string | null, explicit: boolean) {
  const paths = new Set([...item.implementation.map(impl => impl.path).filter((path): path is string => Boolean(path)), ...(test && blobs.has(test) ? [test] : [])]);
  const files = Object.fromEntries([...paths].filter(path => blobs.has(path)).map(path => [path, blobs.get(path)!]));
  return { ...files, "\0intent": intentDigest(item.expected), "\0scope": scopeDigest(item), ...(explicit ? { "\0explicit": "true" } : {}),
    ...(revision?.startsWith("sha256:") ? { "\0snapshot": revision } : {}),
    ...(revision !== indexed ? { "\0unindexed": "true" } : {}) };
}

function indexedRevision(store: Store, workspace: string) {
  const project = store.workspace(workspace);
  return project.snapshot ?? project.commit;
}
const commitOnly = (revision: string | null) => revision?.startsWith("sha256:") ? null : revision;

const intentDigest = (expected: string) => createHash("sha256").update(expected).digest("hex");
const scopeDigest = (item: Pick<RequirementCoverage, "implementation">) => createHash("sha256")
  .update(JSON.stringify([...new Set(item.implementation.map(source => source.path).filter(Boolean))].sort())).digest("hex");

function insert(store: Store, workspace: string, record: Omit<VerificationRecord, "id" | "recordedAt" | "changed" | "stale" | "explicit">) {
  const encoded = JSON.stringify(record.fingerprint);
  if (record.runUrl) {
    const existing = store.get(`SELECT id FROM verification_records WHERE workspace_id=? AND requirement_id=? AND test IS ? AND commit_id IS ?
      AND run_url=? AND source=? AND actor=? AND outcome=? AND fingerprint=? LIMIT 1`, workspace, record.requirement, record.test,
    record.commit, record.runUrl, record.source, record.actor.slice(0, 160), record.outcome, encoded);
    if (existing) return String(existing.id);
  }
  const id = randomUUID();
  store.run("INSERT INTO verification_records VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)", workspace, id, record.requirement, record.level,
    record.outcome, record.test, record.commit, record.runUrl, record.source, record.actor.slice(0, 160), record.note,
    encoded, Date.now());
  return id;
}

/** A person (or agent acting on their behalf) records a manual check or an individual test result for one requirement. */
export function recordVerification(store: Store, workspace: string, source: VerificationSource, actor: string, input: z.input<typeof manualInput>) {
  const fields = manualInput.parse(input);
  return store.transaction(() => {
    const requirement = locate(store, workspace, fields.requirement, "requirement");
    const coverage = requirementCoverage(store, workspace).requirements.find(item => item.id === requirement.id)!;
    const test = fields.test?.replaceAll("\\", "/") ?? null;
    const indexed = indexedRevision(store, workspace);
    const revision = fields.commit ?? fields.snapshot ?? indexed;
    const id = insert(store, workspace, { requirement: requirement.id, level: fields.level,
      outcome: fields.outcome, test, commit: commitOnly(revision), runUrl: fields.runUrl ?? null, source, actor,
      note: fields.note, fingerprint: fingerprint(coverage, test, indexedBlobs(store, workspace), revision, indexed, true) });
    reach(store, workspace, "verification.first_result", requirement.name);
    return { id, requirement: { id: requirement.id, name: requirement.name } };
  });
}

/**
 * Records test results from CI or an agent. Each result is matched to requirements through tests associated with them
 * (links or imports of cited implementation) or an explicit [req: name-or-id] tag in the test name.
 */
export function ingestResults(store: Store, workspace: string, source: VerificationSource, actor: string, input: z.input<typeof resultsInput>) {
  const fields = resultsInput.parse(input);
  return ingest(store, workspace, source, actor, fields.results, fields.commit ?? fields.snapshot, fields.runUrl, fields.command);
}

export function ingestReport(store: Store, workspace: string, source: VerificationSource, actor: string, input: z.input<typeof reportInput>) {
  const fields = reportInput.parse(input);
  const results = fields.format === "junit" ? parseJUnit(fields.report)
    : z.object({ results: z.array(resultInput).min(1).max(20_000) }).parse(JSON.parse(fields.report)).results;
  return ingest(store, workspace, source, actor, results, fields.commit, fields.runUrl);
}

function ingest(store: Store, workspace: string, source: VerificationSource, actor: string, raw: z.input<typeof resultInput>[],
  revision?: string, url?: string, command?: string) {
  const results = raw.map(item => resultInput.parse(item));
  return store.transaction(() => {
    const coverage = requirementCoverage(store, workspace).requirements;
    const blobs = indexedBlobs(store, workspace);
    const byTest = new Map<string, RequirementCoverage[]>();
    for (const item of coverage) for (const test of item.tests) byTest.set(test.path, [...(byTest.get(test.path) ?? []), item]);
    const byName = new Map<string, RequirementCoverage | null>();
    for (const item of coverage) {
      const key = item.name.toLowerCase();
      byName.set(key, byName.has(key) ? null : item);
    }
    const byId = new Map(coverage.map(item => [item.id, item]));
    // Absolute or prefixed CI paths are matched to the longest indexed path they end with.
    const resolvePath = (path: string | undefined) => {
      if (!path) return null;
      const normalized = path.replaceAll("\\", "/").replace(/^\.\//, "");
      let suffix = normalized;
      while (suffix) {
        if (blobs.has(suffix)) return suffix;
        const separator = suffix.indexOf("/");
        if (separator < 0) break;
        suffix = suffix.slice(separator + 1);
      }
      return null;
    };
    const groups = new Map<string, { requirement: RequirementCoverage; test: string; path: string | null;
      level: Level; outcomes: Outcome[]; explicit: boolean }>();
    const unmatched = new Set<string>();
    for (const result of results) {
      const path = resolvePath(result.path);
      const targets = new Set<RequirementCoverage>();
      const explicit = [result.requirement, ...[...(result.name ?? "").matchAll(/\[(?:sembrel|sema|req)\s*:\s*([^\]]{1,200})\]/gi)].map(match => match[1].trim())]
        .filter((value): value is string => Boolean(value));
      for (const reference of explicit) {
        const found = byId.get(reference) ?? byName.get(reference.toLowerCase());
        if (found) targets.add(found);
      }
      const tagged = new Set(targets);
      if (!explicit.length) for (const item of path ? byTest.get(path) ?? [] : []) targets.add(item);
      const test = path && result.name ? `${path} · ${result.name}` : path ?? result.name ?? result.path!.replaceAll("\\", "/");
      if (!targets.size) { unmatched.add(test); continue; }
      for (const requirement of targets) {
        const key = `${requirement.id}\0${test}`;
        const group = groups.get(key) ?? { requirement, test, path, level: result.level ?? levelFor(path ?? result.path), outcomes: [], explicit: false };
        group.outcomes.push(result.outcome);
        group.explicit ||= tagged.has(requirement);
        groups.set(key, group);
        if (groups.size > 5_000) throw new Error("This report matches more than 5,000 requirement results. Split it by suite.");
      }
    }
    const indexed = indexedRevision(store, workspace);
    const revisionId = revision ?? indexed;
    for (const group of groups.values()) {
      const outcome: Outcome = group.outcomes.includes("failed") ? "failed" : group.outcomes.every(item => item === "skipped") ? "skipped" : "passed";
      insert(store, workspace, { requirement: group.requirement.id, level: group.level, outcome, test: group.test, commit: commitOnly(revisionId),
        runUrl: url ?? null, source, actor, note: command ? `Command: ${command}` : `${group.outcomes.length} test case${group.outcomes.length === 1 ? "" : "s"}`,
        fingerprint: fingerprint(group.requirement, group.path, blobs, revisionId, indexed, group.explicit) });
    }
    if (groups.size) reach(store, workspace, "verification.first_result", `${groups.size} results`);
    return {
      cases: results.length, recorded: groups.size, requirements: new Set([...groups.values()].map(group => group.requirement.id)).size,
      failed: [...groups.values()].filter(group => group.outcomes.includes("failed")).map(group => ({ requirement: group.requirement.name, test: group.test })).slice(0, 20),
      unmatched: [...unmatched].slice(0, 25), unmatchedCount: unmatched.size,
      ...(revisionId !== indexed ? { note: "Results were recorded for history. Index the matching revision and resubmit for current verification." } : {}),
    };
  });
}

export function verificationRecords(store: Store, workspace: string, requirement?: string, limit = 400): VerificationRecord[] {
  const rows = store.all(`SELECT id, requirement_id AS requirement, level, outcome, test, commit_id AS 'commit', run_url AS runUrl, source, actor,
    note, fingerprint, recorded_at AS recordedAt FROM verification_records WHERE workspace_id=? ${requirement ? "AND requirement_id=?" : ""}
    ORDER BY recorded_at DESC, rowid DESC LIMIT ?`, ...(requirement ? [workspace, requirement, limit] : [workspace, limit]));
  if (!rows.length) return [];
  const blobs = indexedBlobs(store, workspace);
  const indexed = indexedRevision(store, workspace);
  const ids = JSON.stringify([...new Set(rows.map(row => row.requirement))]);
  const intent = new Map(store.all(`SELECT id, expected FROM entities WHERE workspace_id=? AND id IN (SELECT value FROM json_each(?))`, workspace, ids)
    .map(row => [String(row.id), intentDigest(String(row.expected))]));
  return rows.map(row => {
    const { "\0intent": expected, "\0unindexed": unindexed, "\0scope": scope, "\0explicit": explicit,
      "\0snapshot": contentSnapshot, ...print } = JSON.parse(String(row.fingerprint)) as Record<string, string>;
    const changed = Object.entries(print).filter(([path, blob]) => blobs.get(path) !== blob).map(([path]) => path);
    const stale = Boolean(unindexed || changed.length || (expected && expected !== intent.get(String(row.requirement))) ||
      ((!expected || !Object.keys(print).length) && indexed !== (contentSnapshot ?? row.commit)));
    return { ...row, ...(contentSnapshot ? { snapshot: contentSnapshot } : {}), fingerprint: print, changed, stale, scope,
      explicit: Boolean(explicit || row.source === "person") } as unknown as VerificationRecord;
  });
}

/** Summarizes the latest result per test (or per manual check) for a requirement. */
export function summarize(records: VerificationRecord[], item: Pick<RequirementCoverage, "approved" | "tests" | "implementation" | "expected">): VerificationSummary {
  const latest = new Map<string, VerificationRecord>();
  const currentScope = scopeDigest(item);
  const history = [];
  for (const record of records) {
    const key = record.test ?? `${record.level}:${record.source}:${record.actor}`;
    const value = { ...record, stale: record.stale || Boolean(record.scope && record.scope !== currentScope) };
    history.push(value);
    const previous = latest.get(key);
    if (!previous || ((previous.stale || previous.outcome === "skipped") && !value.stale && value.outcome !== "skipped")) latest.set(key, value);
  }
  const current = [...latest.values()].filter(record => record.outcome !== "skipped");
  const fresh = current.filter(record => !record.stale);
  const failed = fresh.filter(record => record.outcome === "failed").length;
  const passed = fresh.filter(record => record.outcome === "passed").length;
  const verified = item.approved && fresh.some(record => record.outcome === "passed" && record.explicit);
  const state: VerificationState = failed ? "failing" : passed ? (verified ? "verified" : "passing")
    : current.length ? "stale" : item.tests.length ? "associated" : "untested";
  return { state, passed, failed, stale: current.length - fresh.length, lastRecordedAt: records[0]?.recordedAt ?? null,
    levels: [...new Set(fresh.filter(record => record.outcome === "passed").map(record => record.level))], latest: history.slice(0, 12) };
}

export const verificationLabels: Record<VerificationState, string> = {
  untested: "No tests", associated: "Tests associated, not run", stale: "Results stale", failing: "Failing",
  passing: "Passing, not approved", verified: "Verified",
};
