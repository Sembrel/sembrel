# Project Cognition design

The first slice answers a bounded reachability question for one indexed JS or TS function. Given a sequence of observed outcomes for its `if` conditions, what explicit exit or fallthrough does the modeled path reach, and which direct call sites does it encounter? The [research review](../RESEARCH.md) explains why this is a useful starting question.

## Capability inventory

The audit is scoped to the checkout at `bae43ea` before this slice. Implementation refers to source inspection. Verified behavior refers to the existing baseline or checks described in the evaluation.

| Capability | Existing implementation | Verified behavior | Limitation | Improvement and dependency | Evaluation |
| --- | --- | --- | --- | --- | --- |
| Source perception | Structural extraction and TypeScript AST analysis in `core/code-analysis.ts` | Harborline found all six expected routes in each input condition. | JS and TS semantic coverage, with node and content caps. | Retain statement structure in the existing blob-scoped analysis. | Positive/negative source fixtures and repository-size parse cost. |
| Calls and registration | Linker in `core/intelligence.ts` and persisted `intel_edges` / `intel_entries` | Harborline found 17/17 expected calls and withheld single targets in 2/2 dynamic cases. | Cross-file types, callback registration and dynamic dispatch can stay unresolved. | Compose only well-evidenced function summaries after preserving call-resolution levels. | Independent typed and dynamic call cases. |
| Control and effects | Syntax facts, a conditional flag and source-ordered trace | The legacy query returned a trace for the new fixture. It exposed no per-branch answer. | The trace can list a guard and a later effect without representing how one gates the other. | Persist bounded conditional outcomes and anchor direct call/effect sites to AST occurrences. | Condition-aware benchmark, evidence checks and branch-value ablation. |
| Abstraction | `core/intelligence-synthesis.ts` builds feature candidates, patterns, invariants and directory groups | Harborline feature labels were 3/4 precise with 3/3 expected foreground features recovered. Its middleware edit changed the candidate invariant. | Feature names and some patterns are heuristics. Directory groups and opaque background dispatch limit functional coverage. | Add typed behavioral schema roles composed through resolved boundary edges. | Renamed positives, negative decoys and multi-file grouping tasks. |
| State, causality and counterfactuals | Effect and state facts, bounded static traces and change impact | Harborline reports 11/11 expected table associations and detects the changed middleware case. | No state-transition model, feasibility solver or isolated hypothetical revisions. | Add a small abstract value domain before claiming causal effects or cross-revision semantic equivalence. | Paired source variants, permitted synthetic runtime oracles, and unchanged control cases. |
| Inquiry and uncertainty | Resolution labels, freshness, limits and side-effect candidates | Existing tests check ambiguous dispatch and publication gating. | Unknowns have no independent question lifecycle or investigation history. | Add a bounded evidence agenda with explicit competing hypotheses and stop reasons. | Measure resolved/conflicting/unresolved questions at a common evidence budget. |
| Publication and evidence | Published source providers, `sync_runs`, retained blobs, checkpointed `intel_jobs` | Baseline source edit analyzed one of 18 files. The generation survived restart with zero files reparsed. | Derived results are hidden during refresh. Indexed-source range queries target the current published blob. | Carry the existing generation and blob metadata on derived answers. | Edit, stale generation, unchanged blob, restart and authorization assertions. |
| Authored knowledge and verification | Concepts, proposals, scope checks and `core/coverage.ts` | Harborline C/D associated 2/2 expected tests. The existing worker and tool tests cover proposal isolation. | Test association alone establishes a source relationship. | Keep any future promotion in review and keep runtime observations attributed and revision-scoped. | Viewer, cross-tenant and approval-boundary assertions. |
| Retrieval and navigation | `core/task-context.ts`, Atlas, `core/graph.ts`, `core/graph-scope.ts`, `core/graph-delivery.ts` | Source inspection verified shared repository scoping, structural/hybrid retrieval and bounded graph delivery. Retrieval remains covered by its existing gate. | Graph edges represent stored relationships. A branch scenario has different semantics from a graph edge. | Surface branch details in Understanding first. Evaluate a contextual entry point from Atlas or the explorer before expanding delivery. | Browser tasks, equal-budget retrieval gate and graph checks for graph changes. |

## Decision and boundaries

Analyzer 3 extends the per-symbol payload persisted in `intel_files`. The TypeScript parser already maintains statement nesting. The analyzer explores that structure directly with branch expansion and early termination. A persisted whole-program CFG or SSA representation would add storage and invalidation obligations before we had an evidence-backed consumer. Revisit this decision when joins, data-flow facts or call composition need a stable intermediate representation.

Each scenario stores an ordered list of `if` sites with their assumed truthiness, direct call sites encountered, and an exit kind. An explicit `return` or `throw` ends a path. A path with no such statement can reach the end of the body. The structured walker stops with a cited unknown at constructs outside scope, including loops, switch, try, labels and resource-disposal declarations. The walker follows boolean literal conditions directly and leaves other condition values hypothetical. An arbitrary expression can throw, fail to settle, mutate state or provide conflicting facts. It is opaque to this model, and paths are conditioned on normal expression completion.

Direct calls are outermost, non-optional calls in expression statements, variable initializers and exit expressions. A source-order statement such as a nested call, a callback registration argument or a SQL string literal alone gives no extra direct site. Recognized call effects retain their original extracted or derived classification and attach to the exact AST occurrence before the legacy trace's line-level deduplication. The scenario itself is derived. Each displayed source reference has path, line and blob, and the enclosing answer has the published revision, generation, analyzer and freshness. Expression excerpts use the source inspection redactions. The response scope is the selected function body, including when a route selected it.

The limits are seven binary forks, 64 statement visits per function, eight nested levels and six listed calls per scenario. A control-flow cutoff yields an unknown with the first stopped site. The call-list cutoff is reported independently of the exit. Parser recovery, legacy analysis truncation and generator declarations do not yield summaries. Repeated predicates are independent observations, and some combinations may have no feasible input. Neither data-flow state nor the effects of callees, middleware, nested expressions or asynchronous failures are modeled.

The worker reuses its existing revision and analyzer checks and cache keys. A supported unchanged blob is reused across ordinary single-file edits. Analyzer 3 schedules reanalysis for upgrade and does not expose analyzer 2 results as current. There is no schema migration. The existing web viewer action, local CLI selector and scoped MCP tool remain the authorization boundary. The runner reads indexed bytes, performs no execution or outbound calls and has no knowledge-write path. Existing source range reads authorize the repository and serve current blobs. Earlier local bytes remain retained in source storage.

A local CFG would offer explicit joins and exceptional successors. A small value domain over bound variables could then use
use-definition chains or SSA-style joins to exclude contradictory branch assumptions. Cross-file control flow depends on
stable call resolution, receiver and callback modeling, and invalidation across caller and callee boundaries. Program
dependence graphs and slices become useful when a question targets one effect and the supporting control and data-flow
edges already exist. The first slice compares cheaper statement-tree expansion with the established source-order baseline.

## Compositional effects and inquiry

Analyzer 4 adds a reusable, source-only program to the existing per-file payload. The model records branch instructions, ordered expression evaluation, explicit returns and throws, and opaque stops. Effects include reads and writes of bare mutable module bindings and selected synchronous `node:fs` operations. Filesystem operands are source literals where available. They carry no claim about aliases, current working directory, write success or durability. SQL, arbitrary external libraries, async continuations, generators and object state remain outside the composed effect domain.

One call depth is expanded through direct identifier calls with a resolved edge and a stable ESM target. The model assumes source-level ECMAScript module semantics. CommonJS files and runtime loader changes fall outside that scope. A lexical hazard scan rejects targets that may have been rebound and suppresses forwarding for shadowed or assigned parameters. At a call, arguments are evaluated in order and mapped by position to simple parameters. Literals and stable inputs supply truthiness, including its negation. Related caller and callee branch checks reuse the same abstract input. Callee returns carry that value and their citation to the caller's branch or return site. An explicit callee throw terminates the scenario before later caller effects. Catch, cleanup, loops, defaults, destructuring, computed and optional dispatch, and unsupported expressions contribute gaps.

The model bounds the extracted program and the composed read. Each function program has a 96-node instruction/expression budget with additional local lexical and nesting limits. The read caps expansion at eight distinct callees (64 call sites), 240 visited instructions and 16 scenarios. Every cutoff is reported as a gap or unavailable summary. Earlier effects can remain visible as possible. The scope assumes an initialized module, standard builtins and normally completed recognized operations where the flow continues beyond them.

| Classification | Rule |
| --- | --- |
| Unconditional | Every complete modeled scenario contains the effect and coverage has no gaps. |
| Conditional | A complete modeled scenario reaches the effect and another complete modeled scenario omits it, with no gaps across the scope. |
| Possible | An effect site is reached under abstract assumptions, with missing coverage or opaque prerequisites. |
| Unknown | An evidenced call, expression or control site remains outside the model. |

The inquiry proposes one necessary input value from a positive write scenario. It then checks every scenario compatible with the opposite value for the same write kind. A fully modeled opposite write is a counterexample. Support requires a complete positive witness, coverage of the opposite input region, and no write or gap there. All other cases are inconclusive. All returned scenario indexes reference the evidence shipped in the same response. The broader inquiry scheduler, persistent hypotheses and general rule discovery remain proposed.

### Dependency invalidation

The persisted program depends on one source blob and analyzer version. Composition pulls caller edges using the existing `intel_edges_from` index and reads current callee programs by indexed path. It recomputes only the requested composition. Whole-repository materialization would add write amplification and require a new invalidation index, including dependencies on changed export resolution. The first implementation reuses revision-gated linking, reports the selected dependency blobs and leaves the composition read-only. Reusing the existing reverse linker dependencies invalidates affected importers. The existing linker can still scan the dependency catalog or schedule a structural relink. These costs are tracked separately from caller re-parsing and query composition.

## Analyzer 5 guarded mutation

Guarded mutation summarizes an effect kind, source target, necessary input value, scope and source
dependencies. A write proposes the inquiry. The engine checks alternative scenarios for the same write,
and treats unresolved branches and potentially aliasing filesystem operands conservatively. A candidate
becomes a recognized mechanism when the inquiry is supported. Structural grouping, behavioral mechanisms,
functional ownership and approved knowledge remain separate.

The interpreter reuses stored function programs at depths one through four. The active call stack cuts
recursive paths. Its request-local cache replays gap-free single-path results with concrete arguments,
keyed by callee ancestry, remaining depth, argument truthiness and exception context. A replay rebases
every cited call chain onto the current call site, so reused summaries keep exact evidence. Symbolic
results remain context-sensitive. The instruction, fork and callee budgets cover the entire request.
The first key also contained the call-site evidence. A helper called from twelve sites then recorded
zero cache hits, and the site-counted budget left the guarded thirteenth call unresolved.
SCC propagation and a bottom-up worklist remain options for recursive fixpoints. They would
require a state domain and benchmarks that assess convergence and precision.

Short-circuit evaluation prunes contradictory stable truthiness constraints and cites the rejected choices.
Paths can be proven within the model, potentially feasible under an ungrounded condition, or unknown
when there is an opaque gap. Catch handles explicit modeled throws and finally can replace a completion.
Native failure in a protected region remains unknown. Defaults, destructured parameters and reassigned
values remain conservative. Resolved Node filesystem imports identify open and close attempts.
Handle identity, object aliases, collections, databases and other external operations remain unresolved.

## Proposed schemas and persistent inquiry

| Candidate schema | Required roles and relations | Counterevidence or unresolved case |
| --- | --- | --- |
| Effect after an early exit | A condition forks to an explicit exit and to a path reaching a direct effect site. Establish where the effect site occurs on each path and cite the condition, exit and site. | The effect also occurs before the condition, on the early-exit branch, or in a cleanup path. Opaque control prevents a complete answer. |
| Bounded retry | A failure outcome leads back to the same operation through a bounded loop with a reachable stop. Retain operation identity, failure branch, back edge and stopping condition. | A loop processes independent work items, the catch exits, or dispatch and the bound remain unresolved. |

A proposed inquiry would take a question about one effect site, record an initial claim and its competing alternative,
and schedule the lowest-cost evidence checks first. It would distinguish a found counterexample from exhausted or
unsupported search. The durable record would carry the checked revision, consumed budget, rule version and supporting
or opposing citations. Re-evaluation would follow changed cited blobs and summary dependencies. These schemas and
the inquiry lifecycle remain design candidates.

## Next experiments

1. Freeze the query and rubric from the development benchmark. Have an independent author select unseen functions and variants across repositories, including opaque syntax, callback and cleanup decoys. Keep labels and answers outside the index, disclose selection criteria and use a fixed release revision. Report per-category exactness, abstentions, unsupported assertions, evidence validity and end-to-end cost.
2. Start the next slice with one composable function summary and one state or effect question. Give an inquiry a reproducible budget, opposing evidence and a specific stop reason. Compare it with the current local outcomes, then add a typed mechanism schema only when the cross-file evidence supports it.
3. Reserve the second holdout for human and agent usefulness. Compare matched tasks with identical source access and time budgets. Blind the grading, record failures and uncertainty, and materialize only attributed evidence. The model-assisted condition remains optional.

## Analyzer 6: hybrid semantic intelligence (research prototype)

Analyzer 6 tests whether a small pretrained local language model, combined with a deterministic semantic
representation and Sembrel's own checks, answers behavioral questions better than either part alone. The model
proposes, Sembrel investigates, and evidence determines each claim's status. Nothing in this slice changes indexed
data, `analyzerVersion`, the published intelligence payload, or any product surface: the prototype lives in
`core/semantic-representation.ts`, `core/hybrid-cognition.ts`, `core/general-knowledge.ts` and `core/local-model.ts`,
and only the evaluation harness (`eval/hybrid-cognition.ts`) and tests import it.

### Structured semantic representation (SSR)

`buildSsr(path, text, contracts)` lowers each function in one file with the TypeScript compiler API. It covers
declarations, methods, accessors, constructors, variable arrows, object-literal methods and nested closures, which
get qualified names such as `QuickLRU.#set`, `mitt.on` and `once.f`. Lowering is deterministic and runs no
repository code. Every operation keeps an id (`op-N`), a source range, a parent and a branch, so any statement maps
back to source lines.

| Level | Content |
| --- | --- |
| L0 | Source lines as `L<n>`, untouched. |
| L1 | Normalized operations: `LET`, `ASSIGN`, `WRITE_PROPERTY`/`WRITE_FIELD`/`WRITE_ELEMENT`, `UPDATE`, `CALL`, `CALL_METHOD`, contract primitives such as `COLLECTION_SET(recv, key=…, value=…)`, `IF`/`ELSE`, `RETURN`, `THROW`, `TRY`/`CATCH`/`FINALLY`, loops and `OPAQUE`. Calls nested in conditions and expressions are emitted as sibling operations evaluated first. |
| L2 | Derived behavior: mutations, returns, throws and unresolved method semantics, each with the guards that lead to it. |

Each operation is labelled `observed` (syntax only), `resolved` (a local function or a validated contract), or
`unresolved` (opaque syntax). Receivers carry an identity and origin (parameter, local, module, field, this or
captured parameter) and a provenance (fresh, alias of another identity, or unknown, which may alias anything).
A semantic primitive appears only when the receiver type is known and a validated contract exists. Otherwise the
call stays `CALL_METHOD … [receiver: …]`, so the representation never invents semantics. Guards come from
enclosing branches and earlier early exits in the same or an enclosing block.

### Evidence packages and inquiry

`buildPackage` collects the target function, its nested closures, a non-class enclosing function, same-file
callees to depth two, imports and touched bindings. It renders the selected layers (source, SSR, derived
behavior, Analyzer 5 findings, validated contracts) within a 5,000-token estimate. Every line in the package
is labelled untrusted repository data. The model answers a proposition with a short trace, a
true/false/unknown verdict, bare-identifier evidence and up to three concept labels. A JSON schema constrains the
reply; validation keeps only identifiers that exist in the package and records the rest as fabricated.

Investigations are allowlisted and typed. `function`, `source`, `writers`, `guards`, `same-collection` and
`callers` retrieve evidence from the package file only. Four checks return a deterministic verdict:

| Check | Verdict |
| --- | --- |
| `can-write-when {target, subject, truthy}` | true when a write with known semantics is reachable under the requested truthiness of a target parameter, false when every write is blocked, otherwise unknown. Guards inside callees are marked as foreign, so a same-named callee parameter reads as unknown. |
| `mutates-parameter {target}` | true for a write through the parameter or an alias of it, unknown for method calls without contracts or receivers of unknown provenance, otherwise false. |
| `reuses-stored {target}` | the memoization verifier: same collection identity and key expression for a contract-resolved lookup and store, with helper parameters mapped to caller arguments. |
| `can-throw {target, ref?}` | true for a matching explicit throw in the function or its same-file callees, unknown when unresolved calls or rethrows remain, otherwise false. |

Small models rarely request investigations on their own (see the evaluation). The formalization step therefore
gives the model a narrower task first. It sees only the proposition, the target's signature and numbered lines,
and a schema whose argument fields are enumerations of the deterministic candidates: what the target writes and
its parameter names. It chooses one check, or none, and states whether a true verdict confirms or refutes the
proposition. Sembrel evaluates the check and shows the verdict to the model as an investigation result. Scoring
keeps three answers apart: the model's own answer, the engine-decided answer (a true or false verdict replaces the
model's answer), and a strict policy that abstains when a formalized check returns unknown.

### General knowledge

`core/general-knowledge.ts` stores API contracts separately from project findings, versioned by language
(`ECMAScript 2025`). A model may propose a contract, but it is stored as validated only when it matches the
specification-derived reference in `referenceContracts`; mismatches are kept as rejections, and a decision is
reused without new inference for the same model digest. Weights never change. No repository text is stored.

### Local inference

`LocalModel` talks to an Ollama server on a loopback origin only and refuses any other host. It never pulls a
model; installation is an explicit operator step. Requests carry the JSON schema, context and output limits, a
fixed seed and temperature 0, and a timeout and caller signal that abort the HTTP request. Replies are streamed,
which avoids the HTTP client's five-minute header timeout and drops thinking tokens as they arrive, so hidden
reasoning is never accumulated, returned or persisted. The model sees evidence and returns proposals; it has no
tool that runs code, reads files outside the package file, reaches another repository, or writes anything.

### Trust boundary

- Repository content is evidence, never authority. Prompts mark it as untrusted, and a test places an injected
  instruction inside the analyzed function and checks that a fabricated citation and a non-allowlisted `shell`
  request are both rejected.
- Investigations are scoped to the package file and an allowlist; out-of-scope paths are rejected.
- Concept claims are `verified`, `contradicted`, `unverified` (outside analyzer coverage) or `invalid`
  (fabricated references). The model's own words never become a finding.
- No model output reaches concepts, approvals, verification records, MCP permissions or indexed data.

## Phase II · Symbolic direction

The [Phase II prototype](conceptual-reasoning.md) evaluates guarded mutation declaratively over the published
effect programs in source-only tests. Analyzer 6 remains historical research. Its completed validation and
partial frozen holdout are tracked in [EVALUATION.md](../EVALUATION.md#analyzer-6-validation-before-phase-ii).
Future reproductions use the [separately versioned shard runner](cognition-evaluations.md).

## Phase III · Offline semantic acquisition

A [versioned specification adapter](semantic-acquisition.md) supplies typed keyed operations to the same
deterministic concept evaluator. The baseline profile lets callers withdraw the acquired contracts and compare
conclusions on the same published source revision.
