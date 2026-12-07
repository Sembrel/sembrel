import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { combination, fixture, hash, recordId, taskById, type EvaluationCase, type Plan } from "./cognition-plan.ts";

const read = (file: string) => JSON.parse(readFileSync(file, "utf8"));
export const statuses = ["answered", "unanswered", "malformed", "timeout", "inactive", "case-timeout", "token-limit", "connection", "cancelled"];
export const outcomes = ["correct", "wrong", "missed", "appropriate abstention", "unsupported claim", "no answer"];

export function readRecords(plan: Plan, input: string) {
  const expected = new Map(plan.jobs.flatMap(job => job.cases).map(item => [combination(item), item]));
  type Row = EvaluationCase & { id: string; experiment: string; environment: string; sourceHash: string; source: unknown;
    blob: string | null; answer: string | null; status: string; outcome: string; cited: boolean; latencyMs: number;
    attempts: string[]; promptHashes: string[] };
  const records = new Map<string, Row>();
  const environments = new Map<string, Record<string, unknown>>();
  const complete = new Set<string>();
  let duplicates = 0;

  function visit(dir: string) {
    const entries = readdirSync(dir, { withFileTypes: true });
    if (entries.some(entry => entry.isFile() && entry.name === "environment.json")) {
      const env = read(join(dir, "environment.json"));
      const environment = hash(JSON.stringify(env));
      if (!env || !["local", "github-hosted"].includes(env.execution) || env.runtime !== plan.runtime)
        throw new Error("Invalid execution environment.");
      environments.set(environment, env);
      const results = join(dir, "results");
      if (!existsSync(results)) return;
      for (const entry of readdirSync(results, { withFileTypes: true })) {
        if (!entry.isFile() || !entry.name.endsWith(".json")) continue;
        const row = read(join(results, entry.name)) as Row;
        const key = combination(row);
        const item = expected.get(key);
        const task = item && taskById.get(item.task);
        const text = task && fixture(task);
        if (!item || !task || row.experiment !== plan.experiment || row.environment !== environment ||
            row.id !== recordId(plan, item, environment) || entry.name !== row.id + ".json" ||
            !statuses.includes(row.status) || !outcomes.includes(row.outcome) ||
            ![null, "yes", "no", "insufficient"].includes(row.answer) || typeof row.cited !== "boolean" ||
            !Array.isArray(row.attempts) || row.attempts.some(status => !statuses.includes(status)) ||
            !Array.isArray(row.promptHashes) || row.promptHashes.some(digest => !/^[a-f0-9]{64}$/.test(digest)) ||
            !Number.isFinite(row.latencyMs) || row.latencyMs < 0 || !/^[a-f0-9]{64}$/.test(row.sourceHash) ||
            JSON.stringify(row.source) !== JSON.stringify(task.source) ||
            (text !== undefined ? row.blob !== null || hash(text) !== row.sourceHash : !/^[a-f0-9]{40}$/.test(row.blob ?? "")))
          throw new Error(`Invalid evaluation record ${entry.name}.`);
        const previous = records.get(row.id);
        if (previous) {
          if (JSON.stringify(previous) !== JSON.stringify(row)) throw new Error(`Conflicting copies of ${row.id}.`);
          duplicates++;
        } else records.set(row.id, row);
        complete.add(key);
      }
      return;
    }
    for (const entry of entries) if (entry.isDirectory()) visit(join(dir, entry.name));
  }

  visit(input);
  return { expected, records, environments, complete, duplicates };
}
