# Running Project Cognition evaluations

`cognition-actions-v1` is a separate experiment from the frozen Windows Analyzer 6 holdout. It reuses the historical tasks, prompts, and conditions. Its request limits, task-local G/Gf contract state, runtime environment, and sample accounting differ. Archive and report the two experiments separately.

## GitHub Actions

The [manual workflow](../.github/workflows/cognition-evaluation.yml) starts with one pinned Q8_0 model, condition B, and generated development tasks `d1,d3` in two jobs. Use the full SHA of the dispatch ref as `source_revision`. GitHub requires the manual workflow to exist on the default branch before dispatch. Review the workflow and benchmark sources on `research/cognition-actions`, publish eligible files through a reviewed PR, and then dispatch the reviewed revision. [GitHub dispatch documentation](https://docs.github.com/en/actions/reference/workflows-and-actions/events-that-trigger-workflows#workflow_dispatch)

After explicit approval to commit and publish, the commands start from the dedicated research branch. Stage by file and review the staged diff so parallel Analyzer 5/6 work enters the branch only if it is approved and required. The workflow needs the historical Analyzer 6 source modules and the frozen task data, which are still unpublished in this checkout. Use distinct commits for the reviewed Analyzer 5/6 baseline, the sharded runner and its workflow, and the symbolic prototype. A historical archive is not a source checkout for Actions.

```powershell
git status --short --branch
git diff --cached
git commit -m "Preserve Analyzer 5 and 6 research baseline"
# Stage and inspect the runner, workflow and evaluation documentation.
git diff --cached
git commit -m "Shard Cognition evaluations for manual GitHub Actions runs"
# Stage and inspect the symbolic evaluator, tests and Phase II documentation.
git diff --cached
git commit -m "Prototype declarative guarded-mutation reasoning"
git push -u origin research/cognition-actions
# Once the reviewed workflow is on the default branch, select the reviewed ref and its SHA.
gh workflow run cognition-evaluation.yml --ref research/cognition-actions -f source_revision=FULL_REVIEWED_SHA
```

Ubuntu 24.04 jobs install Node 24 with locked dependencies and Ollama 0.40.21 from a digest-checked release asset. The service listens on loopback with cloud inference disabled and is cleaned up as an owned process group. The runner checks the installed model's manifest digest, quantization and runtime before a schema-constrained smoke completion. Model downloads live in runner temporary storage. The initial workflow caches npm dependencies only. The default model is about 2.7 GB, and multiple quantizations would consume a large share of the repository cache before any reuse has been measured. [Ollama release](https://github.com/ollama/ollama/releases/tag/v0.40.21) · [GitHub storage billing](https://docs.github.com/en/billing/concepts/product-billing/github-actions)

Only bundled fixtures and named public corpus repositories are available to the workflow. Corpus access fetches the exact Git commit into a scratch bare repository and reads a blob as data. Artifacts contain planned and observed identities, per-attempt statuses, counts, timing, hashes and a controlled shard progress log. Raw prompts, replies, model weights, service logs, local archives and databases stay outside artifact paths. The workflow uses contents-read permissions and does not persist checkout credentials. Artifact retention is seven days.

The plan is published before inference starts. A failed shard leaves finished case records available to aggregation. A GitHub re-run can resume from that job's earlier artifacts within the same workflow run. The aggregate lists missing combinations, rejects conflicting records, and publishes both `report.json` and `report.md`. Timeouts, malformed responses and other unanswered cases count as observed records with explicit statuses. The default smoke succeeds only when both planned cases produce answers. Missing combinations have no record. A terminated in-flight case stays eligible for resume.

### Capacity

Sembrel/sembrel was public with Actions enabled when checked on 2026-12-07. Standard hosted runners for public repositories have no compute charge under GitHub's published billing rules. Account concurrency and pooled storage usage remain account-specific and were not verified.

The two-shard smoke has a ceiling of 103 hosted runner-minutes from its job timeouts, including plan and aggregation. The full historical matrix would have 19 model/condition pairs. An illustrative five-way split would need 95 shard jobs and at most 4,288 runner-minutes including setup and aggregation. Actual usage needs a hosted smoke measurement. Job concurrency is capped at 10, with a 22-minute evaluation subprocess limit and a 45-minute job limit. Keep `expanded` off until the two-shard hosted smoke succeeds and the owner checks usage and permissions. Size later shards against measured per-case duration. Separate latency benchmarks from parallel correctness runs. [Actions limits](https://docs.github.com/en/actions/reference/limits) · [GitHub Actions billing](https://docs.github.com/en/billing/concepts/product-billing/github-actions)

## Local smoke and reproducibility

Run with an already installed public model and a loopback Ollama 0.40.21 runtime. Use a temporary directory outside the checkout for the plan, shard output and report. The same plan can be used in both worker processes. Start them sequentially when they share one Ollama service.

```powershell
$evalDir = Join-Path $env:TEMP 'sembrel-cognition-smoke'
New-Item -ItemType Directory -Path $evalDir -Force | Out-Null
$revision = git rev-parse HEAD
$model = 'qwen3.5:2b-q8_0@0689d44085e06d165161a8a9a1731344278cfb5aade63a3c3dbdb48ab54b130a@Q8_0'
node eval/cognition-shard.ts plan --revision $revision --models $model --conditions B --tasks 'd1,d3' --shards 2 --plan "$evalDir/plan.json"
node eval/cognition-shard.ts run --plan "$evalDir/plan.json" --job 0 --out "$evalDir/shards" --smoke
node eval/cognition-shard.ts run --plan "$evalDir/plan.json" --job 1 --out "$evalDir/shards" --smoke
node eval/cognition-aggregate.ts --plan "$evalDir/plan.json" --input "$evalDir/shards" --out "$evalDir/report"
```

Use quotes around comma-separated values in PowerShell when building commands from arguments. Repeating either `run` command resumes it. A different runtime directory can use `--resume-from PATH` to skip validated combinations from existing shard artifacts. Retain those artifacts for aggregation. Use a new output directory and plan after changing any hashed source or configuration. `--repeat` counts independent repetitions. A condition's internal inquiry calls are recorded separately from that repetition number.

Each result identity includes source revision, task, prompt and harness file hashes, model identity and digest, quantization, inference configuration, condition and independent repetition. Each result records source and prompt hashes and environment identity. Reports group timing and outcomes by the recorded environment so Windows timings stay separate from GitHub-hosted Linux. Absolute Windows wall times from the old run include periods when the machine was suspended. The configured thread count, generation limits, source scope, and actual model digest are recorded alongside new results.

The shards share a plan and record format independently of the condition adapter. Future deterministic research can reuse planned task identities, atomic result publication, resume and aggregation with a new experiment ID and condition adapter. Semantic regressions can already run directly as source-only tests. Use a separately controlled workload for contention or timing comparisons.
