import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { addEntity, contextForPath, importRepo, setLink } from "../core/service.ts";
import type { Store } from "../core/store.ts";
import { estimateTokens, taskContext, words } from "../core/task-context.ts";
import type { RetrievalMode } from "../core/task-context.ts";
import type { SemanticQuery } from "../core/embeddings.ts";
import type { EvalTask, Intent } from "./fixtures.ts";

export function gitRepository(root: string, files: Record<string, string>) {
  mkdirSync(root, { recursive: true });
  const git = (...args: string[]) => execFileSync("git", args, { cwd: root, stdio: "pipe" });
  git("init", "-q");
  git("config", "core.hooksPath", join(root, ".git", "no-hooks"));
  git("config", "core.autocrlf", "false");
  git("config", "user.name", "Sembrel Eval");
  git("config", "user.email", "eval@example.invalid");
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
  }
  git("add", "-A");
  git("commit", "-qm", "Evaluation snapshot");
  return root;
}

/** Imports a repository and records intent the way a team would after onboarding: a named rule linked to its implementation. */
export function prepare(store: Store, root: string, intent: Intent[], name: string) {
  const workspace = importRepo(store, { path: root, name });
  for (const item of intent) {
    const entity = addEntity(store, workspace.id, { kind: item.kind, name: item.name, description: "", expected: item.expected, parentId: null });
    store.transaction(() => store.run("UPDATE entities SET verification='verified' WHERE workspace_id=? AND id=?", workspace.id, entity.id));
    for (const path of item.implementedBy) {
      for (const target of contextForPath(store, workspace.id, path)) setLink(store, workspace.id, entity.id, target.id, "implemented by", false);
    }
  }
  return workspace;
}

/** A grep-style baseline: rank files by how many task terms they contain, read the top k in full. */
export function fileSearch(files: Record<string, string>, task: string, k = 5) {
  const terms = [...words(task)];
  const scored = Object.entries(files).map(([path, text]) => {
    const haystack = `${path} ${text}`.toLowerCase();
    const hits = terms.filter(term => haystack.includes(term));
    const occurrences = hits.reduce((sum, term) => sum + Math.min(5, haystack.split(term).length - 1), 0);
    return { path, score: hits.length + occurrences * 0.1, tokens: Math.ceil(text.length / 4) };
  }).filter(item => item.score > 0).sort((a, b) => b.score - a.score || a.path.localeCompare(b.path)).slice(0, k);
  return { paths: scored.map(item => item.path), tokens: scored.reduce((sum, item) => sum + item.tokens, 0) };
}

export interface TaskResult {
  task: string; fileRecall: number; intentRecall: number | null; essentialShare: number; tokens: number; ms: number;
  requirementRecall: number | null; constraintRecall: number | null; staleCitations: number;
  baseline: { fileRecall: number; tokens: number }; missing: string[];
}

export interface EvalRetrieval { retrieval?: RetrievalMode; semantic?: Map<string, { query: SemanticQuery; ms: number }> }

export function evaluateTasks(store: Store, workspace: string, files: Record<string, string>, tasks: EvalTask[], budget = 1_800, options: EvalRetrieval = {}) {
  const recorded = new Map(store.entities(workspace).map(item => [item.name, item.kind]));
  return tasks.map(item => {
    const embedded = options.semantic?.get(item.task);
    const started = performance.now();
    const context = taskContext(store, workspace, item.task, { budget, retrieval: options.retrieval, semantic: embedded?.query ?? null });
    const ms = performance.now() - started + (embedded?.ms ?? 0);
    const cited = new Set<string>();
    for (const entry of [...context.entities, ...context.requirements, ...context.decisions]) {
      for (const source of entry.sources) cited.add(source.replace(/:\d+$/, ""));
    }
    for (const file of context.files) cited.add(file.path);
    for (const test of context.tests) cited.add(test.path);
    const found = item.files.filter(path => cited.has(path));
    const names = new Set([...context.requirements, ...context.decisions].map(entry => entry.name));
    const recall = (expected: string[]) => expected.length ? expected.filter(name => names.has(name)).length / expected.length : null;
    const baseline = fileSearch(files, item.task);
    return {
      task: item.task,
      fileRecall: found.length / item.files.length,
      intentRecall: recall(item.intent),
      requirementRecall: recall(item.intent.filter(name => recorded.get(name) === "requirement")),
      constraintRecall: recall(item.intent.filter(name => recorded.get(name) === "decision")),
      staleCitations: [...context.entities, ...context.requirements, ...context.decisions].filter(entry => entry.freshness === "stale").length,
      essentialShare: cited.size ? found.length / cited.size : 0,
      tokens: estimateTokens(context), ms,
      baseline: { fileRecall: item.files.filter(path => baseline.paths.includes(path)).length / item.files.length, tokens: baseline.tokens },
      missing: [...item.files.filter(path => !cited.has(path)), ...item.intent.filter(name => !names.has(name))],
    } satisfies TaskResult;
  });
}

export function summarize(results: TaskResult[]) {
  const mean = (values: number[]) => values.length ? values.reduce((a, b) => a + b, 0) / values.length : 0;
  const intents = results.map(item => item.intentRecall).filter((value): value is number => value !== null);
  const valid = (field: "requirementRecall" | "constraintRecall") =>
    results.map(item => item[field]).filter((value): value is number => value !== null);
  return {
    tasks: results.length, fileRecall: mean(results.map(item => item.fileRecall)), intentRecall: mean(intents),
    requirementRecall: valid("requirementRecall").length ? mean(valid("requirementRecall")) : null,
    constraintRecall: valid("constraintRecall").length ? mean(valid("constraintRecall")) : null,
    staleCitations: results.reduce((total, item) => total + item.staleCitations, 0),
    essentialShare: mean(results.map(item => item.essentialShare)), tokens: mean(results.map(item => item.tokens)), ms: mean(results.map(item => item.ms)),
    baselineFileRecall: mean(results.map(item => item.baseline.fileRecall)), baselineTokens: mean(results.map(item => item.baseline.tokens)),
  };
}

/** Reads a working tree into memory for the baseline, limited to the files Sembrel would consider. */
export function readTree(root: string, paths: string[]) {
  return Object.fromEntries(paths.map(path => [path, readFileSync(join(root, path), "utf8")]));
}
