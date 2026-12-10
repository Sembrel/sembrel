# Investigation accuracy improvement — December 2026

This follow-up to the [system audit](system-audit-2026-12.md) addresses the class-centric discovery and isolated-fact explanations exposed by that audit. It implements source-level behavioral contracts for function modules and returned APIs, with source citations and explicit execution boundaries. Analyzer 8 remains unchanged; architecture revision 24 invalidates earlier investigation answers.

This is a measured improvement checkpoint, not a claim that the comprehensive audit's comprehension gates are all satisfied. Large-repository topic selection, in-flight failure propagation, explanation length and complete lifecycle recovery remain open. No external model was used and no indexed repository code was executed.

## Implementation and architectural choices

- `investigation-evidence.ts` reads retained published bytes and identifies the callable that owns each observation. It records inputs, returned functions and object methods, captured declarations, direct call arguments, assignments, lexical guards and callback boundaries. The opposite branch of an early return/throw is retained for later observations.
- `investigation-behavior.ts` composes these observations into cited contracts. A factory returning methods does not execute those methods. The contracts distinguish cache-hit returns from cache-miss input-to-effect bindings, invocation of returned operations, state changes and unresolved callback delivery. Nested observations in the supporting fact sections retain their callable owner too.
- Direct const identifier arguments can be related to their initializer within one callable. Block, catch and loop bindings shadow outer declarations. Mutable locals and captures across callable boundaries do not receive that value-flow claim. This is bounded syntactic composition, not alias analysis or proof that referenced objects remain unchanged.
- Small-repository discovery can ground subjects in identifiers inside exported callable bodies. Comments and string literals cannot establish a topic. Exported const functions and default anonymous functions are included. Conservative derivational forms such as memoization/memoize and emitter/emit are retrieval signals only.
- Candidate inspection and selected-workflow inspection use separate bounded readers. Searching peripheral candidates no longer consumes all evidence capacity before the chosen operation can be described. Comparison questions inspect contracts from both named sides and disclose that behavioral equivalence and runtime selection are unproven.
- The response cache remains revision- and generation-scoped. No database schema change or knowledge approval mutation is introduced. Retained evidence, human-approved intent and runtime verification remain separate.

Each evidence reader is bounded to 48 symbols, 16 files, 2 MB of source, 12,000 syntax nodes per callable slice, 480 observations and 40 nested callables. These are per-reader limits; the investigation has several readers, so they are not a single total request budget. Reaching a limit leaves an explicit gap. The implementation adds no dependency.

## Evaluation protocol

The revision 20 baseline and current engine use the same frozen corpus snapshots and analyzer 8. The 113-question main corpus is an existing development set. The original 25-question holdout was inspected during the audit and is now a regression set; its current score cannot be called unseen generalization.

Ten additional authored cases were frozen before this implementation: five development cases and five separately reported validation cases. Their source includes returned APIs, memoization, publication, cancellation, deferred callbacks and nonexistent encryption. The validation cases share the fixture family and author with development cases. They are useful transfer checks, not independent human evaluation.

The benchmark checks required answer obligations, rejected decoys, abstention, immutable citations, exact response identity and supported caller edges. Eight existing fixture contracts add actual stage/edge requirements. These checks do not establish every prose claim's entailment, question-answer usefulness, whole-path feasibility or completeness. Manual source review below deliberately records failures that pass the mechanical score.

Final results are below and in [the complete case record](accuracy-results-2026-12.json), which includes all 148 cases, failed obligations, source manifests, exploration costs and repeat/cache status. Raw source-bearing captures remain in the local disposable audit directory; they are not copied into repository documentation.

| Set | Revision 20 baseline | Revision 24 | Interpretation |
| --- | --- | --- | --- |
| Frozen callable cases, development | 1/5 | 5/5 | Authored obligations used in development |
| Frozen callable cases, validation | 1/5 | 4/5 | Separate questions, same authored fixture family |
| Existing main corpus | 106/113 (93.8%) | 107/113 (94.7%) | Development/regression score |
| Previously held-out external questions | 15/25 (60%) | 20/25 (80%) | Inspected regression set; no longer blind |
| Existing functional stage/edge contracts | 8/8 | 8/8 | Source-reviewed authored fixtures |

The five external cases that changed from fail to pass are p-retry architecture, p-memoize architecture, cached-result storage, mitt architecture and event emission. No previously passing external case regressed. Both final broad suites report zero mechanical evidence violations and zero unstable repeated answers. That does not prove every inference or establish full question-answer correctness.

Remaining mechanical failures:

- Main: intelligence-analysis failure handling (`fail-11`), application shutdown (`life-02`), persistent handoff restoration (`data-11`), neutronide MCP server inventory (`inv-02`), background operations (`inv-06`), misspelled plug-in/credentials (`adv-13`).
- External regression: retry-delay AbortSignal handling (`hold-03`), calling a debounced function (`hold-09`), Express content negotiation (`hold-12`), MCP drop mid-call (`hold-17`), saved-chat restoration (`hold-19`).
- Callable validation: unsubscribing a parcel listener (`unsubscribe`). The source operation exists but no operation-specific investigation lead is established. The frozen question was not altered to make it pass.

### Performance and cost

Both measurements clear only the architecture cache per question. Published analysis, source and OS caches remain warm. They use the same machine (Intel i5-1335U, 12 logical CPUs, Node 26.13.0) and frozen snapshots, with no competing Sembrel build/test process during timing. One run per version is insufficient to establish statistical latency changes.

| Set | Baseline p50 / p95 first request | Current p50 / p95 first request | Baseline / current p50 repeat |
| --- | --- | --- | --- |
| Main | 141.6 / 5,185.6 ms | 238.0 / 5,123.4 ms | 3.4 / 5.8 ms |
| Inspected external | 20.2 / 4,054.6 ms | 16.7 / 2,765.1 ms | 2.3 / 1.1 ms |

Richer source composition increases cost for some questions; a speedup is not claimed. Of 95 architecture answers in the main run, 64 immediate repeats reused the cache and 31 recomputed because their payload exceeded the existing limit. The largest recorded answer surface was 246,947 characters. Only 99/113 main and 19/25 external cases satisfied the required-term check inside the 7,200-character comparison budget; this is not equivalent to the full-answer pass count.

Main process lifetime peak RSS was 596,432 KiB (about 582 MiB), including corpus preparation and validation; the external run was 273,884 KiB (about 267 MiB). These are not isolated investigation peaks. The corpus database footprint stayed 1,699,639,296 bytes in the recorded before/after measurement. A new full-index rebuild was not required or timed: per-file analyzer output remains version 8.

Ordinary source search matched expected terms on 51/74 available main cases and 18/21 available external cases at the same display budget. That measures lexical retrieval, not comprehension; compute budgets are not equal and these denominators exclude unavailable lexical arms. No token-saving or coding-agent effectiveness result is claimed.

### Verification of the final build

- `npm test`: 210 passed, zero failed, one optional model-dependent skip. Focused investigation regressions: 15/15.
- `npm run typecheck`, `npm run lint`, `npm run build`: passed. Lint has zero errors and 67 existing fixture warnings.
- `npm run eval`: passed with existing retrieval results preserved.
- `npm run eval:cold`: retained 6/6 routes, 17/17 calls and 11/11 tables, plus counterfactual, incremental and restart checks. Local-generative and agent-enriched conditions remain unrun.
- `node eval/agent.ts --check`: seven tasks across five offline conditions; no coding agent or external model contacted.
- Final production Chromium run: 59/59 checks, 16 populated repository/layout/theme combinations, zero page exceptions, zero failed network requests and no horizontal overflow. Screens cover Fieldnotes and frozen Sembrel at 1440×900, 1920×1080, 1280×800 and 390×844 in both themes. Minimum measured token contrast was 7.12:1 for secondary text and 4.64:1 for tertiary text. Representative desktop/mobile screenshots were inspected.
- UI checks include retained source opening, exact query identity, consecutive unrelated questions, repeats, synthetic network failure, deliberately wrong response identity, a repository switch during an active request, browser history and main view navigation. Callable cache/publication/cancellation/nonexistent-feature answers and mitt's returned API were checked through the real UI.

The first browser attempt immediately after restarting the final production process hit a connection-refused startup race. After confirming HTTP readiness, the full unchanged suite passed. This harness startup failure is retained in the work record rather than counted as an investigation crash. No source changes followed the successful final build.

Screen-reader behavior, real touch hardware, service failure during an active request, all possible concurrent user schedules and matched autonomous coding outcomes remain outside this verification. The existing key is preserved, the preview runs on a disposable database, and only the verified obsolete Sembrel production process was stopped. No schema or approved-knowledge mutation was needed for this follow-up.

## Representative answer review

| Investigation | Baseline behavior | Current behavior and source | Assessment |
| --- | --- | --- | --- |
| Parcel memoization | Abstained because memoization did not ground on memoize | Identifies `memoizeParcel`, its returned `lookupParcel` and captured `cache`; the truthy `cache.has(key)` branch returns `cache.get(key)`, while the false branch binds `value = fn(key)` and passes it into `cache.set(key, value)`. Fixture `src/cache.ts:1–8`, content blob `0c89fb5e582b9bdab4862e6efd5f09240a4841e0f74019fcde4d9cd9a0d2a2ea`. | Correct bounded contract. Const binding and call citations are retained. No generic cache semantics or callback completion is asserted. |
| Parcel publication | No connected production workflow | Selects returned `publishParcel`; identifies the closed guard and throw, then the listener loop under the opposite guard. Fixture `src/index.ts:18–20`, blob `9f57d0d3b6e8c07a4e1ef570354d7292bf23ff2081ef9d63afce69fd2bef3570`. | Correct source behavior. Listener identity, delivery and completion remain unresolved. Unrelated subscribe/close operations are excluded from the selected workflow. |
| Parcel cancellation | Found a lead but omitted its effects | Selects `cancelParcel`, reads `pending.get`, and describes `token.abort()` plus `pending.delete` under the token guard. Fixture `src/controller.ts:4`, blob `44b1624ef3437525dcfe8877152bb98c2f9bada0a1baacff533ac20b20cac690`. | Correct and distinct from submission and telemetry. Runtime abort propagation remains unknown. |
| mitt event emitter | No architectural anchor | Recognizes the returned `on`, `off`, `emit` API with conditional collection operations and handler callbacks. Pinned source: `src/index.ts:46`, returned methods at 66, 82 and 103. | More relevant and cited; prose remains dense and implementation-shaped. A complete event-delivery guarantee is not established. |
| neutronide chat cancellation | Earlier manual failure selected message submission | Selects `ChatService.cancelCurrentRequestForSession`, whose body calls `cancelCurrentRequest(sessionResource, source, true)`, and follows the concrete method. Published `chatServiceImpl.ts:2705–2718`, blob `24978334e11ee8adb4e76bb37e99543c06d2defbf71594fb334b435f99dfafa6`. | Correct cancellation lead and static call. Complete cancellation, queue and agent effects are not all established. |
| neutronide chat submission | Telemetry and smoke-test decoys in the original report | Starts at `QuickChat.acceptInput` and its call into `ChatWidget.acceptInput`; further static calls reach request preparation, service dispatch and response progress. Published `chatQuick.ts:391–392`, blob `38828d170dfa83776da78ed89329a746b63cf2af442dbbd5bbacdb8aa596837c`. | Relevant connected subset; long guards obscure the explanation and the complete request/agent/response lifecycle remains open. |
| neutronide MCP disconnect during invocation | SQL failure in the original report | Produces a source-backed partial answer around `McpServer.callOn` and startup, with the in-flight condition explicitly unproven. Published `mcpServer.ts:353–399`, blob `50e8cd826191045e09748ce520a6fc8a87bffa7f3cc517df6d9f0d3abb2f385b`. | Still insufficient for the user's question. Startup failure is not established in-flight disconnect propagation. The shorter drop-mid-call paraphrase abstains. |
| Local versus remote chat sessions | Missing comparison contracts | Cites a local URI helper and a remote agent invocation contract, while disclosing unmatched behavior and runtime selection. | Mechanical pass, qualitative partial/failure: the selected contracts are not comparable session lifecycles. Do not count as complete comprehension. |
| Sembrel source indexing | Wrong source-summary subsystem | Still selects the behavior-summary source reader for the indexing question. | Wrong subsystem despite valid citations. An unresolved functional relevance defect. |

Source ranges above are review context, not a replacement for per-claim citations in the product. The frozen Sembrel snapshot intentionally predates this implementation; benchmark source is not silently refreshed to the current working tree.

## Remaining limitations and priorities

1. Recover event/promise ownership and exceptional propagation for active-operation failures. A startup error or cancellation token alone does not answer a mid-call disconnect question.
2. Ground operation paraphrases and choose comparable contracts using responsibility and data identity. The frozen unsubscribe case, debounced-call case, retry-delay abortion and misspellings remain examples of failed selection.
3. Improve large-repository subject precision. Sembrel indexing, background work, handoff restoration and neutronide server inventory remain failed or incomplete investigations.
4. Replace long source-shaped clauses with concise, source-entailing effect summaries. The current summary layer still emits method inventories in some architecture answers and very long guard chains in large methods.
5. Bound the total explanation payload and preserve cache effectiveness. Rich evidence increases answer size; the existing 96 KB architecture cache threshold intentionally bypasses oversized answers, causing expensive repeat computation. Raising that limit alone is not a sufficient design fix.
6. Establish runtime DI bindings, feasible control-flow paths, alias/mutation handling and callback completion before making causal or ordering claims.
7. Obtain independently authored, human-reviewed questions and matched coding-agent tasks. No human accuracy percentage, token-efficiency gain or coding-task effectiveness claim is established by these measurements.

## Acceptance questions

Use the existing playground key and the single production preview on port 4328. The preview uses a disposable database with detached source snapshots; testing it does not refresh the original repositories. `Callable behavior fixture` is explicitly synthetic.

| Repository | Question | What to check |
| --- | --- | --- |
| Callable behavior fixture | How does parcel memoization work? | Cache-hit/miss conditions, `fn(key)` to `cache.set`, retained source |
| Callable behavior fixture | What happens when a parcel is published? | Returned operation, closed guard, listener call, unresolved delivery |
| Callable behavior fixture | What happens when a user cancels a parcel request? | Cancel/abort/delete; no submit or telemetry substitution |
| Callable behavior fixture | How does parcel encryption work? | Insufficient evidence; no invented functionality |
| Callable behavior fixture | What happens when a parcel listener is unsubscribed? | Known frozen validation failure; inspect the missing operation lead |
| mitt | How does the event emitter work? | Returned API and ownership; distinguish useful behavior from verbosity |
| p-memoize | What determines whether a memoized value can be reused? | Additional acceptance paraphrase; not used in implementation scoring |
| p-retry | What happens if an AbortSignal aborts during a retry delay? | Known regression failure; no invented cancellation propagation |
| neutronide | What happens when a user cancels a chat request? | Cancellation path differs from send |
| neutronide | What happens when a user sends a chat message? | Concrete caller links; branches and incomplete downstream lifecycle |
| neutronide | What happens if an MCP server disconnects during a tool invocation? | Exact query identity, no SQL error, explicit missing in-flight transition |
| neutronide | Which state changes when a queued chat request is stopped? | Additional acceptance paraphrase; no assumed equivalence to ordinary cancellation |
| Sembrel | How does source indexing work? | Known wrong-subsystem result; do not treat citations alone as a pass |
| Fieldnotes | Which values are written when an unpublished note is created? | Additional acceptance paraphrase; compare against retained source |

The new acceptance paraphrases were not run to tune this implementation. They have no independent source-reviewed expectation yet and are not a fresh accuracy benchmark.
