import { createHash } from "node:crypto";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { functionOutcomes } from "../core/intelligence-synthesis.ts";
import { coldWorkspace } from "./cold-start.ts";

export const outcomeSources = {
  "src/copy.ts": `import { writeFileSync } from "node:fs";
export function copy(allowed: boolean) {
  if (!allowed) return "skipped";
  writeFileSync("report.txt", "contents");
  return "saved";
}`,
  "src/renamed.ts": `import { writeFileSync as write } from "node:fs";
export function deliver(ready: boolean) {
  if (ready) { write("report.txt", "contents"); return "saved"; }
  else { return "skipped"; }
}`,
  "src/archive.ts": `import { writeFileSync } from "node:fs";
export function copy(allowed: boolean) {
  writeFileSync("report.txt", "contents");
  if (!allowed) return "skipped";
  return "saved";
}`,
  "src/policy.ts": `export function choose(open: boolean, retry: boolean) {
  if (open) {
    if (retry) throw new Error("retry later");
    fallback();
  } else return "closed";
}`,
  "src/opaque.ts": `export function handle(open: boolean) {
  if (open) return "done";
  try { return "maybe"; } finally { cleanup(); }
}
export function walk(open: boolean) {
  if (open) return "done";
  while (work()) update();
  return "later";
}
export function callbacks(open: boolean, run?: () => void) {
  if (false) unreachable();
  if (open) {
    setTimeout(() => callback());
    run?.();
    return "queued";
  }
}`,
};

type Question = { name: string; from: string; truth: boolean[]; exit: string; calls: string[]; reason?: string };
const questions: Question[] = [
  { name: "early return skips the later write", from: "src/copy.ts#copy", truth: [true], exit: "return", calls: [] },
  { name: "continuation reaches the write", from: "src/copy.ts#copy", truth: [false], exit: "return", calls: ["writeFileSync"] },
  { name: "renamed inverted branch skips the write", from: "src/renamed.ts#deliver", truth: [false], exit: "return", calls: [] },
  { name: "renamed inverted branch reaches the write", from: "src/renamed.ts#deliver", truth: [true], exit: "return", calls: ["write"] },
  { name: "move write before guard", from: "src/archive.ts#copy", truth: [true], exit: "return", calls: ["writeFileSync"] },
  { name: "other branch retains its write", from: "src/archive.ts#copy", truth: [false], exit: "return", calls: ["writeFileSync"] },
  { name: "nested branch reaches explicit throw", from: "src/policy.ts#choose", truth: [true, true], exit: "throw", calls: [] },
  { name: "nested branch reaches fallthrough", from: "src/policy.ts#choose", truth: [true, false], exit: "fallthrough", calls: ["fallback"] },
  { name: "sibling branch returns", from: "src/policy.ts#choose", truth: [false], exit: "return", calls: [] },
  { name: "exception scope stays unresolved", from: "src/opaque.ts#handle", truth: [false], exit: "unknown", calls: [], reason: "outside the model" },
  { name: "loop scope stays unresolved", from: "src/opaque.ts#walk", truth: [false], exit: "unknown", calls: [], reason: "outside the model" },
  { name: "literal dead code, callbacks and optional calls stay out", from: "src/opaque.ts#callbacks", truth: [false, true], exit: "return", calls: ["setTimeout"] },
];

export function evaluateOutcomes() {
  const fixture = coldWorkspace(outcomeSources);
  try {
    const totals = { legacy: { correct: 0, wrong: 0, abstained: 0 }, branchValuesHidden: { correct: 0, wrong: 0, abstained: 0 },
      outcomes: { correct: 0, wrong: 0, abstained: 0 } };
    const failures: string[] = [];
    const sources = new Set<string>();
    const start = performance.now();
    let bytes = 0;
    for (const question of questions) {
      const prior = fixture.ask({ operation: "path", from: question.from });
      if (!Array.isArray(prior.steps) || prior.conditionalOutcomes !== undefined) throw new Error("Legacy trace response changed.");
      // The prior contract has a flat conditional flag and source order. A machine consumer has no path-specific answer.
      totals.legacy.abstained++;
      const report = fixture.ask({ operation: "outcomes", from: question.from }) as unknown as ReturnType<typeof functionOutcomes>;
      bytes += Buffer.byteLength(JSON.stringify(report));
      const project = (row: (typeof report.outcomes)[number]) => ({
        exit: row.exit.kind, calls: row.calls.map(call => call.expression.split("(")[0]), reason: row.exit.reason,
      });
      const expected = ({ exit, calls, reason }: Question) => ({ exit, calls, reason });
      const grade = (candidates: ReturnType<typeof project>[], condition: "branchValuesHidden" | "outcomes") => {
        const distinct = new Map(candidates.map(value => [JSON.stringify(value), value]));
        if (distinct.size !== 1) totals[condition].abstained++;
        else {
          const answer = distinct.values().next().value!;
          const correct = answer.exit === question.exit && JSON.stringify(answer.calls) === JSON.stringify(question.calls) &&
            (!question.reason || answer.reason?.includes(question.reason));
          totals[condition][correct ? "correct" : "wrong"]++;
          if (!correct && condition === "outcomes") failures.push(`${question.name} expected ${JSON.stringify(expected(question))}, received ${JSON.stringify(answer)}`);
        }
      };
      grade(report.outcomes.map(project), "branchValuesHidden");
      const matched = report.outcomes.filter(row => JSON.stringify(row.conditions.map(condition => condition.truthy)) === JSON.stringify(question.truth));
      for (const row of matched) {
        if (row.inference !== "derived") throw new Error("An outcome lacks its inference label.");
        for (const source of [row.exit.source, ...row.conditions.map(item => item.source), ...row.calls.map(item => item.source)]) {
          const file = outcomeSources[source.path as keyof typeof outcomeSources];
          if (!file?.split("\n")[source.line - 1]?.trim() || source.blob !== createHash("sha256").update(file).digest("hex")) {
            throw new Error("Invalid source citation.");
          }
          sources.add(`${source.path}:${source.line}`);
        }
      }
      grade(matched.map(project), "outcomes");
      if (!matched.length) failures.push(`${question.name} had no matching scenario`);
    }
    return { questions: questions.length, totals, failures, uniqueEvidenceLines: sources.size, meanOutcomeBytes: Math.round(bytes / questions.length),
      timing: { indexMs: fixture.indexMs, analysisMs: fixture.analysisMs, pairedQueryMs: Math.round(performance.now() - start) } };
  } finally { fixture.dispose(); }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const result = evaluateOutcomes();
  console.log(JSON.stringify(result, null, 2));
  if (result.failures.length || result.totals.outcomes.correct !== result.questions) process.exitCode = 1;
}
