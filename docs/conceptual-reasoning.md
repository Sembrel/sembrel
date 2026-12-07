# Project Cognition Phase II · Conceptual reasoning

This design describes the Sembrel Conceptual Reasoning Engine (SCRE) and its first source-only prototype. The current product behavior is documented in [Project Cognition](project-cognition.md). The [validation record](../EVALUATION.md#analyzer-6-validation-before-phase-ii) describes the completed Analyzer 6 development evidence.

## What we can test

Understanding means answering a scoped question about a source revision, giving evidence for the answer, and identifying what could change it. Different questions require different evidence.

| Dimension | Observable task |
| --- | --- |
| Structural | Resolve a caller, a callee, or a data dependency. |
| Procedural | Trace which steps can execute and how the function completes under a given input condition. |
| State | Determine which resource can change and show how a value or alias reaches it. |
| Conceptual | Recognize one mechanism in independent implementations with different names and layouts. |
| Functional | Explain the behavior a mechanism delivers and distinguish it from asserted product intent. |
| Causal | Identify what condition enables or prevents an observed effect and cite the opposing trace. |
| Predictive | Predict how an explicit change to a callee affects a caller's finding, then check the next published revision. |
| Epistemic | Identify the missing fact or unsupported path that prevents a conclusion and give a specific stop reason. |

### Research that informs the design

Each proposed experiment tests a computational hypothesis. The cognitive studies concern people and their experimental tasks.

| Source | Claim, evidence, and limits | Sembrel analogue and falsification test |
| --- | --- | --- |
| Soloway and Ehrlich | Gap filling and recall support reusable plans and discourse conventions in the studied Pascal tasks. Language and task constrain transfer. [Paper](https://doi.org/10.1109/TSE.1984.5010283) | Bind a plan's roles from effects and branches. Compare with keyword and AST baselines on renaming, helper extraction, and plausible naming decoys. A declarative rule that loses its advantage on unseen implementations gives no support for transfer. |
| Pennington | Recognition and modification experiments support the importance of procedural relations early in comprehension. Later representations are task sensitive. [Paper](https://doi.org/10.1016/0010-0285(87)90007-7) | Keep an evidence-bearing trace and a mechanism view. At equal evidence budgets, test next-step questions and functional questions separately. A mechanism view that fails to improve functional answers does not justify its added representation for this task. |
| Biggerstaff, Mitbander and Webster | DESIRE cases motivate linking implementation structures to human-oriented concepts through plausible reasoning. Design recovery examples do not establish that the links are generally correct. [Technical report](https://www.microsoft.com/en-us/research/publication/the-concept-assignment-problem-in-program-understanding/) | Preserve a candidate with evidence and open obligations. Compare independently graded role assignments before and after verification. A high rate of plausible but incorrect assignments defeats the design. |
| Gentner | Structure-mapping explains analogies through relational structure and illustrates the theory with worked examples. It does not supply a ready-made algorithm or validation for software. [Paper](https://doi.org/10.1207/s15516709cog0702_3) | Match relations among reads, writes, keys and returns. Pair an unfamiliar implementation with a near-match that changes only a decisive relation. The rule must transfer to the first and withhold support on the second. |
| Letovsky, Koenemann and Robertson, and LaToza et al. | Protocols and observed maintenance tasks motivate selective investigation and causal questions. The samples and tasks constrain transfer. The [existing review](../RESEARCH.md#from-studies-to-implementation) records methods and sources. | Order an agenda by the proof obligation it can discharge. Compare answer quality and evidence read with a breadth-first expansion at the same budget. More inspected code for the same answered questions is evidence against the agenda policy. |
| Cousot and Cousot | Abstract interpretation gives conditions under which an approximation preserves properties of concrete behavior. Precision depends on the abstract domain and transfer functions. [Paper](https://doi.org/10.1145/512950.512973) | Preserve finite truthiness, identity and origin domains with explicit gaps. Use hand-checked small traces to test each transfer. A feasible counterexample to a supported universal invalidates its coverage argument. |
| Soufflé | Typed relations, recursive queries, and queryable provenance are practical in Datalog systems. Tuple entailment alone does not establish program-path coverage or feasible witnesses. [Language reference](https://souffle-lang.org/datalog-language), [provenance](https://www.souffle-lang.com/provenance) | Bind a candidate via typed joins and retain premises. Compare against hard-coded recognizers and measure authoring changes and tuple growth. If each new mechanism requires engine code or grows past the bounded query budget, the proposed language has failed its primary test. |
| CodeQL JavaScript library models | Explicit access paths and extensible predicates let analysis cover library interfaces. The published JavaScript extension examples concern data flow and the interface is marked beta. [Library-model guide](https://codeql.github.com/docs/codeql-language-guides/customizing-library-models-for-javascript/) | Model a narrowly resolved collection operation using a reviewed contract. Test real built-ins against a shadowed constructor, overridden method, and an unresolved receiver. Accepting one of those decoys on its spelling fails the resolution test. |
| Cropper et al. and Cropper and Morel | ILP learns relations from examples and background knowledge. Popper prunes candidate programs using failed hypotheses and was evaluated on games, robot strategies, and list transformations. Those results do not establish transfer to software semantics. [Review](https://doi.org/10.1007/s10994-021-06089-1), [Popper paper](https://doi.org/10.1007/s10994-020-05934-z) | After hand-authored rules are evaluated, learn candidate rules in a restricted vocabulary. Compare with hand-authored rules under a held-out implementation-family split. Reject induction if it fails to outperform the simpler baseline or learns lexical shortcuts. Keep proposals attributable and reviewable. |

## Existing implementation

- Analyzer 5 persists `EffectProgram` in per-file payloads. Its bounded composer resolves stable call targets through indexed edges, transfers positional truthiness, records callee dependencies, and keeps explicit stops for recursion, opaque operations and budgets. Its guarded-mutation recognizer selects the first named write candidate, then checks possible conditions for that candidate. This supplies a baseline and existing evidence-bearing traces. [Effect extraction](../core/effect-program.ts), [composition](../core/effect-composition.ts)
- Analyzer 6 builds a per-file structured semantic representation (SSR) with source ranges, structured branch links and some receiver metadata. Its operation kinds and call/key logic still depend in part on rendered text, nearby same-file names and a small contract vocabulary. Its stored-reuse check can label an equal receiver/key pair verified before establishing return, branch and value-flow obligations. Its conditional-write verdict considers matching operations and can return false when every modeled match is blocked even though an opaque call may also write. These are source-inspection findings to test with counterexamples. [SSR](../core/semantic-representation.ts), [deterministic checks](../core/hybrid-cognition.ts)
- Phase II can reuse the observation and evidence boundary, the published call graph and the path evaluator. Add typed operands where the existing extractor has the AST and let the existing renderers project the result. Use the historical deterministic checks as comparison baselines. Assertions derived from text matching alone cannot serve as coverage certificates.

## First experiment

Replace the specialized guarded-mutation candidate selection in a comparison path with a validated, data-only rule over Analyzer 5 scenarios. Compare both implementations on the same effect programs before extending the domain for aliases and stored-value reuse.

| Design | Fit for the first experiment |
| --- | --- |
| Typed bounded expression trees in TypeScript | Evaluate finite joins and named proof obligations over the existing in-process data. Support deterministic cancellation and counters with bounded tables. Rule validation, derivation links and unknowns require explicit implementation. |
| SQLite with recursive CTEs | Reuses the persistence runtime and may pay off for large relation sets. The initial scoped request has few path facts, and SQL representation of certificates, proof paths and cancellation adds complexity. Reassess with measured tuple growth. |
| Soufflé | Offers mature recursion, indexes and provenance. An external executable and relation exchange add packaging and deployment work on Windows and Linux. Open-world coverage still belongs to the semantic layer. Compare offline if large recursive work dominates. |
| General Prolog or unrestricted callbacks | Expressive and fast to prototype. Termination controls, evidence tracking and trust boundaries are harder to audit. The first concepts need finite joins and bounded traversal. |

Start with typed conjunctions and bounded alternatives evaluated over a single published function scope. Rule definitions have an ID and version, typed output roles, positive matching clauses, proof obligations, and optional diagnostic labels. Validate relation arity, sorts, bound output variables, referenced checks, and acyclic concept dependencies before evaluation. Use a common evaluator for matching and composition. Keep path exploration in the behavioral layer. Permit comparison of identity, key and value only with positive evidence for equality or inequality. Record discarded candidates, unresolved obligations and budget stops. Reassess a fixed-point engine if acyclic concepts and the existing matched-call expansion prove insufficient.

### Facts and judgments

| Fact | Interpretation and minimum evidence |
| --- | --- |
| `write(path, occurrence, resource)` | A write attempt at an operation reached on the modeled path. Cite the operation and matched call sites. Distinguish attempts from commits and completion. |
| `assumes(path, input, polarity)` | An entry-path condition inferred by the abstract evaluator. Cite the predicate or predecessor and any argument substitutions. |
| `completion(path, kind)` and `gap(path, kind)` | Bounded path outcome and any relevant loss of coverage. Cite the exit, opaque operation or exhausted expansion site. |
| `sameResource(left, right)` | A must-alias relation supported by an identical stable binding or a tracked copy of a reference. A fresh allocation, rebind, arbitrary call, indexing expression, or unknown field read needs separate analysis. |
| `sameKey(left, right)` | Key equivalence under the resolved operation's semantics. Start with equal typed constants or the same value identity at both sites. Ordinary lexical inequality establishes no contradiction. |
| `read(path, occurrence, resource, key, value)` and `returns(path, value)` | A supported read produces a value identity, which a tracked def-use chain can connect to a return. A presence check has its own Boolean result. |
| `precedes(path, first, second)` | First comes before second in the same ordered trace. Source line order across branches or callees does not establish this relation. |

Facts carry an inference label, an operation identity and immutable source evidence. A source reference needs repository and revision scope, path, blob, line range and, when available, an operation offset that distinguishes two operations on one line. Keep the matched call chain and proof premises. Local evidence uses the published snapshot and blob. Identify the contract and rule versions independently of the analyzer version.

- **Supported within the model.** A feasible modeled trace supplies a non-vacuous witness. A universal obligation also needs coverage of its relevant scope and proof every alternative satisfies it. Document assumptions such as the modeled native call completing normally.
- **Contradicted within the model.** A feasible opposing trace witnesses a violation of the precise claim. A missing or disjoint witness can disprove a particular candidate only when the relevant search is complete. A merely possible path leaves the claim unknown.
- **Unknown.** Preserve the unresolved call, unsupported semantics, incomplete search, uncertain identity, external behavior, or exhausted budget. A candidate can exist without a verdict.

One reusable guarded-mutation rule binds a resource, input and polarity from a feasible write trace. A generic obligation searches traces for a write to that resource with the opposing input. An unconstrained input must be considered on both sides unless evidence excludes one. An unmodeled operation that could mutate the resource blocks support. Validate stable cross-file calls, an earlier unguarded write, an unknown callee and an edited callee as distinct cases.

For the second concept, bind a stored read, the resource/key, a hit return of the read value, and a miss path that stores the computed value and returns it. Require identity and order proofs for those bindings. Test a module-local Map and a supported object representation independently, including a stored falsy value, a different receiver, a different key, an ignored lookup, and an opaque intervening call. Bind readonly aliases and fresh allocation sites first. Treat a mutable alias, prototype access or unresolved override as uncertain until the semantic layer can justify a stronger claim.

An extra declarative concept should combine existing predicates without changes to the evaluator. A candidate is guarded population of a stored result, joined on the resource and the store occurrence. Its derivation should point to the lower-level findings. A bounded investigation can resolve a unique published callee or check identity at a bound operation. Deduplicate by scope, obligation and bindings, prioritize cheaper discharges, and stop on cancellation or explicit step and candidate limits.

### Published results

Compute the first comparison on demand against one published generation. A later cache may reuse the existing derived-data storage. Include published source identity, analyzer, rule and contract versions, limits, and call-resolution dependencies including negative and ambiguous resolution. Generation-scoped reuse is a conservative first choice. A callee change that removes a required fact must withdraw support on the next published generation. Return findings through the existing repository-scoped intelligence read used by web, CLI and MCP. Findings stay in derived analysis. Any resulting knowledge proposal still requires review. Use the existing authorization and source evidence controls before adding a new operation or persisting results.

## Evaluation plan

1. Use the older outside-repository benchmark and Analyzer 6 validation only to diagnose regressions. Freeze a new source-only evaluation split by upstream repository and implementation family before rule tuning. Record exact Git commit, blob and file range for each labeled task. Use independent review when available and report who authored and checked the split.
2. Compare lexical and AST baselines, Analyzer 5, Analyzer 6 deterministic checks, extended semantic facts without rules, rules without inquiry, rules with inquiry, and composed rules. Hold source scope and budget equal per task. Treat any historical model comparisons as matched only where revisions, questions and scoring agree.
3. For errors, supply just the missing typed fact or just the correct binding to the downstream stage. Run these separately from the end-to-end scores. Record extraction coverage, proposition expressibility, role binding, verdict correctness and automatic discovery. Use the experiment to choose between more semantics and more logic.
4. Score correct support and contradiction with evidence, appropriate unknowns, false assertions and missed opportunities separately. Include identifier changes, equivalent early returns, function splits, mutation of a decisive condition, and real pinned software. Include prediction questions and evidence-location questions under matched budgets if testing developer usefulness.
5. Record per-concept authoring time, rule size, new contracts and evaluator changes, plus cold and warm latency, path and tuple counts, peak memory, edit cost and contention. Use the same hardware and separate workloads for timing. Run source-only regressions, cold-start, retrieval, offline agent and relevant browser checks after the isolation gate.

## First implementation results

After the [frozen run was archived and stopped](../EVALUATION.md#frozen-windows-run-stopped), the first evaluator projected Analyzer 5 path scenarios into four relations. The guarded-mutation rule binds a feasible module-slot write and an input polarity. Its declarative obligation checks every relevant opposing scenario for complete coverage and a write to the same slot. An unbound input permits either polarity. The evaluator reports witnesses, opposition, unresolved evidence and the work-budget stop. It consumes existing analysis data. [Evaluator](../core/conceptual-reasoning.ts)

Three authored tests cover a matched cross-file call, an earlier unconditional write, an opaque opposing call, no write, removal of a mutation in a new callee blob, and a second rule added without changing the evaluator. Analyzer 5 and the declarative rule both recognized the positive cross-file fixture. The second rule checks reachable mutation and uses the same relations. These tests demonstrate the mechanics of the approach. They give no generalization or performance estimate. [Tests](../tests/conceptual-reasoning.test.ts)

The prototype covers stable module bindings. Filesystem targets, member and element writes, property aliases, stored-value reuse, autonomous inquiry and product integration still require work. The rule evaluator exposes no product entry point and writes no analyzer payload. The next comparison should pin reviewed upstream tasks, preserve the existing Analyzer 5 comparator, and distinguish language coverage from rule and grading failures.

The historical outside-repository pilot conflates some of those failures. Its property probes require an effect named `property-write`, which the old effect domain cannot emit. Its call probe matches the spelling of an edge, which cannot demonstrate the returned closure in FLRU promotes the previous-generation entry. For p-memoize, the explicit throw at line 402 and the receiver call at line 425 answer different questions. These observations suggest separate grades for effect availability, call resolution, feasible execution, and exact citation. Keep the old rubric frozen. [Historical runner](../eval/cognition-holdout.ts) · [FLRU source](https://github.com/lukeed/flru/blob/35d9a9aa9d29a6c6a2fb7948be04c1f6dddc3baf/src/index.js) · [p-memoize source](https://github.com/sindresorhus/p-memoize/blob/2822ff68ddecfef0abbddb8b52295f6d2f012fa4/index.ts)
