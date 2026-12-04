import { parseArgs } from "node:util";
import { setting } from "../core/env.ts";
import { cpSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { snapshot } from "../core/git.ts";
import { Store } from "../core/store.ts";
import { embedder, indexSemantic, modelInstalled, semanticModels } from "../core/embeddings.ts";
import type { SemanticModel, SemanticQuery } from "../core/embeddings.ts";
import type { RetrievalMode } from "../core/task-context.ts";
import { fixtures, selfHoldout, selfIntent, selfTasks } from "./fixtures.ts";
import type { EvalTask } from "./fixtures.ts";
import { evaluateTasks, gitRepository, prepare, readTree, summarize } from "./harness.ts";
import type { EvalRetrieval, TaskResult } from "./harness.ts";
import { holdoutCases, holdoutFiles, holdoutIntent } from "./holdout.ts";
import { previewFixtures } from "./preview-fixtures.ts";

const { values } = parseArgs({ options: { out: { type: "string" } } });
const percent = (value: number) => `${Math.round(value * 100)}%`;
const folder = mkdtempSync(join(tmpdir(), "sembrel-eval-"));
const store = new Store(":memory:");
const rows: { name: string; results: TaskResult[] }[] = [];
const tight: TaskResult[] = [];
let heldOut: TaskResult[] = [];
// Every prepared repository with its tasks, grouped into tuning and holdout sets for the retrieval comparison.
const suites: { workspace: string; files: Record<string, string>; tasks: EvalTask[]; group: "tuning" | "holdout" }[] = [];
const comparison: string[] = [];
const models = (setting("EVAL_MODELS")?.split(",") ?? Object.keys(semanticModels)).filter(model =>
  model in semanticModels && modelInstalled(model as SemanticModel)) as SemanticModel[];
try {
  for (const fixture of fixtures) {
    const root = gitRepository(join(folder, fixture.name.split(" ")[0]), fixture.files);
    const workspace = prepare(store, root, fixture.intent, fixture.name);
    rows.push({ name: fixture.name, results: evaluateTasks(store, workspace.id, fixture.files, fixture.tasks) });
    suites.push({ workspace: workspace.id, files: fixture.files, tasks: fixture.tasks, group: "tuning" });
    tight.push(...evaluateTasks(store, workspace.id, fixture.files, fixture.tasks, 800));
  }
  // Sembrel's own source, copied into a temporary repository so the evaluation reads a committed snapshot.
  const self = join(folder, "sembrel");
  for (const path of ["app", "core", "bin", "eval", "tests", "README.md", "ARCHITECTURE.md", "AGENTS.md", "package.json"]) {
    // The evaluation's own task lists name the expected files, so they are not part of the searched corpus.
    cpSync(resolve(path), join(self, path), { recursive: true, filter: source => !/[\\/]eval[\\/](?:fixtures|holdout|preview-fixtures|agent-scenarios)\.ts$/.test(source) });
  }
  gitRepository(self, {});
  const files = readTree(self, snapshot(self).files.map(file => file.path));
  const workspace = prepare(store, self, selfIntent, "Sembrel (this repository)");
  rows.push({ name: `Sembrel (this repository, ${Object.keys(files).length} files)`, results: evaluateTasks(store, workspace.id, files, selfTasks) });
  tight.push(...evaluateTasks(store, workspace.id, files, selfTasks, 800));
  suites.push({ workspace: workspace.id, files, tasks: selfTasks, group: "tuning" }, { workspace: workspace.id, files, tasks: selfHoldout, group: "holdout" });
  const holdout = prepare(store, gitRepository(join(folder, "holdout"), holdoutFiles), holdoutIntent, "Field operations");
  heldOut = evaluateTasks(store, holdout.id, holdoutFiles, holdoutCases);
  suites.push({ workspace: holdout.id, files: holdoutFiles, tasks: holdoutCases, group: "holdout" });
  for (const fixture of previewFixtures) {
    const workspace = prepare(store, gitRepository(join(folder, fixture.name.split(" ")[0]), fixture.files), fixture.intent, fixture.name);
    suites.push({ workspace: workspace.id, files: fixture.files, tasks: fixture.tasks, group: "holdout" });
  }

  // Retrieval comparison at equal budgets. Hybrid runs only for models present in SEMBREL_MODEL_DIR; nothing is downloaded here.
  const modes: { label: string; retrieval: RetrievalMode; model?: SemanticModel }[] = [
    { label: "Lexical", retrieval: "lexical" }, { label: "Structural (default)", retrieval: "structural" },
    ...models.map(model => ({ label: `Hybrid · ${model}`, retrieval: "hybrid" as const, model })),
  ];
  const throughput: string[] = [];
  for (const mode of modes) {
    let options: EvalRetrieval = { retrieval: mode.retrieval };
    if (mode.model) {
      const loadStarted = performance.now();
      const model = await embedder(mode.model, "cpu");
      const loadMs = performance.now() - loadStarted;
      let concepts = 0, indexMs = 0;
      for (const workspace of new Set(suites.map(suite => suite.workspace))) {
        const started = performance.now();
        concepts += (await indexSemantic(store, workspace, model)).embedded;
        indexMs += performance.now() - started;
      }
      const semantic = new Map<string, { query: SemanticQuery; ms: number }>();
      for (const suite of suites) for (const task of suite.tasks) {
        const started = performance.now();
        const [vector] = await model.embed([task.task], "query");
        semantic.set(task.task, { query: { model: mode.model, vector, backend: "cpu" }, ms: performance.now() - started });
      }
      options = { ...options, semantic };
      throughput.push(`- ${mode.model}: model load ${Math.round(loadMs)} ms; ${concepts.toLocaleString()} concepts embedded in ${(indexMs / 1000).toFixed(1)} s ` +
        `(${Math.round(concepts / (indexMs / 1000))} concepts/s, CPU, ${model.threads} threads).`);
    }
    for (const group of ["tuning", "holdout"] as const) {
      for (const budget of [1_800, 800]) {
        const results = suites.filter(suite => suite.group === group)
          .flatMap(suite => evaluateTasks(store, suite.workspace, suite.files, suite.tasks, budget, options));
        const s = summarize(results);
        const optional = (value: number | null) => value === null ? "—" : percent(value);
        comparison.push(`| ${mode.label} | ${group} | ${budget.toLocaleString()} | ${s.tasks} | ${percent(s.fileRecall)} | ${percent(s.intentRecall)} | ` +
          `${optional(s.requirementRecall)} | ${optional(s.constraintRecall)} | ${s.staleCitations} | ` +
          `${percent(1 - s.essentialShare)} | ${Math.round(s.tokens)} | ${s.ms.toFixed(1)} ms |`);
      }
    }
  }
  if (throughput.length) comparison.push("", "Semantic indexing on this machine:", ...throughput);
} finally {
  store.close();
  rmSync(folder, { recursive: true, force: true });
}

const all = summarize(rows.flatMap(row => row.results));
const separate = summarize(heldOut);
const lines = [
  "# Retrieval evaluation", "",
  `Generated by \`npm run eval\` on ${new Date().toISOString().slice(0, 10)}. Budget: 1,800 tokens per task.`, "",
  "| Repository | Tasks | Essential files found | Recorded intent found | Context tokens | File-search baseline: files found | Baseline tokens read |",
  "| --- | --- | --- | --- | --- | --- | --- |",
  ...rows.map(row => {
    const s = summarize(row.results);
    return `| ${row.name} | ${s.tasks} | ${percent(s.fileRecall)} | ${percent(s.intentRecall)} | ${Math.round(s.tokens)} | ${percent(s.baselineFileRecall)} | ${Math.round(s.baselineTokens)} |`;
  }),
  `| **All** | ${all.tasks} | **${percent(all.fileRecall)}** | **${percent(all.intentRecall)}** | ${Math.round(all.tokens)} | ${percent(all.baselineFileRecall)} | ${Math.round(all.baselineTokens)} |`,
  "", `With an 800-token budget: ${percent(summarize(tight).fileRecall)} of essential files and ${percent(summarize(tight).intentRecall)} of recorded intent, ` +
    `averaging ${Math.round(summarize(tight).tokens)} tokens. Omitted items remain reachable through \`expand_context\`.`,
  "",
  "## Historical Sema self-evaluation regression (2026-12-03)",
  "",
  "Sema's own row fell from 100% (85 files) to 93% (108) and 87% (120) as the repository grew. Investigation found three causes:",
  "- **Answer leakage.** The evaluation copied `eval/fixtures.ts`, which contains every task and its expected files, into the corpus it searched. It is now excluded (with `eval/holdout.ts`).",
  "- **Random tie-breaking.** Entity IDs derive from a random repository ID and every ranking tie was broken by ID, so the same code produced different results on each run (for example 75% vs 80% on the tuning set at 800 tokens). Ties now break by name, cited path, then ID; three consecutive runs give identical results. Earlier single-run comparisons in this file's history were affected by this noise.",
  "- **Generic single words.** In \"pull request\", \"request\" matches one-word titles (`app/request.ts`, a requirement) with high rarity weight. A coordination factor and a rule reserving slots for the top match's dependencies were both tried; neither changed recall once runs were deterministic, so both were removed.",
  "- **Lexical ranking cannot see code.** `core/github/jobs.ts` matches the webhook task only through aliases. Hybrid retrieval, which embeds cited source excerpts, is the general remedy; the structural default still misses it.",
  "The original semantic comparison used 23 tuning and eight holdout tasks. The developer preview added four holdout tasks on two new synthetic repositories. Holdout tasks were not used to tune ranking weights.",
  "",
  "## Tuning history", "",
  "The fixtures and tasks were written before any tuning. The first run found 98% of essential files: decision records were indexed",
  "by title only, so an ADR about integer money was missed. The fix was general (index each record's first paragraph); no task-",
  "specific weights were added. Because the same author wrote the fixtures and the ranking, treat these numbers as a regression",
  "baseline rather than an independent benchmark.",
  "", "## Misses", "",
  ...rows.flatMap(row => row.results.filter(item => item.missing.length).map(item => `- ${row.name}: “${item.task}” — missing ${item.missing.join(", ")}`)),
  "", "## Phase 4 holdout", "",
  `${separate.tasks} tasks on a fixture created after the Phase 4 ranking and packing changes: ${percent(separate.fileRecall)} essential files, ` +
    `${percent(separate.intentRecall)} recorded intent, and ${Math.round(separate.tokens)} estimated context tokens on average.`,
  "The first pass found 0% of essential files because CommonJS exports and imports were not extracted. Added generic, static support for top-level CommonJS syntax; ranking weights were unchanged. These tasks are now extraction regression cases, not an independent benchmark.",
  ...heldOut.filter(item => item.missing.length).map(item => `- “${item.task}” — missing ${item.missing.join(", ")}`),
  "", "## Retrieval modes compared", "",
  "Same tasks, budgets and packing; only the ranking differs. *Tuning* is every task above plus the tasks added for the semantic phase; " +
    "*holdout* is Sembrel's own holdout tasks (written before the semantic implementation and never used to choose weights or models) plus the Phase 4 holdout. " +
    "*Irrelevant* is the share of cited files that are not essential for the task (context also lists tests and dependents by design). " +
    "Latency is ranking time plus local query embedding, excluding model load.", "",
  "| Retrieval | Set | Budget | Tasks | Essential files | Intent | Requirements | Decisions | Stale entries | Irrelevant | Tokens | Latency |",
  "| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |",
  ...comparison,
  ...(models.length ? [] : ["", "No local embedding model was found in SEMBREL_MODEL_DIR, so hybrid retrieval was not evaluated in this run."]),
  "", "## Matched coding-agent runs", "",
  "No paid agent run is included. The opt-in `npm run eval:agent -- --run-paid --model MODEL` compares repository-only, structural, hybrid, and enriched conditions.",
  "It records the agent’s reported usage, observed Read calls, wall-clock time, and a separately executed completion and invariant check. Use `--check` for an offline fixture/runner check.",
  "", "## How to read this", "",
  "- *Essential files* are the files a careful engineer named for each task before tuning. Found means Sembrel cited the file in the context package.",
  "- *Recorded intent* is requirements and decisions a person added after import. The file-search baseline cannot find them because they exist only in Sembrel; that is the point of the product, but it also means this column measures retrieval of known intent, not discovery.",
  "- The baseline ranks files by task-term matches and reads the top five in full. Its token count is what an agent would spend reading those files.",
  `- Mean share of cited files that were essential: ${percent(all.essentialShare)}. Context also lists dependents and tests by design, so this is not a precision score.`,
  "- These are small, synthetic fixtures plus Sembrel's own source. They do not measure whether an agent completes the task faster or more correctly.",
];
if (values.out) writeFileSync(resolve(values.out), `${lines.join("\n")}\n`);
console.log((values.out ? lines.slice(4, 6 + rows.length + 1) : lines).join("\n"));
