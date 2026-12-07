import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { parseArgs } from "node:util";
import { interpretConcepts } from "../core/conceptual-reasoning.ts";
import { inquire, irAssumptions } from "../core/ir-interpreter.ts";
import { acquireSemanticContracts } from "./acquire-semantic-contracts.ts";
import { hermesFrontend, hermesPin } from "./frontends/hermes-ir.ts";
import holdout from "./cognition-ir-transfer.json" with { type: "json" };

/**
 * Explains one frozen-holdout conclusion: the compiler-derived operations, the facts the interpreter derived from them,
 * the acquired contracts it applied, and the concept rule's proof obligations with their evidence. It reruns the frozen
 * implementation on one case and changes nothing. Read-only; the analyzed program is compiled, never executed.
 */
const { values } = parseArgs({ options: { hermes: { type: "string" }, spec: { type: "string" }, source: { type: "string" },
  case: { type: "string" }, optimize: { type: "boolean" } } });
if (!values.hermes || !values.spec || !values.source || !values.case) throw new Error("Supply --hermes, --spec, --source and --case.");
const item = holdout.cases.find(entry => entry.id === values.case);
if (!item) throw new Error("Unknown case.");
const bytes = readFileSync(values.source);
const sha256 = (data: string | Buffer) => createHash("sha256").update(data).digest("hex");
if (sha256(bytes) !== item.sha256) throw new Error("Changed frozen source.");
const text = bytes.toString("utf8");
const lines = text.split("\n");
const quote = (line: number) => lines[line - 1]?.trim();
const pack = acquireSemanticContracts(readFileSync(values.spec, "utf8"), ["Map", "WeakMap"], true);

const front = hermesFrontend(text, "input.ts", values.hermes, values.optimize ?? false);
const operations = front.program.functions.map(fn => ({ function: fn.name, id: fn.id, line: fn.site?.line,
  operations: fn.blocks.flatMap(block => [...block.body.map(entry => ({ block: block.id, op: entry.operation.op, line: entry.site?.line, native: entry.native })),
    { block: block.id, op: block.end.terminator.op, line: block.end.site?.line, native: block.end.native }])
    .filter(entry => ["call", "get", "put", "closure", "load", "store", "environment", "branch", "return", "throw", "compare"].includes(entry.op)) }));

const inquiries = inquire(front.program, { path: item.path, line: 1, blob: item.sha256, text }, item.entry, pack);
const explained = inquiries.filter(inquiry => !inquiry.speculative).map(inquiry => {
  const normal = new Set((inquiry.facts.exits ?? []).filter(exit => exit.kind !== "throw").map(exit => exit.path));
  const scoped = { ...inquiry.facts, facts: inquiry.facts.facts.filter(fact => normal.has(Number(fact.values[0]))) };
  const concepts = interpretConcepts(scoped).concepts[0];
  return {
    inquiry: inquiry.label, conditions: inquiry.conditions, stages: inquiry.stages,
    exits: inquiry.facts.exits, assumptions: inquiry.facts.assumptions,
    applications: inquiry.facts.applications.map(application => ({ line: application.source.line, code: quote(application.source.line),
      ...application, source: undefined, contract: application.source.contract })),
    facts: scoped.facts.map(fact => ({ relation: fact.relation, values: fact.values,
      evidence: fact.evidence.map(location => ({ line: location.line, code: quote(location.line), contract: location.contract?.clause })) })),
    excludedThrowPaths: inquiry.facts.facts.length - scoped.facts.length,
    findings: concepts.findings.map(finding => ({ verdict: finding.verdict, roles: finding.roles,
      obligations: finding.inquiries.map(entry => ({ status: entry.status, relations: entry.relations,
        evidence: entry.evidence.map(location => ({ line: location.line, code: quote(location.line), contract: location.contract?.clause })) })) })),
    gaps: inquiry.facts.gaps.map(gap => ({ line: gap.source.line, reason: gap.reason })),
  };
});
// The trace quotes the analyzed file, so it carries the upstream licence notice. Licences checked on 2026-12-07.
const licences: Record<string, string> = { "graphql/graphql-js": "MIT, Copyright GraphQL Contributors", "emotion-js/emotion": "MIT",
  "thi-ng/umbrella": "Apache-2.0", "vercel/swr": "MIT", "alexreardon/memoize-one": "MIT", "sindresorhus/memoize": "MIT",
  "dcastil/tailwind-merge": "MIT", "toss/es-toolkit": "MIT" };
console.log(JSON.stringify({ case: item.id, repository: item.repository, commit: item.commit, path: item.path, sha256: item.sha256,
  licence: `${licences[item.repository]}. Source quoted for analysis; see https://github.com/${item.repository}/blob/${item.commit}/LICENSE`,
  question: holdout.question, hermes: { ...hermesPin, optimize: values.optimize ?? false }, unsupported: front.unsupported,
  assumptions: irAssumptions, contracts: pack.collections.map(collection => ({ constructor: collection.constructor,
    operations: collection.operations.map(operation => ({ method: operation.method, effect: operation.effect, clause: operation.clause,
      algorithm: operation.algorithm, key: operation.key, invalid: operation.invalid })) })),
  source: lines.map((code, index) => `${index + 1}: ${code}`), operations, inquiries: explained }, null, 2));
