import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { parseArgs } from "node:util";
import adjudicated from "./cognition-ir-adjudicated.json" with { type: "json" };
import frozen from "./cognition-ir-transfer.json" with { type: "json" };

/**
 * Rescores the frozen `ir-transfer-1` holdout outputs under the frozen labels and under the separate adjudicated label
 * set, with each sensitivity applied on its own. It reads recorded analyzer output only, never reruns the analyzer, and
 * first checks that it reproduces the recorded frozen totals exactly.
 */
const { values } = parseArgs({ options: { results: { type: "string" } } });
const path = values.results ?? new URL("./research/checkpoint-4/holdout-results.jsonl", import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1");
const bytes = readFileSync(path);
const sha256 = (data: string | Buffer) => createHash("sha256").update(data).digest("hex");
if (sha256(bytes.toString("utf8").replaceAll("\r\n", "\n")) !== adjudicated.base.resultsSha256) throw new Error("The frozen results file changed.");
if (sha256(readFileSync(new URL("./cognition-ir-transfer.json", import.meta.url), "utf8").replaceAll("\r\n", "\n")) !== adjudicated.base.manifestSha256)
  throw new Error("The frozen manifest changed.");
const rows = bytes.toString("utf8").trim().split(/\r?\n/).map(line => JSON.parse(line));
const recorded = rows.find(row => row.kind === "totals").totals as Record<string, Record<string, number>>;
const outcomes = rows.filter(row => row.kind === "holdout");

type Verdict = { verdict: string; conditions: string[]; speculative: boolean };
type Label = "supported" | "conditional" | "not-supported";
// Identical to score() in eval/cognition-ir.ts.
function score(label: Label, verdicts: Verdict[], contradictionExpected: boolean) {
  const decided = verdicts.filter(item => !item.speculative);
  const supported = decided.filter(item => item.verdict === "supported");
  const unconditional = supported.filter(item => !item.conditions.some(condition => / is undefined$/.test(condition)));
  if (label === "not-supported") {
    if (supported.length) return "incorrect";
    return contradictionExpected && decided.some(item => item.verdict === "contradicted") ? "correct-complete" : "correct-abstention";
  }
  if (decided.some(item => item.verdict === "contradicted") && !supported.length) return "incorrect";
  if (label === "conditional") return unconditional.length ? "incorrect" : supported.length ? "correct-complete" : "missed";
  return supported.length ? "correct-complete" : "missed";
}
// A conditional label whose condition is not an omitted argument (case 4) can only be credited with support carrying
// that exact condition. The analyzer never states a primitive-argument condition, so any support there is unconditional.
const conditionMatches = (id: string) => id === "thing-memoize1";

type Labels = Map<string, { label: Label; contradiction: boolean } | null>;
const original: Labels = new Map([...frozen.cases, ...frozen.mutants].map(item => [item.id,
  { label: item.label as Label, contradiction: /contradicted/.test(("note" in item && item.note) || "") }]));
const adjudicatedLabels = (sensitivity?: "S1" | "S2" | "S3" | "S4"): Labels => new Map(adjudicated.cases.map(item => {
  const override = sensitivity && "sensitivity" in item ? (item.sensitivity as unknown as Record<string, string | undefined>)[sensitivity] : undefined;
  const label = override ?? item.adjudicated;
  if (label === "excluded") return [item.id, null];
  return [item.id, { label: label as Label, contradiction: "contradictionComplete" in item && item.contradictionComplete === true }];
}));

function totals(labels: Labels) {
  const out: Record<string, Record<string, number>> = {};
  const perCase: Record<string, Record<string, string>> = {};
  for (const row of outcomes) {
    const entry = labels.get(row.id);
    if (!entry) continue;
    for (const [arm, outcome] of Object.entries(row.arms as Record<string, { verdicts: Verdict[] }>)) {
      let result = score(entry.label, outcome.verdicts, entry.contradiction);
      if (entry.label === "conditional" && result === "correct-complete" && !conditionMatches(row.id)) result = "incorrect";
      out[arm] ??= {}; out[arm][result] = (out[arm][result] ?? 0) + 1;
      (perCase[row.id] ??= {})[arm] = result;
    }
  }
  return { cases: [...labels.values()].filter(Boolean).length, totals: out, perCase };
}

const frozenRescore = totals(original);
for (const [arm, counts] of Object.entries(recorded))
  for (const key of new Set([...Object.keys(counts), ...Object.keys(frozenRescore.totals[arm])]))
    if ((counts[key] ?? 0) !== (frozenRescore.totals[arm][key] ?? 0)) throw new Error(`Rescoring does not reproduce the frozen totals for ${arm}.`);

const report = {
  kind: "rescore", frozenReproduced: true, results: adjudicated.base.resultsSha256, adjudication: adjudicated.experiment,
  original: frozenRescore,
  adjudicated: totals(adjudicatedLabels()),
  sensitivities: Object.fromEntries((["S1", "S2", "S3", "S4"] as const).map(name => [name, totals(adjudicatedLabels(name)).totals])),
};
console.log(JSON.stringify(report, null, 2));
