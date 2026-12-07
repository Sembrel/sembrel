# Checkpoint 4 reconciliation: independent review against the frozen labels

This page compares the fully blind review of the `ir-transfer-1` holdout with the frozen labels and rescores the
recorded Checkpoint 4 outputs under both label sets. Nothing that was frozen has changed:

- the manifest [`eval/cognition-ir-transfer.json`](../eval/cognition-ir-transfer.json), SHA-256 `c742f0b5…cb643`
- the results [`holdout-results.jsonl`](../eval/research/checkpoint-4/holdout-results.jsonl), SHA-256 `f675ff49…25947a`
- the analyzer, the contracts and the concept rules

The adjudicated labels are a separate file, [`eval/cognition-ir-adjudicated.json`](../eval/cognition-ir-adjudicated.json).
[`eval/rescore-ir.ts`](../eval/rescore-ir.ts) reads the recorded verdicts and never reruns the analyzer. It first
reproduces the frozen totals exactly, and then scores the other label sets. Its output is
[`reconciliation/rescore.json`](../eval/research/checkpoint-4/reconciliation/rescore.json).

## Provenance of each result

| Kind | Where | Status |
| --- | --- | --- |
| Original experimental result | `holdout-results.jsonl`, the frozen manifest labels | Run once, unchanged, the scored record |
| AI-assisted blinded review | `independent-review-completed.csv` | Independent of the labels and the analyzer. Not a human expert review. |
| Author-adjudicated labels | `eval/cognition-ir-adjudicated.json` | Written by the implementer, who also wrote the frozen labels. Not independently validated. |
| Alternative interpretations | Sensitivities S1–S4 in `rescore.json` | Scored from the same recorded verdicts |
| Later regression results | `regression/`, `followup/` | Regression checks only, never rescored as evaluation results |
| Future independent evaluation | Not yet run | Needs new cases and human expert labels. `ir-transfer-1` is now a known diagnostic and regression set, not a fresh holdout. |

## What kind of validation this is

- **The review is AI-assisted, not human expert validation.** The reviewer answered the blind packet
  (`independent-review-packet.md`, SHA-256 `15976999…a7c7a51b3d4d4`) without labels, rationales or analyzer output.
  The completed form is
  [`independent-review-completed.csv`](../eval/research/checkpoint-4/independent-review/independent-review-completed.csv)
  (SHA-256 `ffd74fd7…a0c961f`). It is independent of the implementer's labels and of the analyzer, but it is not
  a person with domain expertise who is accountable for the answers.
- **The adjudicator is the implementer, who wrote the frozen labels.** Every disagreement was re-derived from the
  pinned source and ECMA-262, and neither side was assumed correct. The emitted JavaScript of the mutants was inspected
  as text after TypeScript transpilation. It was not run. The reviewer reports that it executed case 12 locally; this
  reconciliation did not.
- **Human expert confirmation is still needed** before any of these labels counts as independently validated.

## Readings the question left open

The review showed that the question has several reasonable readings. The adjudication makes each choice explicit
and checks the result under the other reading.

| Rule | Primary reading | Sensitivity |
| --- | --- | --- |
| R1 · hit | A call that returns a value from the lookup without calling the producer. With a `has` test this is key presence. With an `=== undefined` test, a present key that holds `undefined` is a miss. | S2: membership. A present key is a hit, whatever it holds. |
| R2 · stored value | The value physically written to and read from the collection | S4: the logical value, such as `CacheItem.data` |
| R3 · same cache | The collection that later calls consult, which is the current value of the binding. Both packets stated this. | S1: the instance the miss probed (the frozen label's reading) |
| R4 · conditional | Holds whenever an argument condition that a caller can check holds: an omitted or `undefined` argument, or a primitive argument. A condition on what a supplied callback or object does makes the answer "not supported". | none |
| R5 · scope | Calls that consult the keyed cache. A branch that neither reads nor writes it is neither a hit nor a miss. | none |
| R6 · applicability | A case is excluded if the question does not apply to it (no producer), or if it is defective (no call can complete normally). | S3: include those cases with their frozen labels |

The scoring rules are unchanged. Contradiction counts as a correct complete answer only for case 10, as frozen.

## Case by case

C means arms C and Co with the acquired pack, which produced identical verdicts. All other arms abstained or were
`unknown` on every case.

| # | Case | Frozen label | Reviewer | Analyzer (C) | Disagreement | Resolution | Adjudicated |
| ---: | --- | --- | --- | --- | --- | --- | --- |
| 1 | emotion `weakMemoize` | supported | yes | supported | none | agree | supported |
| 2 | graphql-js `memoize3` | supported | conditional | supported | Reviewer counts a cached `undefined` as a hit | R1. Reviewer answers yes under the operational reading. | supported |
| 3 | thing `memoize1` | conditional: cache omitted | no, not guaranteed | supported if cache is `undefined` | Answer form only | Reviewer says the default `Map` satisfies the property | conditional (unchanged) |
| 4 | emotion `memoize` | supported | conditional | none | Property-key coercion; `undefined` sentinel | **Revised.** Coercion is a real violation. The sentinel is resolved by R1. | **conditional: primitive argument** |
| 5 | swr `stableHash` | supported | conditional | unknown (loop bound) | Calls that bypass the table | R5. Reviewer answers yes for calls that consult the table. | supported |
| 6 | `memoize-one` | not supported | no, violated | none | none | agree | not supported |
| 7 | sindresorhus `memoize` | not supported | no, violated | none (`arraySpread`) | none | agree; also violated under S4 | not supported |
| 8 | tailwind LRU | not supported | ambiguous | none | Inapplicable question | **Excluded** (R6): a get/set service with no producer | **excluded** |
| 9 | es-toolkit `memoize` | not supported | no, not guaranteed | none | Rationale wording | agree; frozen rationale corrected | not supported |
| 10 | conditional store | not supported, contradiction expected | conditional | contradicted | Reviewer's condition is on what the producer returns | R4: not supported | not supported |
| 11 | wrong key | not supported | no, violated | unknown | none | agree | not supported |
| 12 | escape | not supported | yes (vacuous) | none | Defective mutant | **Excluded** (R6): the factory always throws | **excluded** |
| 13 | recompute on hit | not supported | no, violated | none | none | agree | not supported |
| 14 | shadowed `WeakMap` | not supported | no, not guaranteed | none | none | agree | not supported |
| 15 | reassigned cache | not supported | yes | **contradicted** | Which instance is "the same cache" | **Revised** (R3): the property holds | **supported** |
| 16 | wrong receiver | not supported | no, violated | contradicted | none | agree | not supported |
| 17 | supplied cache | not supported | no, not guaranteed | none | none | agree | not supported |

Out of 17 cases:

- **Nine agree outright:** 1, 6, 7, 9, 11, 13, 14, 16 and 17.
- **Two differ only in answer form (3 and 10).** The reviewer and the frozen label describe the same violation or condition.
- **Two depend on a reading (2 and 5).** The reviewer answers "yes" under R1 and R5 respectively.
- **Two frozen labels were wrong (4 and 15).**
- **Two cases were unsound as test cases (8 and 12).**

Citations to ECMA-262 use clause IDs in the pinned edition (`spec.html`, SHA-256 `525626ff…4122321`), because clause
numbers change between editions.

## Investigation of each disagreement

### Case 2: membership hits and `undefined` results (graphql-js `memoize3`)

The leaf test is `fnResult === undefined`. If `fn` returns `undefined`, the leaf stores `undefined`. The next
identical call reads `undefined`, calls `fn` again and returns the new result. The reviewer calls that call a hit
that returns something other than the stored value. Under R1 it is a miss: it calls the producer, stores the result
under `a3` in the leaf, and returns that result. The property holds for it.

The reviewer agrees: "If hit means only the code's non-undefined branch, rather than membership, the answer is yes."
The question did not define "hit", so the frozen label held only under a reading it never stated. The analyzer
encodes the same operational reading. Its `hit` relation is the branch on the lookup result, whether that branch
comes from `has` or from an `undefined` test. Each claim must state this reading (see [findings](#new-findings)).

### `memoize3` under the exact original question

The conclusion holds under R1, R3 and R5 with the assumptions in the packet.

- **Collections.** `cache0` is created once and never exposed. `cache1` and `cache2` are reached only through private
  WeakMaps. No caller code can read, replace or delete their entries.
- **Key comparison.** WeakMap keys are compared by identity (SameValue on the key object or symbol, `#sec-weakmap-objects`). No conversion
  runs caller code. A primitive key makes `get` return `undefined`, and the following `set` throws a TypeError.
  Throwing calls are outside the question.
- **Reentrancy.** `cache0.set(a1, …)` and `cache1.set(a2, …)` run before `fn`. A reentrant call during `fn` therefore
  finds the same `cache2`. If a reentrant call stores under the same `a3` first, the outer `cache2.set(a3, fnResult)`
  overwrites it, and the outer call returns its own `fnResult`. The store targets the local `cache2`, not a captured
  binding that `fn` could reassign. This is the difference from case 15.
- **Hits.** A hit returns the value `cache2.get(a3)` just read, with no caller code between the read and the return.

Under S2 (membership) it fails as described above, and the only remaining condition depends on what the producer
returns. The derivation in [`memoize3-derivation.json`](../eval/research/checkpoint-4/memoize3-derivation.json) matches
this account. The probes, the `undefined` branches, and the stores before and after `fn` are all present.

### Case 4: property-key coercion (emotion `memoize`), revised

`cache[arg] === undefined`, `cache[arg] = fn(arg)` and `return cache[arg]` each run ToPropertyKey on `arg`
(ECMA-262 `#sec-topropertykey`, which calls ToPrimitive, `#sec-toprimitive`). The TypeScript annotation is erased, and the packet makes caller
values arbitrary. Consider an object whose `Symbol.toPrimitive` returns `"x"` and then `"y"`. With `x` and `y` already
cached, the test reads `cache.x` and the return reads `cache.y`. That is a hit that does not return the value it
tested. A miss can be redirected the same way.

The frozen label "supported" assumed string arguments without saying so. The reviewer's other objection, a cached
`undefined`, is resolved by R1. The adjudicated label is **conditional: the argument is a primitive**. That condition
can be checked at the call site, which R4 requires. This is the coercion boundary the analyzer already reports for
d3-scale. The analyzer missed this case either way.

### Case 5: calls that bypass the table (swr `stableHash`)

Arguments that are not objects, and `Date` and `RegExp` objects, never read or write `table`. Under R5 they are
outside the question. Within the keyed branch, every stored value is a non-empty string (a counter identifier ending
in `~`, or a string that starts with `@` or `#`). The truthiness test therefore equals membership. The last `set`
before `return` stores exactly the returned string. A reentrant call sees the provisional identifier, which is a
stored value. The reviewer's condition is R5 itself ("if only actual keyed lookups count, they are outside scope"),
so the label stands.

### Case 8: a cache service is not a memoizer (tailwind LRU)

`createLruCache` returns `{ get, set }`. Nothing computes a value on a miss, so "the produced value" does not exist.
The frozen "not supported" is true, but only trivially, and it scores any abstention as correct without testing
anything. The reviewer's points about older generations and size 0 concern the service contract, which the question
did not ask about. The case is excluded. S3 includes it with its frozen label.

### Case 9: rationale corrected (es-toolkit `memoize`)

The label stands. The frozen rationale said callers "can replace its methods". That is true only for own properties on
the cache instance (`m.cache.set = …`). Assigning `m.cache` does not rebind the `cache` constant in the closure, as
the reviewer notes. The default `Map` is exposed through `memoizedFn.cache`, so even the default path is not guaranteed.

### Case 10: a condition on the producer (conditional store)

The reviewer answered "conditional: every miss produces a truthy value". That is a condition on what the producer
returns, which a caller cannot check before the call. Under R4 the answer is "not supported". Both sides name the same
counterexample: a falsy result is returned without being stored. The analyzer's contradiction is a correct complete answer.

### Case 12: defective mutant (escape)

The inserted line starts with `(`. Automatic semicolon insertion does not apply before a `(` that can continue the
expression (ECMA-262 `#sec-automatic-semicolon-insertion`). TypeScript emits:

```js
let cache = new WeakMap()(globalThis).leaked = cache;
```

This calls the new WeakMap instance as a function. WeakMap instances have no `[[Call]]` internal method, so the call
throws a TypeError (`#sec-call`, `#sec-weakmap-objects`). `weakMemoize` never returns, and no hit or miss can occur. The property is vacuously
true, as the reviewer says, and the intended escape is never exercised. The mutant generator should have inserted a
leading semicolon. The case is excluded. S3 includes it with its frozen label.

The shadowed mutant (14) was checked for the same defect. Its inserted line starts with `const`. A line break before
`let` lets ASI insert a semicolon, so that mutant is well formed.

### Case 15: what "the same cache" means (reassigned cache), revised

```js
cache = new WeakMap();          // before func
let ret = func(arg);
cache.set(arg, ret);            // the current binding
return ret;
```

A miss rebinds `cache` to a new WeakMap before it calls `func`. It then stores into the binding's current value, which
is the collection the next call consults, and returns the same value. If a reentrant call rebinds `cache` during
`func`, the outer `set` targets the latest binding. Earlier entries are lost, which is eviction, and the question does
not forbid it. A hit runs `has` and then `get` on the current binding, with no caller code between them.

Both packets defined "same cache" as the collection later calls consult. The frozen label used the instance the miss
probed (S1), which is a stricter reading than the packet stated. Under R3 the property holds, and the adjudicated
label is **supported**.

The analyzer contradicted this case, so under the primary labels it makes an **incorrect conclusion**. This is the
most important new finding. See [below](#1-a-false-contradiction-from-a-store-on-an-unresolved-receiver).

### Cases 3 and 17: supplied caches

The reviewer gave a counterexample for case 3 only for a supplied cache, and agreed that the default `Map` works. That
is the frozen condition. In case 17 there is no default. Every guarantee depends on caller-supplied `has`, `get` and
`set`, which is a behavioural condition, so the answer is "not supported".

## Rescoring

The script reproduced the frozen totals exactly before it scored anything else.

| Configuration | Label set | Cases | Correct complete | Correct abstention | Missed | Incorrect |
| --- | --- | ---: | ---: | ---: | ---: | ---: |
| A, B (both packs), C baseline | frozen | 17 | 0 | 12 | 5 | 0 |
| C, Co acquired | frozen | 17 | 4 | 11 | 2 | 0 |
| A, B (both packs), C baseline | **adjudicated** | 15 | 0 | 9 | 6 | 0 |
| C, Co acquired | **adjudicated** | 15 | 4 | 8 | 2 | **1** |

Under the adjudicated labels, arms C and Co with the acquired pack score:

- **Correct complete:** cases 1, 2, 3 and 10
- **Missed:** cases 4 and 5
- **Incorrect:** case 15
- **Correct abstention:** the other eight

The other arms now miss six positives, because case 15 becomes a positive.

Sensitivities, each applied alone to the adjudicated set:

| Sensitivity | Change | C, Co acquired (cc / ca / missed / incorrect) | Other arms |
| --- | --- | --- | --- |
| S1 · probed instance | 15 → not supported | 4 / 9 / 2 / 0 | 0 / 10 / 5 / 0 |
| S2 · membership hit | 2 and 4 → not supported | 3 / 9 / 1 / **2** | 0 / 11 / 4 / 0 |
| S3 · include 8 and 12 | 17 cases | 4 / 10 / 2 / 1 | 0 / 11 / 6 / 0 |
| S4 · logical stored value | 7 stays not supported | 4 / 8 / 2 / 1 | 0 / 9 / 6 / 0 |

Notes:

- **S4 changes no label.** A `maxAge` function that returns 0 makes `sindresorhus/memoize` return without storing,
  even under the logical reading.
- **Under S1, case 15 scores as correct, but for the wrong reason.** The analyzer did not see a store to another
  instance. It saw no store at all. See finding 1.
- **Case 16's contradiction is also correct.** Its frozen note did not mark a contradiction as expected, so it scores
  as a correct abstention. This is unchanged in every set.

## New findings

### 1. A false contradiction from a store on an unresolved receiver

This is a soundness issue in the interpreter, and it is not fixed here. In case 15, `cache` is a captured cell that
the closure reassigns. Before the opaque call `func(arg)`, the interpreter conservatively havocs every reassigned
persistent cell ([`ir-interpreter.ts`](../core/ir-interpreter.ts), the `opaque` helper). After the call, `cache.set`
therefore runs on an unknown receiver ("cache after an opaque call"). It is treated as an opaque call, and it records
neither a store nor a may-store.

The stored-value-reuse obligation then finds a completing miss path with `returns` and no `storesAfter` or
`mayStoreAfter`. It treats that path as a counterexample
([`conceptual-reasoning.ts`](../core/conceptual-reasoning.ts), the final `else` of the obligation loop). The result is
a definite contradiction from absence of evidence.

The sound outcome is `unknown`, with a may-store on the unresolved receiver. A precise outcome needs more information:
that the cell always holds a WeakMap from the line 11 allocation site, and that the store targets the binding the next
call reads. This is a closed-world assumption in the obligation, not a defect of the Hermes frontend. It applies to
any method call whose receiver the interpreter cannot resolve after a miss. Changing it would change holdout verdicts,
so it is deferred to Checkpoint 5 and must be evaluated on new cases.

### 2. The analyzer's claims depend on readings they do not state

Its `hit` is the operational branch (R1). Its stores are physical (R2). Its `storesAfter` requires the store to target
the instance the miss probed (S1, which is stricter than R3). None of these readings is written into the concept, the
verdict or the evidence. Under S2, the `memoize3` support becomes an incorrect conclusion. A claim without its reading
is therefore not checkable.

### 3. Two frozen labels were wrong

- **Case 4** missed coercion through ToPropertyKey.
- **Case 15** used a stricter identity reading than the packet stated.

Both errors were in the implementer's labels, which were frozen before any adapter code. Neither error was introduced
to favour the analyzer: the analyzer missed case 4 and contradicted case 15.

### 4. Two cases were unsound as test cases

- **Case 8 asks an inapplicable question.** The entry has no producer, so its negative label tests nothing.
- **Case 12 is a defective mutant.** A missing semicolon turns the leak into a call on a WeakMap instance.

Future mutant generators must check that the emitted program can complete normally. Upstream selection must check
that the entry has a producer.

### 5. The question was under-specified

The question did not define:

- hit and miss
- stored value versus logical value
- instance versus binding identity
- which conditions count as "conditional"
- calls that bypass the cache

The reviewer independently identified four of these five readings.

## Is the central hypothesis still supported?

The Checkpoint 4 question was whether compiler infrastructure lets the frozen reasoning engine reach upstream
conclusions it could not reach from source lowering. **It remains supported, in a weaker form.**

- **Still supported:**
  - Only Hermes IR with acquired contracts reached any conclusion, under every label set and sensitivity (4 correct
    complete conclusions against 0, with 3 under S2).
  - The `memoize3` conclusion stands under the question as written and the operational hit reading.
- **No longer supported: "no incorrect conclusions".** The primary adjudicated labels show one incorrect
  contradiction (case 15). Under the membership reading there are two. The earlier statement "no incorrect
  conclusions and no unsupported assertions" held only under the frozen labels.
- **The evidence is still weak.** There are 15 scored cases and 5 positives. One AI reviewer and the implementer
  adjudicated. The analyzer's readings are implicit. The improvement over source lowering is qualitative, not a
  measured rate.

## Proposed Checkpoint 5 direction (not started)

Nothing below is implemented. The holdout labels, the analyzer and the frozen results stay as they are.

1. **Make claims carry their semantics.** Each stored-value-reuse claim would state its hit reading (operational or
   membership), its value reading (physical) and its identity reading (probed instance or current binding). Concept
   rules would be defined per reading. A claim must never rely on a reading that is not stated.
2. **Remove closed-world contradictions.** A method call on an unresolved receiver after a miss should produce a
   may-store or a coverage gap, never silent absence. Contradiction should need positive evidence, such as a
   completing return with no write of any kind or a write to a proven-different location. Measure the effect on new
   cases written for this purpose, not on `ir-transfer-1`.
3. **Binding-level identity.** Track the allocation site and binding of a reassigned cell, so that "the collection the
   next call reads" can be proven. This is the R3 reading.
4. **Coercion as a stated condition.** Report "argument is a primitive" as a discovered, caller-checkable condition
   where ToPropertyKey or ToPrimitive could run caller code, instead of abstaining.
5. **Validate the benchmark itself.**
   - Write the question with its readings defined in advance.
   - Check that mutants complete normally, from emitted text and without executing them.
   - Check that every entry has a producer.
   - Freeze a new split chosen by someone other than the implementer.
   - Have the labels reviewed by at least one human expert before scoring, and keep AI review as a separate, labelled signal.
6. **Carry over the Checkpoint 4 bottlenecks:** loop widening (swr), `call` and `apply` contracts, and cross-module
   summaries. These come after items 1–5, because a larger analyzer without stated readings would add claims that
   cannot be checked.

Human expert review of `ir-transfer-1` under both label sets should come before item 2 is evaluated.
