# Investigation audit benchmark

`eval/audit-benchmark.ts` runs the 113 authored tuning questions in `audit-cases.json`, or the separate 25-question set with `--mode holdout`. The sets have different roles. Engine changes may use the tuning set. Do not tune on holdout output; after an evaluation has been inspected it is a regression set, and another independently authored set is needed for a fresh generalization claim.

The current corpus includes Fieldnotes, Sembrel source, neutronide, an authored event/plugin service, an authored monorepo/API/CLI, a deliberately unsupported polyglot project, and optional pinned open-source libraries. The fixtures are useful adversarial controls, not a representative sample of all software. The 100-case count by itself establishes no coverage guarantee.

## Running a comparable evaluation

Use a disposable database and keep its access key with that copy. A reused corpus directory freezes its published source revision. Candidate and lexical retrieval read the same retained indexed bytes; changes in the current Sembrel tree are reported as `changedInputPaths`. A fresh corpus directory intentionally captures a new source snapshot. Do not compare two source snapshots without disclosing the difference.

```powershell
node eval/audit-benchmark.ts --scratch C:/Temp/sembrel-audit/corpus --neutronide-db C:/Temp/sembrel-audit/neutronide.sqlite --cold-architecture --out C:/Temp/sembrel-audit/main.json --capture C:/Temp/sembrel-audit/answers
node eval/audit-benchmark.ts --scratch C:/Temp/sembrel-audit/corpus --mode holdout --extra-repos C:/Temp/sembrel-audit/repos --holdout-dir C:/Temp/sembrel-architecture --out C:/Temp/sembrel-audit/holdout.json
```

`--check` exits unsuccessfully for failed assertions, skipped cases, or an empty selection. Skipped cases always appear in the report, even without this flag. `--repo NAME` selects a subset explicitly. `--implementation PATH` loads an archived Sembrel module exporting `inspectIntelligence` so both implementations can be scored against the same indexed snapshot; this path is trusted evaluator code and must never name indexed repository code.

The additional source checkouts are pinned at these revisions and read through Git objects. No package scripts, project commands, Git hooks, or indexed application code execute.

| Repository | Commit |
| --- | --- |
| p-retry | `ac3c4cdb7f015e1f71825e4274e2323a49b615eb` |
| p-memoize | `2822ff68ddecfef0abbddb8b52295f6d2f012fa4` |
| mitt | `6b41670516ed8e8b738612f60491995470aa63b3` |
| quick-lru | `651b51f02e3bae95918c51d8f4fd4fb5d8effda2` |
| p-debounce | `7fd1617e1ee9dac490fb659f59bd1e9f04d92c47` |

The earlier express and VS Code sample selections are defined by immutable revisions and exact file lists in `architecture-holdout.json`. Directory snapshots reused by this runner are bound to the reported content manifest; they do not by themselves prove origin from an upstream commit.

## Scoring and its limits

The evaluator has three separate checks, and reports each separately:

1. Existing expected kinds, intents, abstentions, required answer terms and rejected decoys. Required terms must occur on the answer surface. Echoing the question, parsed goal, or a gap mentioning the missing identifier cannot earn credit.
2. Mechanical evidence invariants from `audit-metrics.ts`: exact investigation identity; current source revision and generation; published blob matches; positive readable citation lines; claim citation and inference labels; workflow parent presence; call-site citations; stored or declared-type-backed caller transitions; and qualified inferred interface dispatch.
3. A source-reviewed subset of authored fixture contracts in `audit-truth.ts`. These require actual functional stages and caller edges, prohibit selected sibling-call-as-sequence errors, and require uncertainty about an unproven concurrent condition. Source anchors must still exist in the indexed corpus. These are agent-reviewed tuning labels, not independent human ground truth.

Passing these checks does **not** establish that cited source entails every prose statement, that a path is feasible for a particular input, that callbacks execute in a particular order, or that the answer is complete and useful. A manual claim review remains necessary. Neither a method inventory nor a correct component name is treated as an end-to-end understanding result.

## Cost and performance reporting

Each result records first-request latency, CPU usage, output size, files cited, exploration work, cache status and an immediate repeated request. A repeated request must have the same observable answer at the same published revision. `--cold-architecture` removes derived architecture rows before each question; parser, index, operating-system, and other synthesis caches stay warm. Its timings must not be called a full cold start.

Lexical retrieval and the candidate's bounded output use the same display budget (default 7,200 characters, estimated as 1,800 tokens). The full candidate answer is also measured. Full-answer symbol recall must not be compared with a short lexical result as though they consumed equal context. Compute budgets are not equal: the lexical arm scans source lines; the candidate uses a precomputed index and graph. The runner makes this difference explicit rather than claiming an equal-cost superiority experiment.

Process maximum RSS includes corpus preparation and validation, and is reported in KiB. It is not isolated investigation peak memory. Database size includes the main file, WAL, and SHM. Concurrent user latency, browser responsiveness, full rebuilds, incremental indexing and coding-agent task correctness require separate controlled evaluations.

## Initial evaluator audit, 2026-12-09

The previous runner could silently omit unavailable repositories and count identifiers that appeared only in the parsed question as successful answers. It compared lexical lines from the current filesystem with investigations over a reused, older database snapshot. These weaknesses inflated confidence and made before/after numbers hard to interpret.

A strengthened run against the existing frozen corpus and architecture revision 12 completed all 113 tuning questions: 93 passed the stricter answer checks, 20 failed, zero mechanical provenance/transition violations, and zero cached-repeat changes. p50 first-request latency was 106 ms, p95 3,818.3 ms, and median repeated-request latency was 2.6 ms. The run predates the added source-reviewed functional contracts and later engine edits. It is an evaluator checkpoint, not a release result, and should be repeated after the implementation stabilizes.

The first six event/plugin functional contracts passed five cases; the transport-disconnect investigation failed to find the recovery-to-cancellation caller relationship. These assertions supplement the test corpus without altering the old expectation files. Full reports and captured answers should accompany the final release audit; later measurements supersede these intermediate numbers.

## Final audit candidate, 2026-12-09

Architecture revision 20, analyzer 8, measured with no competing build or test process. Tuning: 106/113 passed, 8/8 fixture contracts, zero evidence violations, zero repeat changes; p50 141.6 ms, p95 5,185.6 ms, repeat p50 3.4 ms. Holdout: 15/25 passed, zero evidence violations; p50 20.2 ms, p95 4,054.6 ms. Seven holdout failures are abstentions on single-file function-module libraries. That holdout has been inspected and is now a regression set; write a new independent set before claiming generalization. Case-level results and failures are in [the system audit](system-audit-2026-12.md).

The [accuracy follow-up](accuracy-improvement-2026-12.md) uses this same frozen corpus and evaluator for regression,
and adds `node eval/accuracy-benchmark.ts --out=REPORT.json`. Its ten authored callable cases were frozen before
implementation; five development and five validation cases are reported separately. Validation shares the same
fixture family and author. The original holdout is now an inspected regression set, and neither result establishes
independent human comprehension accuracy. Complete sanitized case results accompany that report.
