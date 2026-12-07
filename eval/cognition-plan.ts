import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { generated, tasks, type Task } from "./hybrid-tasks.ts";

export const experiment = "cognition-actions-v1";
export const runtime = "ollama 0.40.21";
export const settings = {
  contextTokens: 8192, maxOutputTokens: 500, timeoutMs: 120_000, inactivityMs: 75_000,
  caseMs: 360_000, threads: 2, retries: 1, temperature: 0, seed: 7, think: false, inquiryRounds: 2,
};
export const conditions = ["A", "B", "C", "D", "E", "F", "Ff", "G", "Gf"] as const;
export type Condition = typeof conditions[number];
export interface Model { tag: string; digest: string; quantization: string }
export interface EvaluationCase { model: Model; task: string; condition: Condition; round: number }
export interface Plan {
  experiment: string; revision: string; runtime: string; settings: typeof settings;
  hashes: Record<string, string>; jobs: { index: number; model: Model; condition: Condition; shard: number; cases: EvaluationCase[] }[];
}

export const hash = (value: string | Buffer) => createHash("sha256").update(value).digest("hex");
export const combination = (item: EvaluationCase) => JSON.stringify([item.model.tag, item.model.digest, item.model.quantization, item.condition, item.task, item.round]);
export const runIdentity = (plan: Plan) => hash(JSON.stringify([plan.experiment, plan.revision, plan.runtime, plan.settings, plan.hashes]));
export const recordId = (plan: Plan, item: EvaluationCase, environment: string) => hash(JSON.stringify([runIdentity(plan), combination(item), environment]));
export const revision = () => execFileSync("git", ["rev-parse", "HEAD"], { encoding: "utf8", timeout: 5_000 }).trim();
export const taskById = new Map(tasks.map(task => [task.id, task]));
export const publicRepos: Record<string, string> = {
  "quick-lru": "sindresorhus/quick-lru", memoize: "sindresorhus/memoize", mitt: "developit/mitt",
  once: "isaacs/once", "p-debounce": "sindresorhus/p-debounce", "p-retry": "sindresorhus/p-retry",
};
export function fixture(task: Task) {
  return "generated" in task.source ? generated[task.source.generated][task.source.path] : undefined;
}

export function boundedInteger(value: string, min: number, max: number) {
  if (!/^\d+$/.test(value) || Number(value) < min || Number(value) > max) throw new Error(`Expected integer between ${min} and ${max}.`);
  return Number(value);
}

export function fileHashes() {
  const files = ["./hybrid-tasks.ts", "../core/hybrid-cognition.ts", "../core/general-knowledge.ts", "../core/local-model.ts",
    "../core/semantic-representation.ts", "./cognition-inference.ts", "./cognition-plan.ts", "./cognition-shard.ts",
    "./cognition-condition.ts", "./cognition-aggregate.ts", "./cognition-records.ts", "./cold-start.ts",
    "../core/code-analysis.ts", "../core/effect-composition.ts", "../core/effect-program.ts",
    "../core/intelligence.ts", "../core/intelligence-synthesis.ts", "../package-lock.json"];
  return Object.fromEntries(files.map(file => [file, hash(readFileSync(new URL(file, import.meta.url)))]));
}

export function makePlan(modelList: string, conditionList: string, taskList: string, shardCount: number, repeat: number, sourceRevision: string): Plan {
  const models = modelList.split(",").map(value => {
    const [tag, digest, quantization, ...extra] = value.trim().split("@");
    if (extra.length || !/^[a-z0-9][a-z0-9._-]*:[a-zA-Z0-9][a-zA-Z0-9._-]*$/.test(tag ?? "") ||
        !/^[a-f0-9]{64}$/.test(digest ?? "") || !/^[A-Z0-9_]+$/.test(quantization ?? ""))
      throw new Error("Expected public model tag@sha256-without-prefix@QUANTIZATION.");
    return { tag, digest, quantization };
  });
  const selected = conditionList.split(",").map(text => text.trim() as Condition);
  const taskIds = taskList.split(",").map(text => text.trim()).sort();
  const unique = (items: string[]) => new Set(items).size === items.length;
  if (!unique(models.map(model => model.tag)) || !unique(selected) || !unique(taskIds) ||
      selected.some(item => !conditions.includes(item)) || taskIds.some(id => !taskById.has(id)))
    throw new Error("Model tags, conditions and explicit task IDs must be recognized and unique.");
  if (shardCount > taskIds.length || models.length * selected.length * shardCount > 100)
    throw new Error("Use at most one shard per task and 100 jobs per dispatch.");
  const jobs: Plan["jobs"] = [];
  for (const model of models) for (const condition of selected) {
    for (let shard = 0; shard < shardCount; shard++) {
      const cases = taskIds.filter((_, index) => index % shardCount === shard)
        .flatMap(task => Array.from({ length: repeat }, (_, index) => ({ model, task, condition, round: index + 1 })));
      jobs.push({ index: jobs.length, model, condition, shard, cases });
    }
  }
  return { experiment, revision: sourceRevision, runtime, settings, hashes: fileHashes(), jobs };
}
