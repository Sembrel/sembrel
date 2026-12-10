# Sembrel system audit — December 2026

This is the working record of the system audit. It supersedes optimistic interpretation of earlier symbol-recall demonstrations. An investigation returning expected method names is not evidence that it explains the requested behavior. Measurements below distinguish source selection, connected static relationships, conditions, runtime execution, and usefulness to a developer.

**Follow-up:** the [accuracy improvement report](accuracy-improvement-2026-12.md) records the subsequent architecture-revision-24 implementation, final regression measurements and remaining failures. The revision-20 results below are the audit baseline, not the current candidate.

## Scope and release status

The audit includes source review, isolated database regressions, a frozen 113-case tuning corpus, a separate 25-case holdout, source-backed fixture obligations, representative answer review, and production-browser checks. The final candidate is analyzer 8 with architecture revision 20 on branch `research/cognition-actions`, uncommitted.

Final gates on that tree: `npm test` 203 passed, 0 failed and 1 optional skip; typecheck, lint (0 errors), build, retrieval, cold-start and the offline agent check passed. One earlier full run failed a pre-existing 1 s timing test under load (see findings). A 50-check production-browser run passed. Known correctness defects remain, listed below. No critical correctness or security defect is known; that is a statement about this audit's evidence, not a claim that Sembrel is free of defects.

The corpus contains Fieldnotes, a frozen Sembrel source snapshot, the large neutronide snapshot, authored event/plugin and monorepo/API/CLI fixtures, unsupported-language controls, and pinned upstream library samples. Fixtures and expectations written by an agent are not independent human ground truth. The study does not establish population-level accuracy or coding-agent effectiveness.

## Findings and corrections

| Severity | Finding | Root cause and action |
| --- | --- | --- |
| High | Hidden indexing rows could be exported or read through explicit CLI/MCP selectors | Public readers reused an internal repository accessor. Export selection now requires the selected team and a published repository. MCP checks publication at connection, credential authentication and every invocation. CLI explicit selection rejects staged repositories. See the security report and tenant regressions. |
| High | A previous answer could survive a failed or superseded investigation | UI state lacked complete request ownership and citation identity. Investigation identity now includes exact question, repository, generation and source revision. Latest-request guards, aborts and repository remounting reject late successes and failures. Source excerpt keys include every cited coordinate. |
| High | Ordinary questions could generate an empty SQL expression | Search terms and operation disjunctions were interpolated without a consistent empty-input boundary. Empty lists now stop or use guarded queries with bound values. Punctuation, quotes, missing operations and injection-shaped inputs have regression coverage. |
| High | Cancellation, submission and recovery could select the same lexical neighborhood | Ranking mixed action, subject and contextual words. Goals now separate operation, target and concurrent condition. An operation is required for behavioral reconstruction; it cannot be established by the word `request`. |
| High | A source-connected path was mistaken for an execution trace | Prior array ordering and broad inferred relationships hid branches, callbacks and runtime binding ambiguity. Workflow rows retain explicit parents; siblings never imply transitions. Inferred dispatch remains a candidate. Syntax slices cite lexical guards, catch/loop/switch/short-circuit boundaries and separate nested-callable registration scope from execution scope. |
| High | The evaluator overstated comprehension | Echoed queries and missing-evidence wording could satisfy expected terms; unavailable repositories could disappear; lexical search read different source bytes. The evaluator now scores answer text only, fails skipped selections under `--check`, binds both arms to retained bytes, validates evidence invariants, and reports actual caller obligations separately. |
| Medium | Candidate sampling favored short methods and early paths | SQL limited candidates before functional scoring. Bounded metadata projection now precedes hydration and goal-aware scoring. Public domain operations and a bounded call look-ahead supplement entry discovery. Resource limits still omit relevant alternatives. |
| Medium | Repository names broadened subsystem questions | Any shared repository-name word enabled whole-product scope. Whole-name agreement is now required; a plugin question in an event/plugin project stays scoped. |
| Medium | Untyped local method calls vanished from the index | The extractor counted untyped receiver calls without retaining their sites. Analyzer 8 preserves them as unresolved local calls. The linker refuses to bind a shadowing local to a same-named module symbol. |
| Medium | Recovery handling in ordinary methods/constructors was missed | Selection searched named failure handlers and coarse summaries. Failure investigations also inspect bounded lexical recovery observations, constructors and condition-specific operations. The parser and scoring remain heuristic. |
| Medium | Complex functions lost late evidence | The evidence slice stopped after early returns, concealing later orchestration. It now considers a larger bounded slice and selects relevant effects while disclosing limits. This does not replace a control-flow graph or prove feasible paths. |
| Medium | Configuration inventory filters hid declared servers | Query normalization stemmed grammatical words differently from category filters. Filter handling now accepts the normalized forms; configuration declarations remain separate from observed live servers. |
| Medium | Full large-repository analysis is expensive | A 14,636-file analyzer rebuild took about 32.7 minutes, with substantial database and linking cost. No matched prior-version full rebuild measurement was recovered; a speedup is not claimed. See performance measurements below. |
| Medium | A cached architecture answer could outlive an output change | The answer cache key includes `architectureRevision`, but the revision is bumped by hand. A late change to `architecture-investigation.ts` shipped after revisions had already been stamped 19, so a preview database could serve pre-change answers as current. The revision is now 20. The process risk remains: no test ties output changes to the revision. |
| High (unresolved) | Small function-module libraries abstain on ordinary questions | Found in the holdout (not fixed, to keep it blind). Component discovery is class- and declaration-centric: a repository-wide question about a one-file library such as p-retry or mitt finds no anchor (`stop: no-anchor`). Subject grounding has no derivational morphology, so "memoization" fails to ground on `memoize`. Seven of the ten holdout failures (p-retry, p-memoize, mitt, p-debounce) share this cause. |
| Low (pre-existing) | A transport timing test is load-sensitive | `tests/cognition-shards.test.ts` asserts that an inference connection closes within a 1 s timer. It failed once in a full parallel run and passed 3/3 in isolation. It is untouched by this audit and recorded as flaky, not fixed. |

The ambiguous-dispatch regression discovered during this cycle was fixed before release: zero-effect concrete methods no longer outrank their interface caller solely through component naming. The unchanged regression requires candidate ambiguity to remain visible and forbids choosing either implementation as an established runtime binding.

## Architectural decisions

The implementation uses the existing relational symbol/call index, a typed investigation goal, an evidence-bearing workflow with caller parents, and a bounded syntax slice over published retained bytes. It adds no mandatory model, runtime or service. Architecture cache identity includes the analyzer, investigation revision, source publication and generation. Derived artifacts remain separate from approvals, intent and verification.

Static backward slicing motivates recovery of a caller leading to a selected operation; forward slicing motivates following that operation's dependencies. These are bounded source slices, not a sound program slice over every language construct. Interprocedural summaries and a common effect representation would improve composition, but syntax facts, declared-type candidates and runtime observations cannot be joined as though they had identical certainty. Existing semantic-summary work remains available with its own evidence and profile boundary.

No new general abstract interpreter was claimed. A traversal budget is not a loop invariant; a single implementation in the index is not proof of a dependency-injection binding; callback registration is not callback delivery. Wider ranking cannot repair those semantic gaps. A local model could propose additional inquiries, but mandatory external generation would violate the local-first requirement and would not supply missing evidence.

Supporting analysis references and prior research decisions are in [behavioral summaries](behavioral-summaries.md), [cognition consolidation](cognition-final.md), [persistent semantic intelligence](persistent-semantic-intelligence.md), and [benchmark protocol](investigation-audit-benchmark.md).

## Audit coverage

| Area | Evidence examined | Boundary still open |
| --- | --- | --- |
| Indexing and incremental updates | Staging/publication, retained snapshots, leases, interrupted jobs, targeted/full equivalence regressions | Sustained filesystem-race stress and multi-host deployments |
| Symbols, linking and DI | Analyzer 8 local receivers, declared types, interface candidates, source-linked caller regressions | Flow-sensitive types, generics, reflection, runtime bindings |
| Query/architecture/workflow | 113 diverse tuning questions, operation separation, decoys, structural roots and explicit parent edges | General linguistic comprehension and complete feasible workflows |
| Persistent knowledge/cache | Revision/generation cache guards, summary dependencies, restart and invalidation tests | Fine-grained workflow reuse across unrelated revisions |
| Atlas, Graph, task context, change review and coverage | Shared publication/authentication boundary review; existing integration regressions; browser navigation planned | Human usefulness of every inferred component and every graph scope |
| MCP and agent integration | Read/propose separation, publication and credential revocation regressions; offline agent harness | Real installed-client and matched autonomous coding outcomes |
| SQL and tenancy | Listed query construction sites, empty-input regressions, tenant/publication selectors | Formal proof over all future SQL fragments and database states |
| UI state | Exact identity, supersession, failure clearing, excerpt-key regressions; a 43-check production-browser run (below) | Real-user timing races beyond scripted overlap; screen-reader walkthrough |
| Security/privacy | Local source confinement, immutable Git reads, role checks, staging leaks, data-only corpus handling | Live third-party integrations and arbitrary-secret detection |
| Performance | Real large-repository rebuild, source cache timings and benchmark cost accounting | Broad concurrent-user scalability and controlled prior rebuild comparison |

## Measured checkpoints

The same frozen 113-question corpus with analyzer 8 passed 89 cases at investigation revision 12 and 107 at revision 17. Both runs had zero reported mechanical evidence violations. All eight authored fixture workflow contracts passed in the latter run. Revision 17 timing was taken with competing test/build activity and must not be used as an isolated latency claim.

The final candidate (revision 20) was measured with no competing build or test process, per-case architecture cache cleared:

| Set | Passed | Evidence violations | Repeat changes | p50 first | p95 first | p50 repeat |
| --- | --- | --- | --- | --- | --- | --- |
| Tuning, 113 cases | 106 (93.8%); fixture contracts 8/8 | 0 | 0 | 141.6 ms | 5,185.6 ms | 3.4 ms |
| Holdout, 25 cases | 15 (60%) | 0 | 0 | 20.2 ms | 4,054.6 ms | 2.3 ms |

Tuning by family: architecture 16/16, behavioral workflow 18/18, comparative/impact 12/12, failure/recovery 14/16, lifecycle 11/12, data/state 11/12, inventory 10/12, adversarial 14/15. The seven tuning failures omit expected evidence: intelligence-step failure handling, expired MCP credentials, event-plugins shutdown, handoff restoration, the neutronide MCP server inventory, background operations, and a misspelled plug-in/credential question that abstained.

Holdout by family: lifecycle 3/3, adversarial 3/3, impact 1/1, inventory 1/1, behavioral workflow 3/6, architecture 2/6, failure/recovery 1/3, data/state 1/2. Seven of ten failures are abstentions on single-file function-module libraries (p-retry, p-memoize, mitt, p-debounce). The others are express content negotiation (missed `GET /users`), the neutronide MCP drop-mid-call trace (abstained), and the neutronide chat-restore trace (missed the restore functions). The holdout has now been inspected and must be replaced before the next generalization claim.

The tuning result is the same 106/113 as the pre-revision-20 run, with the same failing cases. That stability is not evidence of generalization; the holdout gap (93.8% against 60%) is the more informative number.

The previous apparent 100/113 result used the weaker evaluator. It cannot be presented as a comparable baseline. A source-search result with matching names is a retrieval measurement; it is not an answer correctness score. The archived investigation module can be compared against the same published bytes, but it uses current lower-level indexing and is not a reproduction of the complete old stack.

## Performance record

On the disposable neutronide database, analyzer 8 processed 14,636 files. Parsing/analysis took 744,885 ms, linking 1,095,717 ms and synthesis 120,199 ms. Peak RSS was about 633 MiB. The main database grew from 1,596,174,336 to 1,768,542,208 bytes, with a further approximately 11 MB WAL. These are observed costs, not a controlled speed comparison. A cancellation inquiry measured 5,629.6 ms initially and 252.4/267.5 ms on repeated requests at that checkpoint.

## Production-browser verification

A scripted Chromium session drove `next start` against a disposable copy of the preview database (six published repositories, including the 14,636-file neutronide snapshot) through the real sign-in. All 50 checks passed with zero page exceptions and zero failed network requests:

- Fieldnotes and Sembrel at 1440×900, 1920×1080, 1280×800 and 390×844 in both themes: no horizontal overflow; minimum contrast 7.12:1 for `--muted` and 4.64:1 for `--faint` on page, panel and hover surfaces.
- Exact query identity and retained source excerpts on both repositories.
- A synthetic network failure shows the failed question inline and no previous answer. A response whose identity names a different question is rejected.
- On neutronide, a cancel question followed by an MCP-disconnect question: the cancel answer names `cancelCurrentRequest`, and the second answer replaces the first with no SQL error. A punctuation-heavy disconnect question also produced no SQL error.
- Switching repository while a neutronide investigation is still running does not show its answer in the new repository.
- Browser back and forward keep the application working. Graph, overview, impact, changes and coverage views render.

Screenshot review found a repeated evidence coordinate (a guard and its return on one line). Excerpts are read by path, line and blob, so evidence lists now show each coordinate once (`distinctSources`, with a regression test). The same review shows a remaining comprehension defect: "How does source indexing work?" on Sembrel explains the behavior-summary source reader, not the indexing pipeline, and its prose quotes raw source text.

Not covered by the script: a screen-reader walkthrough, real-user timing races beyond the scripted overlap, service restarts during a request, and the Atlas and Task context views beyond rendering.

## Remaining research and product limits

1. Ground questions about function-module libraries: treat exported functions and module-level closures as components, and add derivational normalization (memoization/memoize, emitter/emit) to subject grounding. Validate it against a newly authored holdout, because the current one has been inspected.
2. Recover active-operation failure propagation across event and promise ownership, including disconnect during a tool call; stop substituting startup rejection for an established in-flight outcome.
3. Connect request preparation, agent invocation, response progress and completion with call-site conditions and data identity. A correct subset of this path is not completeness.
4. Resolve interface dispatch from binding evidence and recover typed receiver values through locals; preserve ambiguity when multiple implementations remain possible.
5. Replace role-name and lexical scoring with more reusable, verified responsibility and effect summaries where measurements justify the cost.
6. Establish loop/recursion joins, exceptional exits and callback retention semantics before claiming causal or counterfactual reasoning.
7. Obtain independently authored, human-reviewed workflow expectations and run matched coding tasks to measure useful understanding, effort and errors.
8. Reduce rebuild/database cost with measured incremental link and summary reuse. Do not make query caching conceal incorrect invalidation.
9. Summarize behavior in prose instead of quoting raw source lines, and keep topic selection on the asked subsystem (for example the indexing pipeline, not every symbol named for a source).
10. Expand beyond TypeScript/JavaScript and explicitly separate unsupported languages from analysis failures.

Security review detail: [security and data integrity](audit-security-data-integrity.md). Full machine-readable benchmark results and captured private-source answers remain local to the disposable audit directory; publication must not leak their source contents.
