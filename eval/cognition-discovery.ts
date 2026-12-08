import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync, statSync, writeFileSync } from "node:fs";
import { parseArgs } from "node:util";
import ts from "typescript";
import { SummarySession, type Expression, type Step, type Value } from "../core/behavior-summary.ts";
import { summarySource } from "../core/behavior-summary-source.ts";
import { relations } from "../core/conceptual-facts.ts";
import { bundledSemanticPack } from "../core/semantic-contracts.ts";
import { semanticFacts } from "../core/semantic-facts.ts";
import { coldWorkspace } from "./cold-start.ts";
import { algorithm, checkSupports, classify, closedUnary, mine, wholeStructure, witness, type Observation, type Sample } from "./relational-discovery.ts";

interface Input { id: string; entry: string; source: string; expected?: string }
type Tree = { tag: string; arguments: Tree[] } | { variable: number };
const digest = (text: string) => createHash("sha256").update(text).digest("hex");
const manifest = (name: string, expected: string) => {
  const raw = readFileSync(new URL(`./research/checkpoint-8/${name}`, import.meta.url), "utf8").replaceAll("\r\n", "\n");
  assert.equal(digest(raw), expected);
  return raw;
};
const discovery = () => JSON.parse(manifest("discovery.json", "cf2bddd6a0d225844873bad243afa4925f60e97cd7a665cfd51cd25159df1caf")) as Input[];
const transfer = () => JSON.parse(manifest("transfer.json", "a475b582d99bdabad1308c083bfc75fbc1ca55423959ed541978fa427bb6d52f")) as Input[];
const profile = { algorithm, compiler: ts.version, adapter: "c3-facts+c6-procedure-1", pack: digest(JSON.stringify(bundledSemanticPack)),
  implementation: Object.fromEntries(["../core/semantic-facts.ts", "../core/behavior-summary.ts", "../core/behavior-summary-source.ts",
    "../core/conceptual-facts.ts", "./relational-discovery.ts", "./cognition-discovery.ts"].map(file =>
    [file, digest(readFileSync(new URL(file, import.meta.url), "utf8").replaceAll("\r\n", "\n"))])) };
const term = (sort: string, value: string | number | boolean) => `${sort}:${value}`;
const graphValue = (value: Value) => term("value", "argument" in value ? `arg-${value.argument}` : `literal-${JSON.stringify(value.literal)}`);

function extract(input: Input) {
  const { source: text, entry, id } = input;
  const blob = createHash("sha1").update(`blob ${Buffer.byteLength(text)}\0`).update(text).digest("hex");
  const source = { path: `${id}.ts`, blob, line: 1 };
  const frontend = summarySource({ identity: path => path === source.path ? blob : null,
    source: path => path === source.path ? { blob, text } : undefined });
  const ref = { path: source.path, name: entry };
  const facts = semanticFacts(source, entry, text);
  const observed = facts.facts.filter(row => row.relation !== "complete" && row.relation !== "quantified").map((row): Observation => ({
    relation: row.relation, roles: row.values.map((value, i) => {
      const sort = relations[row.relation][i];
      return term(sort, sort === "path" || sort === "value" ? `facts-${value}` : value);
    }), evidence: row.evidence,
  }));
  const normalizedValue = (value: Value) => graphValue(value).replace("value:", "value:procedure-");
  const summary = new SummarySession(frontend).query(ref);
  for (const [index, path] of summary.paths.entries()) {
    const branch = term("path", `procedure-${index}`);
    for (const condition of path.conditions) observed.push({ relation: condition.truthy ? "conditionTrue" : "conditionFalse",
      roles: [branch, normalizedValue({ argument: condition.argument })], evidence: [condition.source, ...condition.calls] });
    for (const effect of path.effects) observed.push({ relation: effect.kind,
      roles: effect.kind === "write-attempt" ? [branch, normalizedValue(effect.receiver), term("key", effect.key), normalizedValue(effect.value)] :
        [branch, normalizedValue(effect.target), ...effect.args.map(normalizedValue)], evidence: [effect.source, ...effect.calls, ...effect.derivedFrom ?? []] });
    if (path.exit.kind !== "unresolved") observed.push({ relation: path.exit.kind === "return" ? "returns" : "throws",
      roles: [branch, normalizedValue(path.exit.value)], evidence: [path.exit.source, ...path.exit.calls, ...path.exit.derivedFrom ?? []] });
  }
  const sample: Sample = { id, blob, observations: observed };
  return { sample, assumptions: facts.assumptions, facts, summary, procedure: frontend.lower(ref, () => {}) };
}

const syntax = (row: Input): Tree => {
  const toTree = (node: ts.Node): Tree => {
    const children: Tree[] = [];
    node.forEachChild(child => { children.push(toTree(child)); });
    return { tag: ts.SyntaxKind[node.kind], arguments: children };
  };
  return toTree(ts.createSourceFile("sample.ts", row.source, ts.ScriptTarget.Latest));
};

function generalize(left: Tree, right: Tree, differences = new Map<string, number>()): Tree {
  if ("tag" in left && "tag" in right && left.tag === right.tag && left.arguments.length === right.arguments.length)
    return { tag: left.tag, arguments: left.arguments.map((item, i) => generalize(item, right.arguments[i], differences)) };
  const key = JSON.stringify([left, right]);
  if (!differences.has(key)) differences.set(key, differences.size);
  return { variable: differences.get(key)! };
}

function treeMatches(pattern: Tree, instance: Tree, bindings = new Map<number, string>()): boolean {
  if ("variable" in pattern) {
    const identity = JSON.stringify(instance), prior = bindings.get(pattern.variable);
    if (prior === undefined) bindings.set(pattern.variable, identity);
    return prior === undefined || prior === identity;
  }
  return "tag" in instance && pattern.tag === instance.tag && pattern.arguments.length === instance.arguments.length &&
    pattern.arguments.every((item, i) => treeMatches(item, instance.arguments[i], bindings));
}

function operationFeatures(steps: Step[]) {
  const found = new Set<string>();
  const expression = (expr: Expression) => {
    found.add("unknown" in expr ? "unknown" : "local" in expr ? "local" : "value" in expr ? "value" : "call");
    if ("target" in expr) expr.args.forEach(expression);
  };
  const visit = (items: Step[]) => {
    for (const step of items) {
      if ("guard" in step) { found.add("guard"); expression(step.guard); visit(step.yes); visit(step.no); }
      else { found.add("bind" in step ? "bind" : "write" in step ? "write" : step.complete); expression(step.expression); }
    }
  };
  visit(steps);
  return [...found].sort();
}

function discover() {
  const input = discovery(), start = performance.now();
  const extracted = input.map(extract);
  const analysisMs = performance.now() - start, miningStart = performance.now();
  const mined = mine(extracted.map(row => row.sample));
  const unary = closedUnary(extracted.map(row => row.sample));
  const baselines = mined.definitions.map(definition => {
    const indices = definition.support.map(item => input.findIndex(row => row.id === item.id));
    const first = indices[0];
    return { definition: definition.id, syntax: generalize(syntax(input[first]), syntax(input[indices[1]])),
      operations: operationFeatures(extracted[first].procedure?.steps ?? []).filter(term =>
        indices.every(i => operationFeatures(extracted[i].procedure?.steps ?? []).includes(term))),
      whole: indices.map(i => {
        const structure = wholeStructure(extracted[i].sample.observations);
        return structure && JSON.stringify(structure);
      }).reduce((a, b) => a === b ? a : undefined),
      unary: unary.find(group => definition.support.every(item => group.support.includes(item.id)))?.terms ?? [],
    };
  });
  return { profile, ...mined, unary, baselines, analysisMs, miningMs: performance.now() - miningStart,
    assumptions: { procedure: "Synchronous entry after initialization with stable direct calls. A write attempt assumes an object receiver and leaves assignment completion open.",
      facts: extracted.map(row => ({ id: row.sample.id, assumptions: row.assumptions, gaps: row.facts.gaps.map(site => site.reason) })) },
    rows: extracted.map(row => [row.sample.id, row.sample.observations.length]) };
}

const args = parseArgs({ allowPositionals: true, options: { definitions: { type: "string" }, digest: { type: "string" }, upstream: { type: "string" } } });
const [phase] = args.positionals;
const path = args.values.definitions;
const protocol = manifest("protocol.md", "2f4c4aa8c608d509f9d6e2a763599e97f220627a1cbe110be7bf5e5bf9670ada");
if (!path) throw new Error("Use discover or transfer with --definitions PATH.");
if (phase === "discover") {
  const frozen = JSON.stringify(discover(), null, 2) + "\n";
  writeFileSync(path, frozen, { flag: "wx" });
  console.log(JSON.stringify({ protocol: digest(protocol), definitions: digest(frozen), bytes: Buffer.byteLength(frozen) }));
} else if (phase === "transfer") {
  assert.ok(statSync(path).size < 1_000_000);
  const raw = readFileSync(path, "utf8").replaceAll("\r\n", "\n");
  assert.equal(digest(raw), args.values.digest, "Unexpected definition artifact");
  const frozen: ReturnType<typeof discover> = JSON.parse(raw);
  assert.deepEqual(frozen.profile, profile);
  const score = (input: Input) => {
    const started = performance.now(), row = extract(input), ready = performance.now();
    const findings = frozen.definitions.map((definition, index) => {
      const baseline = frozen.baselines[index];
      const labels = new Set(row.sample.observations.map(item => item.relation));
      return { definition: definition.id, syntax: treeMatches(baseline.syntax, syntax(input)),
        operations: baseline.operations.length >= 3 && baseline.operations.every(term => operationFeatures(row.procedure?.steps ?? []).includes(term)),
        whole: baseline.whole !== undefined && baseline.whole === JSON.stringify(wholeStructure(row.sample.observations)),
        unary: baseline.unary.length >= 3 && baseline.unary.every(term => labels.has(term)),
        relational: !!witness(definition.atoms, row.sample.observations), verified: classify(definition, row.sample) };
    });
    const queryMs = performance.now() - ready;
    const comparison = coldWorkspace({ "sample.ts": input.source });
    let predefined: [string, string][];
    try {
      const result = comparison.ask({ operation: "concepts", from: `sample.ts#${input.entry}` });
      predefined = (result.concepts as { rule: string; findings: { verdict: string }[] }[]).flatMap(rule =>
        rule.findings.map((item): [string, string] => [rule.rule, item.verdict]));
    } finally { comparison.dispose(); }
    return { id: input.id, expected: input.expected, blob: row.sample.blob, findings, extractMs: ready - started, queryMs, predefined,
      unresolved: row.facts.gaps.map(item => item.reason) };
  };
  const original = discovery();
  const current = new Map(original.map(input => [input.id, extract(input).sample.blob]));
  const variant = { ...original[3], source: original[3].source.replace("return subject", "return permitted") };
  const changed = extract(variant).sample;
  const invalidation = frozen.definitions.map(definition => {
    const revised = new Map(current).set(changed.id, changed.blob);
    return { id: definition.id, before: checkSupports(definition, current), after: checkSupports(definition, revised),
      revisedInstance: classify(definition, changed).status };
  });
  // A separate development mutation tests a weaker abstraction. The transfer file is untouched.
  const refinement = frozen.hierarchy.map(({ specific, general }) => ({ broad: general.id, refinement: specific,
    candidate: classify(general, changed).status, afterAddingRelations: classify(frozen.definitions.find(item => item.id === specific)!, changed).status,
    mutation: "The opposing path returns the guard argument in place of the receiver." }));
  const cases = transfer().map(score);
  // Development control. Change identifiers before re-extracting, without giving the matcher any renaming map.
  const renamed = original[0].source.replaceAll(/\b(vault|take|token|prior)\b/g, name => `${name}Renamed`);
  const renaming = score({ id: "rename-control", entry: original[0].entry + "Renamed", source: renamed });
  let upstream;
  if (args.values.upstream) {
    const pin = JSON.parse(readFileSync(new URL("./research/checkpoint-8/upstream.json", import.meta.url), "utf8"));
    assert.ok(statSync(args.values.upstream).size <= 32_000);
    const source = readFileSync(args.values.upstream, "utf8");
    assert.equal(digest(source), pin.sha256);
    upstream = { ...pin, result: score({ id: "upstream", entry: pin.entry, source }) };
  }
  console.log(JSON.stringify({ definitions: args.values.digest, cases, invalidation, refinement, renaming, upstream,
    peakRssMiB: process.resourceUsage().maxRSS / 1024 }));
} else throw new Error("Unknown phase.");
