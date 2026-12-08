# Project Cognition

Sembrel's source-only understanding is a set of revision-scoped answers that connect source entities, distinguish observations from inferences, and state which information would change an answer. An answer is operationally useful when it is correct about its stated scope, points to reproducible evidence, and improves an unfamiliar-code task at a fixed information or time budget.

## Hypotheses

| Hypothesis | Falsifiable test | Status |
| --- | --- | --- |
| Conditional control flow adds information beyond source order | Compare both representations on questions that require distinguishing explicit exits and direct call sites by branch. Count exact answers, incorrect assertions, and abstentions. | See the [development benchmark](EVALUATION.md#project-cognition-conditional-outcomes). |
| Structural branch outcomes survive cosmetic edits | Rename identifiers and refactor equivalent early-return layouts, then compare outcomes after mapping the renamed symbols and normalizing predicate polarity in the answer key. | Evaluated on development fixtures. |
| Explicit unknowns improve calibration | Add loops, exception handlers, optional calls, and paths beyond the bound. Check for specific abstentions and report misses separately from wrong assertions. | Evaluated on development fixtures. |
| Evidence-backed schemas improve discovery of unfamiliar mechanisms | Compare identifiers alone, syntax alone, and syntax plus resolved calls using independent, blinded positive and confusable negative cases. | Proposed. |
| Persistent behavioral information improves developer or agent effectiveness | Run matched unfamiliar-code tasks against a pinned baseline with equal time, tools and source access. Score evidence, correctness and effort with blinded review and report uncertainty. | Unmeasured. |

## From studies to implementation

The evidence below includes publisher abstracts, author copies and accessible paper sections located through Exa. Method and population are given where confirmed. These studies motivate product and algorithm choices. The computational hypotheses and tests belong to Sembrel.

| Study and access | Question, method and population | Finding and scope | Computational interpretation and test |
| --- | --- | --- | --- |
| Soloway and Ehrlich (1984), paper | 94 novice and 45 advanced students filled gaps in Pascal programs. Expert professionals took part in a separate recall study. | In the first study the advanced group performed better on conventional fragments and lost that advantage on unconventional variants. Task and language constrain transfer. | Encode mechanisms by structural roles. Compare renamed positives and convincing identifier-only decoys. [Paper](https://www.cs.kent.edu/~jmaletic/Prog-Comp/Papers/soloway84.pdf) |
| Pennington (1987), paper | 80 professionals read and recognized short program texts. Another 40 studied and modified longer programs. | Procedural episodes dominated early comprehension. Task goals affected the balance between procedural and functional relations later. Both studies used bounded tasks. | Preserve a procedural representation and a separate goal view. Test them on trace questions and capability questions independently. [Paper](https://www.cs.kent.edu/~jmaletic/cs69995-PC/papers/pennington87.pdf) |
| Letovsky (1987), bibliographic and discovery records | Protocol-based account of how programmers acquire information and formulate inquiries during comprehension. Participant detail was unavailable in the accessible excerpts. | An inquiry-centered process model provides qualitative motivation for targeted evidence gathering. | Represent a question, supporting and opposing evidence, and a stop reason. Measure evidence cost under fixed budgets. [Publisher](https://doi.org/10.1016/0164-1212(87)90032-X) |
| Koenemann and Robertson (1991), paper | Observed programmers performing a modification on unfamiliar code. | Programmers used an as-needed strategy driven by the task. One maintenance setting limits generalization. | Expand from a task-relevant entry point, using a common budget for breadth-first and demand-driven exploration. [Paper](https://www.cs.kent.edu/~jmaletic/Prog-Comp/Papers/koenemann-1991.pdf) |
| Fix, Wiedenbeck and Scholtz (1993), conference paper | Experts and novices studied a Pascal program and answered probes about representation. | Expert answers showed evidence of hierarchy, goal mapping, recurring patterns, connectivity, and grounding. One program and question design constrain generalization. | Measure goal-to-source links and grouping precision on independent multi-file tasks. [ACM](https://doi.org/10.1145/169059.169088) |
| Eteläpelto (1993), publisher abstract | 24 novices and experts inspected a COBOL update program. The study examined metacognitive knowledge and task-specific awareness. | A small contrast between experience groups on one task offers a starting point for measuring assessment of uncertainty. | Store missing evidence and stop reasons. Test abstention precision and unsupported-assertion rates separately. [Publisher](https://doi.org/10.1080/0031383930370305) |
| Petre and Blackwell (1997), author abstract | Experts described their mental imagery while engaged in software design. | Introspective transcripts shared recurring features. Design introspection gives indirect evidence about comprehension of unfamiliar code. | Compare compact condition-and-outcome diagrams with evidence-linked text for prediction tasks. [Author copy](https://www.cl.cam.ac.uk/~afb21/publications/petre-blackwell.html) |
| Burkhardt, Détienne and Wiedenbeck (2002), author manuscript | Compared experienced and novice object-oriented programmers across task conditions and comprehension phases. | Expertise, phase, task, and model type interacted. A single fixed representation would obscure those distinctions. | Evaluate procedural and situation views with different questions at equal evidence budgets. [Paper](https://inria.hal.science/inria-00117300/document) |
| LaToza, Garlan, Herbsleb and Myers (2007), paper | 13 developers spent three hours investigating a 54 KLOC application. The expert subgroup had three members. | Experts selected more relevant methods and more often addressed causes. The small experience groups and single system make causal interpretation tentative. | Rank evidence by plausible causal relevance. Score root-cause candidates and investigate counterexamples with reviewers blinded to condition. [Paper](https://people.cs.gmu.edu/~tlatoza/papers/fse2007.pdf) |
| LaToza and Myers (2010), paper | Three studies of reachability questions, including a lab observation of 13 and a survey of 460 professionals. | Reachability questions were frequent and often time-consuming. The survey measured reports, while the lab measured behavior in a constrained setting. | Start with source-anchored reachability under explicit if outcomes, then test broader control and data flow on separately sampled tasks. [Paper](https://people.cs.gmu.edu/~tlatoza/papers/icse2010.pdf) |
| Roehm, Tiarks, Koschke and Maalej (2012), paper | Observed and interviewed 28 professionals across seven companies doing self-selected work. | Comprehension draws on multiple strategies and information sources in real work. Observational evidence supports ecological relevance with limited experimental control. | Keep source, authored context and observed execution separately queryable. Compare source-only and context-assisted tasks. [Paper](https://doi.org/10.1109/ICSE.2012.6227188) |
| Heinonen, Lehtelä, Hellas and Fagerholm (2023), review | Systematic review with 187 included papers on mental models of programs, tasks and concepts. | Background knowledge and task demands matter. Variation across settings and methods limits transfer to any particular algorithm. | Test the contribution of language, framework and mechanism knowledge separately with ablations. [Publisher](https://doi.org/10.1016/j.infsof.2023.107300) |
| Piorkowski et al. (2015), paper | Assigned debugging participants to learning or fixing and studied their navigation cues. | Goal condition changed navigation and cue use. The tasks concern debugging and information seeking. | Rank candidate evidence differently for explanation and repair, then compare question resolution per inspected source span. [Paper](https://austinhenley.com/pubs/Piorkowski2015ICSME_FixVsLearn.pdf) |
| Providing Information About Implemented Algorithms (2025), paper | Controlled experiment with 56 students, researchers and industry developers working on a Java system. | Evidence concerns labels supplied to humans in a specific experimental setting. Detecting reliable labels is a separate evaluation problem. | Measure detector accuracy before showing labels, then measure whether labels improve comprehension at fixed time. [Paper](https://arxiv.org/abs/2504.19225) |
| Measuring the Impact of Early-2025 AI (2025), paper | Randomized task-level access to AI tools for experienced contributors working in their own open-source repositories. | The authors reported longer completion times with the tested tools despite expectations of a speedup. The result is specific to those developers, tasks, and tools. | Measure elapsed task time and accepted correctness directly when comparing Sembrel-assisted agent workflows. [Paper](https://arxiv.org/abs/2507.09089) |

## Open questions

- Which evidence supports grouping independently named components into a capability, and which signals would falsely group unrelated workflows?
- Can bounded value propagation resolve more questions than it introduces unsupported correlations between predicates, callbacks or persistent state?
- When should a demand-driven investigation widen its budget, and when should it request runtime or human evidence?
- How well do language-specific summaries transfer to distributed workflows where nondeterminism, timing and configuration govern behavior?
- Can compact explanations reduce developer effort without increasing missed evidence or misplaced certainty?

The [architecture and capability inventory](docs/project-cognition.md) specify the implemented scope and the proposed evaluation protocol.

## From composition to guarded mutation

The development tests verify guard recognition through two calls and withdrawal after a semantic edit.
They also exercise contradictory short-circuit choices and an opposing mutation. The abstraction summarizes
a source target and necessary input condition. It leaves functional responsibility and approved knowledge
to their existing workflows.

The externally authored source pilot used two pinned upstream file snapshots and a locally authored rubric.
It found no improvement on those cases. Nested closures, collection and property updates, asynchronous
callbacks and exact evidence ranges remain important gaps. The cases were kept separate from development.
The [evaluation](EVALUATION.md#project-cognition-guarded-mutation) records the rubric and results.

Bounded truthiness propagation also keeps input-branching chains linear; the 12-level adversarial chain
needs two forks at every depth. Summary reuse first failed on the shared-helper case. Including call evidence
in the memo key made every call site a distinct context. Rebasing evidence on replay fixed that without
weakening citations. SCC-based fixpoints remain unnecessary while recursion is cut and reported as unknown.
Property, collection and database effects remain unmodeled. Each needs an alias representation before a
guard over object state can be supported rather than inconclusive.

## Compositional effects and intrinsic inquiry

The second slice asks whether transferring a small amount of value information across a matched call and return improves answers about effects. Abstract interpretation motivates retaining only the value distinction needed for the question. Here that distinction is ECMAScript truthiness. A truthy input remains an abstract class of values, even where TypeScript declares a Boolean. Return propagation is limited to this same domain. Unknown operations preserve uncertainty about effects and exceptional completion. [Cousot and Cousot, 1977](https://www.di.ens.fr/~cousot/COUSOTpapers/POPL77.shtml) · [ECMAScript ToBoolean](https://tc39.es/ecma262/2025/multipage/abstract-operations.html#sec-toboolean)

Reps, Horwitz and Sagiv formalize how interprocedural paths must match returns to the calls that introduced them. This slice uses that principle when an explicit callee throw skips the caller continuation or a return determines a caller branch. It uses bounded local expansion and a specialized truthiness domain. A general call graph, distributive dataflow solver and fixpoint computation remain research alternatives. [Reps, Horwitz and Sagiv, 1995](https://doi.org/10.1145/199448.199462)

| Hypothesis | Probe | Evidence |
| --- | --- | --- |
| Composition makes additional source-only questions answerable | Compare the analyzer 3 API with analyzer 4 on callee effects, return-driven branches and explicit throws. | The paired development evaluation reports exact answers, abstentions and errors. |
| Binding and return semantics improve invariance | Extract or inline the same helper, rename it and change branch layout. Compare effect classification and inquiry findings. | The asserted cases preserve those answers and point to their respective source sites. |
| Opposing path inspection improves calibration | Add an opposing write, dynamic calls, a mutable target or an opaque control path. Look for incorrect supported findings. | Adversarial fixtures exercise contradiction and inconclusive results, including a matching write to another operand. |
| Demand composition can avoid caller-wide recomputation | Change a callee, compare parsed files and dependency blobs, then read the caller and an unrelated result. | The integration test refreshes the edited file and reads through the newly published dependency. |

The [evaluation](EVALUATION.md#project-cognition-composed-effects-and-inquiry) covers authored development examples. Independent holdout work should test interaction with aliasing, state-dependent guards, typed versus untyped call sites and difficult unmodeled behavior. A second experiment should compare how an engineer finds a counterexample with and without an evidence-backed inquiry.

## Phase II · Compositional conceptual reasoning

Product research now focuses on whether source-grounded semantic facts and reusable concept rules can derive useful findings and revise them when the code changes. The [research and design](docs/conceptual-reasoning.md) defines the comprehension tasks, compares evaluator approaches and proposes experiments that isolate semantic extraction, role binding, proof and discovery. The [Analyzer 6 validation record](EVALUATION.md#analyzer-6-validation-before-phase-ii) supplies preliminary failure cases. The frozen holdout is a separate experiment.

The first source-only prototype supports and contradicts guarded module mutation with evidence, preserves an unresolved opposing call, and withdraws the finding when the callee no longer writes. A reachable-write rule uses the same predicates without evaluator changes. This supports feasibility on authored scenarios. Transfer to independent implementations, richer state and useful developer predictions remains unmeasured. [Prototype results](docs/conceptual-reasoning.md#first-implementation-results)

The identity slice reuses one rule for Map and dictionary storage, composes a lookup alias with supported reuse, and revises a finding after a published key change. The three upstream probes stopped before a concept verdict. Expanding the semantic subset and evaluating on independently reviewed implementations remain necessary to establish transfer. [Typed identity results](docs/conceptual-reasoning.md#typed-identity-and-stored-value-reuse)

## Phase III · Acquisition and transfer

A version-pinned specification adapter acquired previously unsupported WeakMap behavior and made four additional
authored cases answerable with the same interpreter. Nine independent Test262 expectations matched after translation,
with three abstentions. Adding the contracts left all three existing upstream grounding gaps open. These results
separate operation acquisition from the ability to resolve that operation in unfamiliar software.
[Research matrix and reproduction](docs/semantic-acquisition.md) · [Recorded measurements](EVALUATION.md#phase-iii--specification-derived-semantic-knowledge)

Checkpoint 2 reconstructed those failures and isolated them with evaluator-only interventions. A receiver-use
audit recovered one acquired lookup in a diagnostic program. All four arms abstained on the three frozen
transfer probes, where callable entry lowering and early control flow prevented reaching the target lookups.
[Grounding research and diagnostic traces](docs/semantic-grounding.md) · [Transfer results](EVALUATION.md#phase-iii--semantic-grounding-and-knowledge-transfer)

Checkpoint 3 compared TypeScript, Babel, Hermes and JSIR frontends and added an evaluator-only callable activation
model. On the authored memoizer, the callable lane and acquired contracts were complementary. Only their combination
derived the hit, miss and store relations. On three newly frozen upstream files, the lane established parameters,
captures and returned closures. Each file then stopped at a different language boundary before its target. The next
experiment should evaluate compiler IR adapters rather than further AST lowering.
[Frontend research and results](docs/callable-perception.md) · [Recorded measurements](EVALUATION.md#phase-iii--callable-perception)

Checkpoint 4 translated Hermes IR into a frontend-independent operational interface. It interpreted that interface
path-sensitively with autonomous inquiry, while keeping the contracts and concept rules frozen. On a frozen holdout of
nine upstream caches and eight mutants, only Hermes IR combined with acquired contracts reached conclusions. It made
four correct complete conclusions, including graphql-js `memoize3` through three nested WeakMaps, and no incorrect
ones. Source lowering, and Hermes without contracts, reached none. The remaining boundaries are contracts for callable
built-ins, cross-module invocation (where Jelly gives candidate edges only), reentrant coercion and loop summaries.
[Compiler research and results](docs/compiler-perception.md) · [Recorded measurements](EVALUATION.md#phase-iii--compiler-assisted-perception)

A blind, AI-assisted review of that holdout (not yet a human expert review) led to two revised labels and two
exclusions. Rescored on the 15 remaining cases, the Hermes arms make four correct complete conclusions and one incorrect
contradiction. The incorrect contradiction is on a cache that is rebound before its store. Because the store's receiver
is unresolved, the obligation counted absent evidence as a counterexample. The comparative result stands, but "no
incorrect conclusions" does not. Claims also need to state their hit, value and identity readings.
[Reconciliation](docs/checkpoint-4-reconciliation.md)

Checkpoint 5 traced that error to a closed-world assumption and to conflating a variable with its value. It added
structured claims with explicit readings, an open-world engine in which a counterexample needs a certified negative
fact, identity and state modelling, and condition discovery. On a pre-registered set of 29 implementer-labelled units,
run once, the full combination made 21 correct definitive and 4 correct conditional conclusions, with no incorrect
definitive conclusions or invalid counterexamples. The Checkpoint 4 rules made 6 incorrect definitive conclusions,
3 of them invalid counterexamples. Open-world reasoning alone abstained more; state modelling alone kept the
closed-world errors. Human expert review of the labels is outstanding.
[Epistemic reasoning](docs/epistemic-reasoning.md) · [Recorded measurements](EVALUATION.md#phase-iii--epistemic-claims-checkpoint-5)

## Phase III · Behavioral summaries (Checkpoint 6)

A bounded procedure model composes argument identity, guards, returns, throws, and assignment attempts across direct calls. The read-only inquiry shares the published code-intelligence generation. The research variant also tests specification-derived `call` dispatch. The 12 authored cases exercised only a small subset, with no external expert rating or independently selected holdout. [Design and results](docs/behavioral-summaries.md)

## Phase III · Persistent semantic intelligence (Checkpoint 7)

Derived summary reuse checks the complete transitive source vector and semantic profile against the published view. Restart, unrelated edit, source and profile changes, incomplete indexing and interrupted publication were exercised on an authored engineering protocol. The working model leaves alternate proof maintenance and entity-level tracking open. [Design and concept discovery plan](docs/persistent-semantic-intelligence.md)

## Phase III · Automatic concept formation (Checkpoint 8)

Connected typed fragments discovered two reusable source-backed relations from six authored inputs. Both transferred to separate authored examples under stated assumptions; the newly pinned upstream example remained unresolved. The research lane freezes definitions and revises witness support by blob identity. [Research and release boundary](docs/concept-formation.md) · [Blind review packet](eval/research/checkpoint-8/review-packet.md)

## Phase III · Final consolidation (Checkpoint 9)

The durable inquiry exposes revision-aware procedure summaries. An explicitly requested semantic view shows scoped acquired contract applications, open-world obligations and evidence from that same publication. The frozen comparison retained two scoped conclusions, two abstentions and a failed Map acquisition ablation. The pinned WeakMap experiment remains the evidence for added spec-derived behavior. Hermes and learned abstractions remain research-only. [Final report](docs/cognition-final.md)
