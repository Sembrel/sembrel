# Project Cognition Phase III · Checkpoint 7

The summary inquiry now stores bounded derived artifacts in the workspace's SQLite database. A new process reuses a summary when its semantic profile and all source dependencies still match the published view. The inquiry shows the derivation revision, the revision checked for the answer, the artifact ID, the number of bodies analyzed, and any dependency or semantic-profile change. `sembrel intelligence summary "path.js#function"` and the equivalent authorized HTTP and MCP queries retain their existing names.

## Research and architecture

| Approach | Implication for this slice |
| --- | --- |
| Acar's self-adjusting computation and Adapton | Record dependencies when computing the answer. Validate on demand and reuse only work a query reaches. Adapton's computation graph includes ordered reads and forces. A flattened source vector is sufficient for the existing summary engine's deterministic, file-based reads. [Adaptive functional programming](https://doi.org/10.1145/503272.503296) · [Adapton paper and artifacts](https://adapton.org/) |
| Salsa and rustc | Separate the revision checked from the revision of the cached result. Salsa's `maybe_changed_after` revalidates dependencies. Rust's red-green algorithm can retain a parent when a recomputed child has an unchanged result fingerprint. This implementation validates source identities directly and does not propagate unchanged child output fingerprints. [Salsa algorithm](https://salsa-rs.github.io/salsa/reference/algorithm.html) · [Salsa implementation](https://github.com/salsa-rs/salsa/blob/master/src/function/maybe_changed_after.rs) · [rustc incremental queries](https://rustc-dev-guide.rust-lang.org/queries/incremental-compilation-in-detail.html) |
| Demanded summarization and Infer | Reuse summaries that are independent of callers and rederive them at affected call sites. Infer's `SummaryMetadata` stores dependencies and a completeness flag separately from its report. The selected implementation stores queried root summaries with transitive dependencies, so an affected root still analyzes its reachable bodies again. [Demanded summarization](https://doi.org/10.1145/3648441) · [Infer `Summary.ml`](https://github.com/facebook/infer/blob/main/infer/src/backend/Summary.ml) · [Infer dependency graph](https://github.com/facebook/infer/blob/main/infer/src/backend/AnalysisDependencyGraph.ml) |
| Differential Dataflow, Datalog and materialized views | Differential collections maintain timestamped differences and can retract prior facts through recursive operators. Soufflé exposes proof-tree provenance for derived tuples. These designs become relevant if one edit must update large sets of continuously published semantic facts. This workload has bounded on-demand artifacts and uses SQLite to validate a dependency vector when an artifact is requested. [Differential arrangements](https://github.com/TimelyDataflow/differential-dataflow/blob/master/mdbook/src/chapter_5/chapter_5_2.md) · [Soufflé provenance](https://souffle-lang.github.io/provenance) · [DBSP](https://arxiv.org/abs/2203.16684) |
| Doyle, de Kleer and database provenance | Distinguish justification from the resulting belief. An assumption-based truth maintenance system can retain alternate minimal assumption sets and rule out inconsistent ones. Independent proof paths stay in the payload, but loss of one dependency causes whole-artifact validation to fail and a fresh derivation. No assumption-set minimizer or provenance-semiring evaluator was added. [Doyle](https://doi.org/10.1016/0004-3702(79)90008-0) · [de Kleer](https://doi.org/10.1016/0004-3702(86)90080-9) · [Provenance as dependency analysis](https://doi.org/10.1017/S0960129511000211) |
| CodeQL databases | Keep extracted facts tied to the source that produced them. Sembrel uses its existing published file and blob identities. It has no need for a second extraction database or a compiler invocation in this inquiry. [CodeQL architecture](https://codeql.github.com/docs/codeql-overview/about-codeql/) |

Exa and OpenAlex identified the dependency and demanded-summary work. Consensus located the original truth-maintenance papers. Context7 returned Salsa's revalidation documentation. Firecrawl and native search cross-checked documentation and implementation repositories. No external framework was added or redistributed.

### Semantic memory categories

| Category | Treatment |
| --- | --- |
| Acquired | Versioned language and library contracts retain their original source and digest. The product summary profile uses no callable contract pack. The acquired `call`, `apply` and `bind` research artifacts stay separate. |
| Derived | `intel_behavior_summaries` retains bounded behavioral observations and their source evidence. Rows are workspace-scoped and excluded from portable knowledge exports. |
| Conditional | Each path keeps its guard, argument identities, evidence, and outcome. An assignment attempt cannot establish successful mutation. |
| Unresolved | Persist supported observations together with open exits, including unresolved imports. Resource limits and cycle-dependent results remain transient. Removing a justification never establishes its negation. |
| Conceptual | Reusable abstractions are separate candidates for later evaluation. This checkpoint does not persist newly inferred concepts. |
| Approved intent | Existing human approval stays in its own data and workflow. The summary inquiry never writes approvals, proposals, entities or verification. |

### Dependency checks and publication

The logical lookup key is workspace, repository-relative path and procedure. Its content ID hashes the profile and serialized payload. The profile includes format, TypeScript and analyzer versions, adapter, rules, assumptions and contract-pack identity. The payload carries exact blob references, ordered call evidence, conditions and exits. The vector includes transitive files and missing named-import paths. A new indexed path invalidates an old negative dependency even if no previous blob existed. Catalog timestamps do not participate in validity. A persisted record can stay valid after a newer revision if the profile and every dependency agree.

On a cache hit, a read transaction checks the current intelligence publication and validates the vector against both the source index and published intelligence files. On a miss, the same snapshot supplies source for analysis. A short write transaction checks that the publication is still current and rechecks every dependency before inserting the whole artifact. Superseded computations return an incomplete response. A rolled-back insertion leaves no row. Concurrent identical writes converge on the same row and content ID. SQLite contention can yield an incomplete response. An old row may remain physically stored until it is replaced or evicted and is ineligible to be returned while its dependencies disagree.

The table keeps at most 128 artifacts per workspace and caps each payload at 64 KiB. It holds one version per procedure. There is no dependency on native compilation and Hermes remains research-only. The API stays read-only with respect to repository knowledge. Backing it with a derived cache adds internal SQLite writes; an inquiry never executes the repository's code. Workspace deletion cascades to the cache.

| Invalidation strategy | Consequence |
| --- | --- |
| Full recomputation | Checkpoint 6 re-analyzed the root's reachable bodies on every request. This is the cold comparison. |
| File-level invalidation with revision-wide eviction | Easy to reason about. It loses reusable results after unrelated edits if the whole revision is used as a key. |
| Transitive blob checks, on demand | Chosen here. Unrelated files survive, prior absence is reconsidered, and invalid summaries recompute only on request. An edit in the same contributing file still invalidates the artifact. |
| Entity-level and semantic dependency checks | Could avoid that extra work, but require sound scope and resolver fingerprints and source evidence relocation. Text or line-level equality would omit changing alias or import resolution. |

The probe suite keeps the fixed-point obligation for recursion open. Imported higher-order handoff, `apply`/`bind`, general loop invariants and exceptional heap effects remain research gaps. A future summary contract should model retained callbacks and matched completion before caching conclusions that rely on their execution. This checkpoint adds no analysis of runtime scheduling or callback retention.

## Checkpoint 8 research plan

1. Freeze a separately selected corpus of equivalent mechanisms and adversarial differences, with blind human-reviewed labels. Include callback retention, conditional writes under alias changes and unwinding. Keep these persistence diagnostics out of transfer scores.
2. Materialize only source-grounded path relations. Normalize names and argument positions while preserving equality, alias, order, the guard, exception boundaries and provenance. Keep unresolved slots distinct from absent effects.
3. Compare closed attribute sets from formal concept analysis with least-general generalization of typed relational terms. Use graph motifs and structural analogy to nominate candidates, then require an executable rule and an evidence check. Candidate rule synthesis and inductive logic programming should be constrained by positive and opposing examples. [Formal concept analysis](https://doi.org/10.1007/978-3-642-59830-2) · [Anti-unification survey](https://www.ijcai.org/proceedings/2023/736)
4. Use equality saturation only for vetted, semantics-preserving rewrites. Keep proposed invariants separate from supported ones. Score witness retention, false generalizations, abstentions, transfers across repositories and behavior after invalidation. Preserve a frozen baseline using existing manually specified concepts. [egg](https://egraphs-good.github.io/) · [Daikon invariant detector](https://plse.cs.washington.edu/daikon/)

## Reproduce

```powershell
node eval/cognition-summary-persistence.ts
node --test tests/behavior-summary-persistence.test.ts
```

The [frozen protocol](../eval/research/checkpoint-7/protocol.md) is an engineering regression suite over authored source. It makes no independent behavioral transfer claim. The [Checkpoint 6 blind packet](../eval/research/checkpoint-6/review-packet.md) is available for external review. The verification covers safe cache reuse and unchanged evidence, with no external expert review claimed.

### Checkpoint 6 fixture lint review

All 67 warnings were `@typescript-eslint/no-unused-vars` under evaluation, test fixture or compiler-output directories. Sixty-three report functions selected by the harness or retained as compiler input. Four report deliberately unread assignments. `c16-reset-last` writes `depth` around a callback, `c17-transient-write` resets `phase` before the callback, and the two copies of `d10-overwritten-status` model a `status` write that is overwritten before observation. Those are the tested behaviors. No warning identified production dead code. Broad ESLint inclusion is a tooling noise issue. The fixture bytes, expected labels and lint rule configuration were preserved.
