import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { experiment, type Plan } from "./cognition-plan.ts";

import { outcomes, readRecords, statuses } from "./cognition-records.ts";

const { values } = parseArgs({ options: { plan: { type: "string" }, input: { type: "string" }, out: { type: "string" } } });
if (!values.plan || !values.input || !values.out) throw new Error("Aggregation requires --plan, --input and --out.");
const read = (file: string) => JSON.parse(readFileSync(file, "utf8"));
const plan = read(values.plan) as Plan;
if (plan.experiment !== experiment) throw new Error("Unsupported experiment.");
const { expected, records, environments, complete, duplicates } = readRecords(plan, values.input);
const rows = [...records.values()].sort((a, b) => a.id.localeCompare(b.id));
const missing = [...expected].filter(([key]) => !complete.has(key)).map(([, item]) => item);
const groups = new Map<string, typeof rows>();
for (const row of rows) {
  const key = JSON.stringify([row.environment, row.model.tag, row.model.digest, row.model.quantization, row.condition]);
  const group = groups.get(key) ?? [];
  group.push(row);
  groups.set(key, group);
}
const summary = [...groups].sort(([a], [b]) => a.localeCompare(b)).map(([, group]) => {
  const { environment, model, condition } = group[0];
  const count = (values: string[], field: "status" | "outcome") => Object.fromEntries(values.map(key =>
    [key, group.filter(row => row[field] === key).length]));
  const times = group.map(row => row.latencyMs).sort((a, b) => a - b);
  return { environment, model, condition, n: group.length, medianWallMs: times[Math.floor(times.length / 2)],
    byStatus: count(statuses, "status"), byOutcome: count(outcomes, "outcome"),
    correctCited: group.filter(row => row.outcome === "correct" && row.cited).length };
});
mkdirSync(values.out, { recursive: true });
writeFileSync(join(values.out, "records.jsonl"), rows.map(row => JSON.stringify(row) + "\n").join(""));
writeFileSync(join(values.out, "report.json"), JSON.stringify({ experiment, revision: plan.revision, hashes: plan.hashes,
  settings: plan.settings, environments: Object.fromEntries(environments), duplicates, expected: expected.size,
  observed: complete.size, missing, summary }, null, 2) + "\n");
const title = `# ${experiment}\n\nSource revision \`${plan.revision}\`. Observed ${complete.size} of ${expected.size} combinations. ` +
  `${duplicates} identical artifact copies deduplicated. Timing is grouped by execution environment.\n`;
const detail = summary.map(item => {
  const env = environments.get(item.environment)!;
  const failures = Object.entries(item.byStatus).filter(([status, n]) => status !== "answered" && n).map(([status, n]) => `${status} ${n}`);
  return `- ${item.model.tag} ${item.model.quantization} / ${item.condition} / ${env.execution} ${env.platform} (${item.environment.slice(0, 12)}) — ` +
    `${item.correctCited} correct and cited of ${item.n}, ${item.byOutcome["no answer"]} unanswered, median wall time ${item.medianWallMs} ms` +
    (failures.length ? `. Status counts ${failures.join(", ")}.` : ".");
});
const gaps = missing.map(item => `- ${item.model.tag} / ${item.condition} / ${item.task} / repeat ${item.round}`);
writeFileSync(join(values.out, "report.md"), [title, "## Results", ...detail, "", "## Missing combinations", ...gaps, ""].join("\n"));
console.log(`Observed ${complete.size}/${expected.size} planned combinations; ${missing.length} missing.`);
if (missing.length) process.exitCode = 2;
