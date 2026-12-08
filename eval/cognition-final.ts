import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { inspectIntelligence } from "../core/intelligence-synthesis.ts";
import { syncRepo } from "../core/service.ts";
import { Store } from "../core/store.ts";
import { coldWorkspace, finishIntelligence } from "./cold-start.ts";

const script = fileURLToPath(import.meta.url);
const digest = (source: string) => createHash("sha256").update(source).digest("hex");
const protocol = "869fa2916d154f48d00d9f4609550104d5d15e08b6807cbc3187401bfe9f3ac9";
const baseline = "e988a73196c81b13a9d631651268175027ab9531";
const fixtures = {
  "entry.ts": "import { relay } from './relay.ts'; export function route(input, allowed) { return relay(input, allowed); }",
  "relay.ts": "import { apply } from './leaf.ts'; export function relay(target, accepted) { if (accepted) apply(target); return target; }",
  "leaf.ts": "export function apply(value) { value.ready = true; }",
  "ledger.ts": "const ledger = new Map(); export function resolve(key: string) { const saved = ledger.get(key); if (saved !== undefined) return saved; ledger.set(key, 11); return 11; }",
  "opaque.ts": "export function invoke(callback, input) { callback(input); input.ready = true; return input; }",
  "partial.ts": "const ledger = new Map(); export function resolve(key: string, callback: () => number) { const saved = ledger.get(key); if (saved !== undefined) return saved; return callback(); }",
  "other.ts": "export function note() { return 1; }",
};
const subjects = ["entry.ts#route", "ledger.ts#resolve", "opaque.ts#invoke", "partial.ts#resolve"] as const;
const measure = <T>(run: () => T) => {
  const start = performance.now(), result = run();
  return { result, ms: performance.now() - start };
};

type Reply = { persistence: { status: string; profile: { contractPack: string }; invalidation?: { reason: string } };
  sourceRevision: string; metrics: { derived: number };
  paths: { conditions: { argument: number; truthy: boolean }[];
    effects: { kind: string; receiver?: { argument: number }; key?: string; calls: Site[]; source: Site }[];
    exit: { kind: string } }[];
  semanticEvidence: { source: Site; applications: { source: Site }[];
    concepts: { rule: string; findings: { verdict: string; witness: Site[]; supportingScope: Site[] }[] }[] } };
type Site = { path: string; blob: string; line: number };
const reuse = (reply: Reply) => reply.semanticEvidence.concepts.find(rule => rule.rule === "stored-value-reuse")!.findings;
const summary = (from: string) => ({ operation: "summary", from, knowledge: "ecma262-2025" } as const);
const bytes = (result: unknown) => Buffer.byteLength(JSON.stringify(result));

function trial(database: string) {
  const setup = coldWorkspace(fixtures, database);
  const { store, workspace, ask } = setup;
  const logicalBytes = () => Number(store.get("PRAGMA page_count")?.page_count) * Number(store.get("PRAGMA page_size")?.page_size);
  const initialBytes = logicalBytes();
  const verifySites = (sites: Site[], sources = fixtures) => {
    for (const site of sites) {
      const content = sources[site.path as keyof typeof fixtures];
      assert.ok(content && site.line >= 1 && site.line <= content.split("\n").length);
      assert.equal(site.blob, digest(content));
    }
    return new Set(sites.map(site => `${site.blob}:${site.line}`)).size;
  };
  try {
    const cases = subjects.map((from, i) => {
      const structural = measure(() => [ask({ operation: "symbol", id: from }),
        ask({ operation: "references", id: from, direction: "callees" })]);
      const cold = measure(() => ask(summary(from)) as unknown as Reply);
      const warm = measure(() => ask(summary(from)) as unknown as Reply);
      const reply = cold.result;
      assert.equal(reply.persistence.profile.contractPack, "none");
      let sites: Site[] = [], status = "unknown", packComparison;
      if (i === 0) {
        const guarded = reply.paths.find(path => path.conditions.some(condition => condition.argument === 1 && condition.truthy));
        const write = guarded?.effects.find(effect => effect.kind === "write-attempt" && effect.key === "ready" && effect.receiver?.argument === 0);
        assert.ok(write && write.calls.length === 2);
        sites = [write.source, ...write.calls];
        assert.equal(new Set(sites.map(site => site.path)).size, 3);
        assert.equal(warm.result.persistence.status, "reused");
        status = "conditional-attempt";
      } else if (i === 1) {
        const supported = reuse(reply).find(finding => finding.verdict === "supported");
        assert.ok(supported && reply.semanticEvidence.applications.length >= 2);
        sites = [...supported.witness, ...supported.supportingScope];
        assert.ok(sites.length && verifySites(sites) > 0);
        const without = ask({ ...summary(from), knowledge: "baseline" }) as unknown as Reply;
        const baselineSupported = reuse(without).some(finding => finding.verdict === "supported");
        packComparison = { expectedBaseline: "unknown", observedBaseline: baselineSupported ? "conditional-reuse" : "unknown",
          criterionMet: !baselineSupported, baselineApplications: without.semanticEvidence.applications.length };
        status = "conditional-reuse";
      } else if (i === 2) {
        assert.ok(reply.paths.length && reply.paths.every(path => path.exit.kind === "unresolved" &&
          path.effects.every(effect => effect.kind !== "write-attempt")));
      } else {
        assert.ok(reuse(reply).length && reuse(reply).every(finding => finding.verdict === "unknown"));
      }
      verifySites([reply.semanticEvidence.source, ...reply.semanticEvidence.applications.map(item => item.source)]);
      return { from, structural: { calls: 2, bytes: bytes(structural.result), ms: structural.ms,
        resolvedEdges: (structural.result[1].items as { resolution: string }[]).filter(edge => edge.resolution === "resolved").length,
        proposition: "unknown" }, cognition: { calls: 1, status, evidenceSites: verifySites(sites),
        contractApplications: reply.semanticEvidence.applications.length, bytes: bytes(reply), coldMs: cold.ms, warmMs: warm.ms, packComparison } };
    });
    const refresh = (path: string, source: string) => measure(() => {
      writeFileSync(join(setup.root, path), source);
      syncRepo(store, workspace);
      assert.ok(ask(summary(subjects[0])).incomplete);
      finishIntelligence(store, workspace);
    }).ms;
    const before = ask(summary(subjects[0])) as unknown as Reply;
    const restart = measure(() => JSON.parse(execFileSync(process.execPath, [script, "--restart", database, workspace],
      { encoding: "utf8", timeout: 30_000 })) as { queryMs: number; openMs: number; status: string; derived: number });
    assert.equal(restart.result.status, "reused");
    assert.equal(restart.result.derived, 0);
    const unrelatedMs = refresh("other.ts", "export function note() { return 2; }");
    const independent = ask(summary(subjects[0])) as unknown as Reply;
    assert.equal(independent.persistence.status, "reused");
    assert.notEqual(independent.sourceRevision, before.sourceRevision);
    const updated = fixtures["leaf.ts"].replace("ready", "active");
    const relevantMs = refresh("leaf.ts", updated);
    const changed = ask(summary(subjects[0])) as unknown as Reply;
    assert.equal(changed.persistence.status, "recomputed");
    assert.equal(changed.persistence.invalidation?.reason, "dependencies");
    const newWrite = changed.paths.flatMap(path => path.effects).find(effect => effect.key === "active");
    assert.ok(newWrite);
    verifySites([newWrite.source, ...newWrite.calls], { ...fixtures, "leaf.ts": updated });
    return { cases, indexMs: setup.indexMs, publicationMs: setup.analysisMs, restart: { ...restart.result, processMs: restart.ms },
      unrelatedMs, relevantMs, changedDerived: changed.metrics.derived, initialBytes, finalBytes: logicalBytes(),
      payloadBytes: Number(store.get("SELECT sum(length(CAST(payload AS BLOB))) AS bytes FROM intel_behavior_summaries")?.bytes) };
  } finally {
    setup.dispose();
  }
}

if (process.argv[2] === "--upstream") {
  const manifest = readFileSync(new URL("./research/checkpoint-9/upstream.json", import.meta.url), "utf8").replaceAll("\r\n", "\n");
  assert.equal(digest(manifest), "577f7467426600ce4046b5ba00abec90d12fd666daaae6004288471213c4713d");
  const pin: { file: string; entry: string; sha256: string } = JSON.parse(manifest);
  const source = readFileSync(process.argv[3]);
  assert.equal(createHash("sha256").update(source).digest("hex"), pin.sha256);
  const project = coldWorkspace({ [pin.file]: source.toString("utf8") });
  try {
    const structural = project.ask({ operation: "references", id: pin.entry, direction: "callees" });
    type Callback = { kind: string; target: { argument: number }; args: { argument: number }[]; source: Site };
    const observed = project.ask(summary(pin.entry));
    const paths = observed.paths as { effects: Callback[]; exit: { kind: string; reason?: string } }[];
    const attempt = paths.flatMap(path => path.effects).find(effect => effect.kind === "callback-attempt" &&
      effect.target.argument === 1 && effect.args.length === 1 && effect.args[0].argument === 0);
    const supported = !!attempt && attempt.source.path === pin.file &&
      attempt.source.blob === pin.sha256 && paths.every(path => path.exit.kind === "unresolved");
    console.log(JSON.stringify({ pin, status: supported ? "supported-attempt" : "unresolved", structural: structural.items,
      attempt, exits: paths.map(path => path.exit) }, null, 2));
  } finally { project.dispose(); }
} else if (process.argv[2] === "--restart") {
  const opened = measure(() => new Store(process.argv[3]));
  try {
    const answer = measure(() => inspectIntelligence(opened.result, process.argv[4], summary(subjects[0])) as Reply);
    console.log(JSON.stringify({ queryMs: answer.ms, openMs: opened.ms, status: answer.result.persistence.status, derived: answer.result.metrics.derived }));
  } finally {
    opened.result.close();
  }
} else {
  assert.equal(digest(readFileSync(new URL("./research/checkpoint-9/protocol.md", import.meta.url), "utf8").replaceAll("\r\n", "\n")), protocol);
  const schema = execFileSync("git", ["show", `${baseline}:core/intelligence-synthesis.ts`], { encoding: "utf8" });
  const operations = [...schema.matchAll(/operation: z\.literal\("([^"]+)"\)/g)].map(match => match[1]);
  assert.ok(operations.includes("path") && operations.includes("references") && !operations.includes("summary") && !operations.includes("concepts"));
  const root = mkdtempSync(join(tmpdir(), "sembrel-final-"));
  try {
    const trials = [1, 2, 3].map(i => trial(join(root, `trial-${i}.sqlite`)));
    console.log(JSON.stringify({ protocol, baseline: { revision: baseline, operations }, fixtureHash: digest(JSON.stringify(fixtures)),
      environment: { node: process.version, platform: process.platform, arch: process.arch },
      trials, peakRssMiB: process.resourceUsage().maxRSS / 1024 }, null, 2));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}
