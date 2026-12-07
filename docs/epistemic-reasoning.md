# Checkpoint 5 · Epistemic reasoning over behavioural claims

Research status: experimental, evaluator-only. Nothing here runs in ordinary product operation, nothing is executed,
and nothing changes approved knowledge. Hermes remains the provisional compile-only frontend; JSIR remains a
documented candidate. No model is used.

## Summary

Checkpoint 4 produced one incorrect contradiction (case 15). Its root cause is general: the rule engine treated a
missing fact as proof that something did not happen (a closed-world assumption), and the interpreter did not
distinguish a variable from the value it holds. Checkpoint 5 replaces that with:

1. **An open-world engine.** Absence is missing evidence. A counterexample needs a *certified negative fact*, produced
   by an analysis that can justify it ([`conceptual-reasoning.ts`](../core/conceptual-reasoning.ts), `World`,
   `refuting`, `excluded`).
2. **Structured claims with readings** ([`claims.ts`](../core/claims.ts)). A proposition names its target, family,
   quantification and assumptions. Materially different readings (identity: binding or instance; hit: operational or
   membership) are evaluated separately and disagreement is reported as `ambiguous`, never resolved silently.
3. **An epistemic verdict lattice**: proven, refuted, conditional, possible, unresolved, unreachable, ambiguous. Each
   verdict carries per-call obligation records with status, certification, conditions and evidence lines.
4. **Identity and state modelling** in the IR interpreter ([`ir-interpreter.ts`](../core/ir-interpreter.ts), options
   off by default): binding provenance, creation-order distinctness, observable-write history, escape of objects to
   caller code, a coercion split, and per-path certification.
5. **Condition discovery** over caller-checkable literals, with sufficiency and necessity reported separately.

On the pre-registered `claims-1` set (26 cases, 29 scored units, run once), architecture E made **no incorrect
definitive conclusions and no invalid counterexamples**, with 21 correct definitive and 4 correct conditional answers,
2 correct abstentions and 2 misses. The Checkpoint 4 architecture (A) made 6 incorrect definitive conclusions, 3 of
them invalid counterexamples. These are implementer-labelled cases; human expert review is outstanding.

## 1. Research

Sources were checked through OpenAlex (DOIs below), web and paper search. Only ideas that changed the design are listed.

| Idea | Source | What we took |
|---|---|---|
| Closed-world assumption | Reiter, *On closed world data bases* (1978) | Name the failure: case 15 inferred absence from non-derivability. |
| Under-approximate evidence for bugs | O'Hearn, Incorrectness Logic, POPL 2020, doi:10.1145/3371078; Infer Pulse manifest vs. latent issues | A counterexample must be *realizable*; report only manifest ones, keep latent ones as `possible`. |
| Outcome logic | Zilberstein, Dreyer, Silva, OOPSLA 2023, doi:10.1145/3586045 | Correctness and incorrectness as one framework with separate evidence kinds (our `required` vs. `refuting`). |
| Spurious counterexamples | Clarke et al., CEGAR, JACM 2003, doi:10.1145/876638.876643 | Check a counterexample against the abstraction's imprecision before reporting it (our `imprecise` list). |
| Necessary preconditions | Cousot, Cousot, Fähndrich, Logozzo, VMCAI 2013, doi:10.1007/978-3-642-35873-9_10 | Sufficient and necessary are different claims; a condition that removes one failure is not shown sufficient. |
| Bi-abduction | Calcagno et al., POPL 2009, doi:10.1145/1480881.1480917 | Considered for inferring frame conditions; not implemented (cost, and our conditions are caller literals). |
| Recency abstraction | Balakrishnan and Reps, SAS 2006, doi:10.1007/11823230_15 | Distinguish the most recent allocation of a site from older ones (our creation-order rule). |
| Three- and four-valued logic | Kleene/TVLA shape analysis; Belnap | Separate "unknown" from "both"; the verdict lattice keeps `possible`, `unresolved` and `ambiguous` apart. |
| Exact cache analysis | always-hit / always-miss / unknown and "definitely both" | Readings that disagree are a result, not noise. |
| Vacuity | Beer et al. (1997); Dafny `--warn-contradictory-assumptions` | A proposition with no call in scope is `unreachable`, never `proven`. |
| Solver statuses | Z3 `unknown` + `reason-unknown`; Frama-C WP Valid/Unknown; CBMC unwinding assertions | Every non-definitive verdict states its reason; a bounded proof is only a proof when the bound is complete. |
| Provenance semirings | Green, Karvounarakis, Tannen, PODS 2007, doi:10.1145/1265530.1265535 | Obligation records keep the evidence that discharged or refuted each call. |
| Hyperproperties | Clarkson and Schneider, JCS 2010, doi:10.3233/jcs-2009-0393 | Stored-value reuse relates two calls; we quantify over a call and its history rather than a single trace. |
| Most-general clients | Kristensen and Møller (JavaScript library analysis) | Proofs must allow any caller; counterexamples may choose the caller (including a callback that does nothing). |
| Abstract interpretation | Cousot and Cousot, POPL 1977, doi:10.1145/512950.512973 | Over-approximate for proofs, under-approximate for counterexamples, never mix them. |

Not implemented: SMT-backed path feasibility, bi-abduction, MOPSA-style modular domains and KLEE-style concrete
path conditions. Each would add a solver dependency; the evaluated failures did not need one.

## 2. Claim model

A `Proposition` is `{ family, entry, target, binding?, value? }`. Families:

- **stored-value-reuse.** Over calls that consult the cache, a hit returns exactly the stored value, and a miss
  stores the produced value under the queried key and returns it. Readings:
  - `identity:instance` and `identity:binding` say whether "the same cache" is the probed instance or the collection
    later calls consult.
  - `hit:operational` and `hit:membership` say whether an `=== undefined` miss is a miss, or a present key holding
    `undefined` counts as a hit.
- **binding-postcondition.** Whenever the target returns normally, a named persistent binding holds a value.
- **return-postcondition.** Whenever the target returns normally, it returns a value.

The reuse readings are three declarative rules: instance with operational hit, binding with operational hit, and
instance with membership (`reuseRule`). The postcondition families are two rules (`bindingPostcondition`,
`returnPostcondition`). All five are data evaluated by the same engine. Each obligation has four kinds of clauses:
`required` (positive evidence), `uncertain` (may go either way), `refuting` (a certified counterexample) and, for
`forbidden` obligations, `excluded` (certified absence). Throws are outside the quantification, and unresolved calls
stay in scope as coverage gaps.

Reasoning principles are recorded as data (`principles` in `claims.ts`) and each result lists the principles it used.

## 3. Missing evidence versus counterexamples

Per call, the engine reports one of five states:

| State | Meaning |
|---|---|
| A · discharged | Positive evidence meets the obligation. |
| B · refuted | Certified negative evidence (`noStoreAfter`, `noStoreToBinding`, `exitNotValue`, `returnsNot`, `storesUndefined`). |
| C · uncertain | A may-fact (`mayStoreAfter`, `mayReturn`, …). The verdict is `possible`. |
| D · missing evidence | Open world: no positive or certified negative fact. The verdict is `unresolved`. |
| E · coverage gap | The call stopped unresolved, or used a cache-like method on an unresolved receiver. |

**Certification.** A path is certified only if three things hold:

- every branch assumption concerns a caller-chosen value (arguments, callback results, properties of caller objects,
  comparisons of such values);
- every history option is an observable earlier write;
- every opaque operation runs caller-chosen code, so the counterexample may choose that it does nothing.

Built-in calls on unknown globals, recursion cut-offs, escaped collections and unproducible hits all make a path
uncertified. A hit is unproducible when no explored call stores a coinciding key. Under a certified store invariant
the path is dropped as infeasible; it is still used to identify which lookup is the cache.

**Case 15 reproduced independently.** [`d01-rebind-weak.js`](../eval/claims-dev/d01-rebind-weak.js) has the same shape
as case 15 but is new code, and the test `case 15 reproduced` checks it. The unchanged Checkpoint 4 rule still
contradicts. E reports the binding reading as proven and the instance reading as refuted. The instance refutation is
backed by a certified `noStoreAfter`: the store targets a map allocated after the probe.

**Closed-world assumptions found elsewhere.**

| Mechanism | Closed-world behaviour | Status |
|---|---|---|
| `storedReuse` v1, final branch | Missing store counts as a counterexample. | Kept for arm A. Open world fixes it. |
| `guardedMutation` / `forbidden` | Missing write counts as a discharge (the dual risk). | Open world now needs `excluded`; the source pipeline's gap-free `complete` still mitigates it. |
| `applyContract`, fresh collection | No prior store means a definite miss, even after the map is published and caller code runs. | Identity option: published fresh collections lose definite-empty after opaque calls (case c11 shape). |
| `opaque` havoc | Reassigned cells become an unrelated symbol, so the store receiver is unknown and nothing is recorded. | Identity option: allocation-site options. Certify option: unresolved cache calls are recorded and block refutation. |
| Engine verdict | `contradicted` was decided by `opposingScope.length`, so evidence-free facts could not contradict. | Fixed with an explicit flag; the Checkpoint 4 holdout reproduces identically. |
| Role-bound keys | Checkpoint 4 binds `key` and `resource` as finding roles, so per-path keys look like missing stores. | Kept for A and D (c07 under D). Obligations now use the call's own lookup. |

## 4. Identity and state

- **Binding versus value.** Lookups and stores record the persistent binding their receiver was read from, including
  through locals (`cellOrigins`). `storesToBinding` needs the binding to hold the store's receiver at exit.
  `noStoreToBinding` needs it to end on a collection allocated after the probe with nothing stored into it.
- **Allocation identity.** An allocation made during the inquiry is distinct from every older reference.
  Same-site instances are therefore distinct when one is newer (recency).
- **Same-site distinct instances.** c23 still misses, for a different reason: a collection returned from a helper is
  treated as escaped by the flow-insensitive escape analysis. It is reported as a limitation.
- **Unknown effects weaken knowledge.** Opaque calls havoc reassigned cells into the observable values their writers
  may leave. Objects passed to or returned to caller code have their properties replaced by caller-chosen values.
  Published collections stop being known-empty.
- **Observable history.** A write is history only if caller code may run, or the call may end, before the same
  function overwrites it (c17, d10).

## 5. Condition discovery

Candidate conditions are single caller-checkable literals: truthiness, `undefined`/nullish, primitive/object and
string/non-string of an argument. They are recorded on the paths where the interpreter assumes them.

- **Sufficient:** every analysed call consistent with the literal discharges, and at least one call tests it.
- **Necessary:** every call consistent with its negation is refuted.
- **Not necessary:** a certified call that explicitly violates the literal still discharges.
- **Otherwise:** unknown.

Among sufficient literals the weakest (largest scope) is reported. Conjunctions, weakest preconditions and
producer-side conditions are out of scope. A condition on a callback's result is never offered (c13). The coercion
split is what makes c06, c14 and d05 answerable.

## 6. Evaluation methodology

| Set | Role | Labels |
|---|---|---|
| [`claims-dev`](../eval/cognition-claims-dev.json) (10 fixtures) and [`tests/fixtures/claims`](../tests/fixtures/claims) | Development and unit tests | Implementer, used while developing |
| [`claims-1`](../eval/cognition-claims-1.json) (26 cases, 29 units) | Pre-registered evaluation, run once | Implementer, frozen before any Checkpoint 5 code ([preregistration](../eval/research/checkpoint-5/preregistration.json), [implementation freeze](../eval/research/checkpoint-5/implementation-freeze.json)) |
| `ir-transfer-1` holdout | **Diagnostic and regression only.** It is known and was inspected during development. | Adjudicated Checkpoint 4 labels (AI-assisted review, not human) |

Cases were structurally validated before freezing ([`validate-claim-cases.ts`](../eval/validate-claim-cases.ts)).

Mutant checks are built into the sets: each mechanism has a positive and a negative variant. Examples:
- c20 vs c21 (escaped vs private);
- c01 vs c02 (rebind before vs after the store);
- c06 vs c07 (coerce twice vs once);
- c16/c17 vs c15 (reset vs early return).

The `ir-transfer-1` mutants are also rerun.

There are two harness interpretations that the frozen manifest does not cover. Both were recorded in the freeze
before the run:
- an `ambiguous` verdict on a single-label case is scored like `possible` and counted as a spurious ambiguity;
- for a conditional label, stated necessity is reported separately.

A [blind review packet](../eval/research/checkpoint-5/claims-1-review-packet.md) is prepared for human experts. It
uses neutral case numbers and has no labels or outputs.

## 7. Results

### claims-1, single frozen run ([results](../eval/research/checkpoint-5/claims-1-results.jsonl))

29 scored units. Correctness and coverage are reported separately. Definitive = proven, refuted or unreachable.

| Arch. | Correct definitive | **Incorrect definitive** | of which invalid counterexample | Correct conditional | Unsupported condition | Correct abstention | Missed | Silent selection (cases) | Proof completeness |
|---|---|---|---|---|---|---|---|---|---|
| A · Checkpoint 4 rules, closed | 14 | **6** | 3 | 1 | 0 | 3 | 5 | 3 | 0.70 |
| B · + readings, vacuity, obligations, closed | 16 | **4** | 2 | 1 | 0 | 4 | 4 | 0 | 0.75 |
| C · open world, certification, conditions | 13 | **2** | 0 | 2 | 0 | 6 | 6 | 0 | 0.68 |
| D · A + identity, state, coercion, closed | 16 | **5** | 4 | 1 | 0 | 4 | 3 | 3 | 0.77 |
| **E · all** | **21** | **0** | **0** | **4** | 0 | 2 | 2 | 0 | **0.83** |
| E with baseline pack (ablation) | 12 | 0 | 0 | 0 | 0 | 5 | 12 | 0 | 0.42 |

Notes on the table:
- **Correct definitive includes refutations of conditional cases.** A, B and D refute c12. That counts as a correct
  definitive answer, plus a missed condition.
- **Proof completeness** is the mean share of in-scope calls that were discharged or refuted.
- **Necessity.** E stated necessity for 4 correct conditions. In the frozen run, 1 agreed (c12, not necessary) and
  1 disagreed (c14: it claimed *not necessary*; the label says necessary). The other 2 were unknown.
- **Post-freeze correction.** The c14 disagreement was a logic error: a call that never tested the condition was
  counted as a violating call. After the correction ([regression rerun](../eval/research/checkpoint-5/claims-1-regression-1.jsonl)),
  all 4 necessities are unknown and every verdict is unchanged. The rerun is a regression result, not a fresh
  evaluation.

**By family, E:**
- reuse: 12 correct definitive, 4 correct conditional, 2 correct abstentions, 1 missed;
- binding postconditions: 5 of 5;
- return postconditions: 4 correct, 1 missed.

**Where A, B, C and D fail:**
- **Closed world (A, B, D).** c01 binding reading and c02 instance reading: invalid counterexamples from absent stores.
  c23: an invalid counterexample.
- **No state model (A, B, C).** c20 and c22 are proven, but a callback or the caller can change the state.
- **Interaction (D).** The role-bound key combined with the coercion split refutes c07, which holds.
- **No history filter (A, B, C).** c17 can only be `possible`.

**E misses:**
- c23 (returned allocation treated as escaped);
- c25 (the frontend does not support array spread: `HermesBuiltin.apply`).

**E's correct abstentions:**
- c05 (the cache is handed to a callback);
- c26 (the invalidating callback reaches an escaped `delete`). Refuting it would need a speculative-callback witness.

**Cost** (Windows, Node 26, median per case; RSS includes TypeScript and the harness):

| | Value |
|---|---|
| Hermes compile | 52 ms (max 92) |
| Inquiry | 0.46–0.70 ms by architecture (E 0.48) |
| Claim evaluation | 0.08–0.19 ms (E 0.19) |
| One more claim on an already analysed file | 0.05–0.15 ms |
| Peak RSS | 183 MiB |

There is no incremental reuse across edits. An edit costs a recompile plus a full inquiry.

### ir-transfer-1 as a diagnostic ([results](../eval/research/checkpoint-5/diagnostic-results.jsonl))

The arm-A defaults reproduce every frozen Checkpoint 4 verdict, discharged count, gap, stage and return (17/17 cases,
all arms). This was checked after every interpreter change.

Scored against the adjudicated labels (15 units):
- **A:** 1 incorrect definitive (case 15).
- **E:** 0 incorrect definitive, 3 correct definitive, 1 correct conditional.
- **E's 2 "spurious ambiguities"** are graphql `memoize3` (membership refuted) and the reassigned cache (instance
  refuted). These are exactly the reading sensitivities S2 and S1 recorded by the adjudication. Under the adjudicated
  readings (R1, R3), E's per-reading verdicts are correct (proven).

### Development fixtures

These were tuned during development and are not evidence. E answers all 13 units correctly; A answers 6.

## 8. Findings

1. **The strongest supported architecture is the full combination E.** Its parts are complementary:
   - The open world alone (C) removes invalid counterexamples but answers less.
   - Identity and state alone (D) answer more, but keep closed-world errors and add a new interaction error.
   - Only together do they remove incorrect definitive answers without falling back to abstention: E has the most
     correct answers and the fewest abstentions.
2. **Most incorrect definitive answers in A were not reasoning errors in the rules.** Five of A's six come from two
   sources: missing evidence treated as proof (c01, c02, c23), and missing state modelling (c20, c22). Readings alone
   (B) fix two.
3. **Ambiguity is common, and it is a result.** Three of 26 frozen cases have materially different readings.
   Architectures without readings silently selected one in all three.
4. **Contracts still matter.** With the baseline pack, E keeps zero incorrect answers but becomes mostly abstentions
   (12 misses).
5. **New errors found and fixed by diagnosis, not by tuning:**
   - the engine's evidence-length verdict;
   - the necessity classification.

   One found and kept as a baseline property: the role-bound Checkpoint 4 rule.

## 9. Limitations

- **Labels and authorship.** All labels are the implementer's, and so are the cases. The frozen run is the first
  evaluation of this code, but it is not independent. Human expert review is requested and has not happened.
- **Small sample.** 29 units across 3 families. Differences of one or two units are not meaningful.
- **Certification rests on stated assumptions.** In particular:
  - writers of a reassigned binding may have run earlier (no call-graph check);
  - observability is computed within a basic block;
  - the escape analysis is flow-insensitive.
- **Narrow conditions.** Only single literals; no conjunctions, no conditions on producers, no weakest preconditions.
- **Coverage gaps remain.** Array spread and `try`/`finally` are still frontend gaps.
- **Diagnostic numbers are not a holdout.** `ir-transfer-1` was inspected during development, so its numbers are
  diagnostic only.

## 10. Narrow product integration (design only, not implemented)

- **Surface.** Claims stay in the `intel_*` derived layer, labelled with inference kind `derived` and an analyzer
  version. They never change concepts, approvals or verification.
- **Content.** A stored claim keeps:
  - the proposition, verdict and per-reading verdicts;
  - the obligation records, with blob-pinned evidence lines;
  - the principles and assumptions used;
  - the frontend pin.
- **UI.** The concept reader would show the claim on the concept's implementation, with the verdict and its reason.
  `possible`, `unresolved` and `ambiguous` are first-class states, not failures. Readings are shown side by side.
- **Gate.** Only behind an explicit local research setting. It needs a pinned `hermesc` that the user supplies, and
  runs compile-only in a private scratch directory with an empty environment. Nothing is executed, nothing is sent to
  a model provider, and nothing happens in ordinary product operation.
- **Prerequisites before any product exposure:**
  - human expert review of `claims-1`;
  - a fresh, independently authored holdout;
  - a flow-sensitive escape analysis;
  - `analyzerVersion` bumps, with the evaluation gates.

## Reproduction

```sh
# Pinned Hermes (compile only) and ECMA-262 as in Checkpoint 4
node eval/validate-claim-cases.ts --hermes <hermesc>
node eval/cognition-claims.ts --hermes <hermesc> --spec <spec.html> --set dev
node eval/cognition-claims.ts --hermes <hermesc> --spec <spec.html> --set frozen       # verifies preregistration hashes
node eval/cognition-claims.ts --hermes <hermesc> --spec <spec.html> --set diagnostic --holdout <ir-transfer-1 sources>
node eval/cognition-ir.ts --hermes <hermesc> --spec <spec.html> --set holdout --holdout <ir-transfer-1 sources>   # arm A regression
node --test tests/claims.test.ts
```
