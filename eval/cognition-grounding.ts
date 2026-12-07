import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { interpretConcepts } from "../core/conceptual-reasoning.ts";
import type { Fact } from "../core/conceptual-facts.ts";
import { baselineSemanticPack, bundledSemanticPack } from "../core/semantic-contracts.ts";
import { semanticFacts } from "../core/semantic-facts.ts";
import transfer from "./cognition-grounding-transfer.json" with { type: "json" };
import { coldWorkspace } from "./cold-start.ts";

const { values } = parseArgs({ options: { corpus: { type: "string" }, transfer: { type: "string" } } });
const diagnostics = [
  { repository: "memoize", commit: "de93da75055d9e3bb1662c5ec17332b202707d61", path: "index.ts", symbol: "memoize", line: 160 },
  { repository: "dset", commit: "05b1ec0f8cebe3b5d5667285bc7da90f38a7215e", path: "src/index.js", symbol: "dset", line: 1 },
  { repository: "p-memoize", commit: "2822ff68ddecfef0abbddb8b52295f6d2f012fa4", path: "index.ts", symbol: "pMemoizeClear", line: 398 },
] as const;
const arms = [
  ["baseline", baselineSemanticPack, "isolated"],
  ["acquisition", bundledSemanticPack, "isolated"],
  ["grounding", baselineSemanticPack, "receiver-uses"],
  ["combined", bundledSemanticPack, "receiver-uses"],
] as const;
const verdicts = (facts: ReturnType<typeof semanticFacts>) => interpretConcepts(facts).concepts.flatMap(result =>
  result.findings.map(finding => ({ rule: result.rule, verdict: finding.verdict, obligations: finding.inquiries.map(item => item.status) })));
const summarize = (facts: ReturnType<typeof semanticFacts>) => ({
  paths: facts.paths,
  assumptions: facts.assumptions,
  facts: facts.facts,
  applications: facts.applications,
  gaps: facts.gaps,
  verdicts: verdicts(facts),
});

if (values.corpus) for (const item of diagnostics) {
  const git = (args: string[]) => execFileSync("git", ["--git-dir", join(values.corpus!, item.repository + ".git"), ...args],
    { encoding: "utf8", timeout: 5000, maxBuffer: 130_000 }).trimEnd();
  const object = item.commit + ":" + item.path;
  const blob = git(["rev-parse", object]);
  const text = execFileSync("git", ["--git-dir", join(values.corpus, item.repository + ".git"), "cat-file", "blob", object],
    { encoding: "utf8", timeout: 5000, maxBuffer: 130_000 });
  const source = { path: item.path, line: item.line, blob };
  const at = (line: number) => ({ ...source, line });
  const runs = arms.map(([arm, pack, grounding]) => ({ arm, facts: semanticFacts(source, item.symbol, text, pack, grounding) }));
  const baseline = runs[1].facts;
  // Hypothetical bindings and path facts for diagnosis only. No production path accepts them.
  const parameter = baseline.facts.find(item => item.relation === "parameter");
  const hit: Fact[] = [
    { relation: "lookup", values: [0, 1, "cache", "key", "payload"], evidence: [at(181)] },
    { relation: "hit", values: [0, 1], evidence: [at(182)] },
    { relation: "returns", values: [0, "payload"], evidence: [at(183)] },
    { relation: "complete", values: [0], evidence: [at(183)] },
    { relation: "miss", values: [1, 1], evidence: [at(182)] },
  ];
  const miss: Fact[] = [
    { relation: "storesAfter", values: [1, 1, "cache", "key", "result"], evidence: [at(197)] },
    { relation: "returns", values: [1, "result"], evidence: [at(217)] },
    { relation: "complete", values: [1], evidence: [at(217)] },
  ];
  const oracles: { assumption: string; extra: Fact[] }[] = item.repository === "memoize" ? [
    { assumption: "Project record payload and bind returned wrapper hit; miss remains open.", extra: hit },
    { assumption: "Also summarize cacheable miss, same key, payload projection and no intervening expiration.", extra: [...hit, ...miss] },
    { assumption: "Include the branch that deliberately returns without storing when caching is disabled.",
      extra: [...hit, ...miss, { relation: "miss", values: [2, 1], evidence: [at(182)] },
        { relation: "returns", values: [2, "result"], evidence: [at(193)] },
        { relation: "complete", values: [2], evidence: [at(193)] }] },
  ] : item.repository === "dset" && parameter ? [
    { assumption: "A feasible first iteration reaches an ordinary property with the traversal alias still equal to obj.",
      extra: [{ relation: "propertyWrite", values: [0, parameter.values[0], "admissible-key"], evidence: [at(3), at(7)] }] },
  ] : [
    { assumption: "Resolve the module WeakMap and function key at the first lookup only.",
      extra: [{ relation: "lookup", values: [0, 1, "cacheStore", "fn", "store"], evidence: [at(23), at(398), at(399)] }] },
  ];
  const workspace = coldWorkspace({ [item.path]: text });
  try {
    const info = workspace.ask({ operation: "symbol", id: item.path + "#" + item.symbol });
    const indexed = { callees: (info.callees as { id: string }[]).map(entry => entry.id),
      unresolvedLines: (info.unresolved as { source: { line: number } }[]).map(entry => entry.source.line) };
    console.log(JSON.stringify({ ...item, blob, indexed, diagnostic: runs.map(({ arm, facts }) => ({ arm, ...summarize(facts) })),
      oracleOnly: oracles.map(({ assumption, extra }) => ({ assumption, injectedFacts: extra,
        verdicts: verdicts({ ...baseline, facts: [...baseline.facts, ...extra] }) })) }));
  } finally { workspace.dispose(); }
}

if (values.transfer) for (const item of transfer) {
  const file = join(values.transfer, item.file);
  if (statSync(file).size > 130_000) throw new Error("Frozen transfer source exceeds its size limit.");
  const bytes = readFileSync(file);
  const text = bytes.toString("utf8");
  if (createHash("sha256").update(bytes).digest("hex") !== item.sha256)
    throw new Error(`Frozen source mismatch for ${item.repository}.`);
  const blob = createHash("sha1").update(`blob ${bytes.length}\0`).update(bytes).digest("hex");
  const source = { path: item.path, line: 1, blob };
  console.log(JSON.stringify({ ...item, blob, transfer: arms.map(([arm, pack, grounding]) => {
    const result = semanticFacts(source, item.symbol, text, pack, grounding);
    return { arm, answered: result.applications.some(entry => entry.source.line === item.lookupLine && entry.outcome === "normal"),
      ...summarize(result) };
  }) }));
}
