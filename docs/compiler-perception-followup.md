# Checkpoint 4 follow-up: review, derivation, correctness and deployment

This is the work between [Checkpoint 4](compiler-perception.md) and Checkpoint 5. The frozen holdout result in
[`holdout-results.jsonl`](../eval/research/checkpoint-4/holdout-results.jsonl) is unchanged and remains the
scored result. Every later run listed here is either a regression check or a frontend comparison. None was used to choose labels or tune the analyzer.

## 1. Independent label review

[`eval/research/checkpoint-4/review/`](../eval/research/checkpoint-4/review/) contains:

| File | Content | SHA-256 |
| --- | --- | --- |
| `review-packet.md` | The question, assumptions, the three possible expected conclusions, grading instructions, and the 17 cases. Each case has its source (permalink, commit, licence, hash), entry, expected conclusion, condition and rationale. Mutants are shown as an exact diff and the mutated region. | `2a27abab…aa765bac` |
| `review-form.csv` | One row per case: decision (agree, disagree, ambiguous), proposed label, condition comment, and reason or counterexample | `65d102fd…a75b178` |

[`eval/review-packet.ts`](../eval/review-packet.ts) generates the packet blind.

- It reads only the frozen manifest and the hash-checked sources. It never reads analyzer output.
- Rationale sentences that predict analyzer behaviour, such as "abstaining is a missed answerable question", are
  removed. The manifest itself is unchanged.
- Files of 5 KB or less are quoted in full. For `sindresorhus/memoize` (12.5 KB), the packet quotes the imports and
  every top-level declaration the entry transitively names, and links the full file.
- The packet asks the reviewer not to open the results, `EVALUATION.md` or this page until the form is returned.

A second, fully blind packet is in [`independent-review/`](../eval/research/checkpoint-4/independent-review/). Use it
when the reviewer should answer the questions rather than grade the labels.

| File | Content | SHA-256 |
| --- | --- | --- |
| `independent-review-packet.md` | The question, assumptions, answer rubric (yes, conditional with the narrowest condition, no with a counterexample and "violated" or "not guaranteed", ambiguous), pinned sources, and mutant diffs | `15976999…a7c7a51b3d4d4` |
| `independent-review-form.csv` | Case number, answer, condition, violated or not guaranteed, counterexample or reasoning, confidence | `3b2490cf…66b6bcf52b` |

The blind packet omits expected labels, conditions, author rationales, analyzer output and any suspected label
problem. Cases are numbered only (1–9 upstream, 10–17 variants), because mutant identifiers such as `wrong-key` would
hint at the answer. The numbers follow manifest order (`cases`, then `mutants`), so answers map back to the frozen
labels after the review. Both packets come from the same generator (`node eval/review-packet.ts [--blind]`), and the
label-review packet still regenerates byte-for-byte.

The labels stay frozen until the review is returned. Disagreements will be recorded beside the original labels, and
the holdout will be rescored under both label sets. The original score will not be replaced.

**Update.** The blind review has been returned. It is AI-assisted, not a human expert review. It has been reconciled
in [Checkpoint 4 reconciliation](checkpoint-4-reconciliation.md):

- Two frozen labels were revised: emotion `memoize` is now conditional, and the reassigned-cache mutant is now supported.
- Two cases were excluded: the inapplicable tailwind LRU and the defective escape mutant.
- The rescore found one incorrect contradiction from the Hermes arms under the adjudicated labels.

## 2. Why correct-abstention and missed counts differ between configurations

The 17 cases contain 5 positives (4 supported and 1 conditional) and 12 negatives (4 upstream negatives and 8 mutants).

| Configuration | Correct complete | Correct abstention | Missed | Incorrect |
| --- | ---: | ---: | ---: | ---: |
| A, B (either pack), C with baseline pack | 0 | 12 | 5 | 0 |
| C or Co with acquired pack | 4 | 11 | 2 | 0 |

- **Missed (5 → 2).** Without both the IR frontend and the acquired presence contracts, no arm reaches a supported
  verdict, so all five positives are missed. With both, three positives become correct complete conclusions:
  - emotion `weakMemoize`
  - graphql-js `memoize3`
  - `memoize1`, under its discovered "cache argument is undefined" condition

  The two that remain missed:
  - **emotion `memoize`** uses a null-prototype dictionary. No contract covers it.
  - **swr `stableHash`** reaches its contract sites, but its loop exceeds the two-iteration bound.
- **Correct abstention (12 → 11).** For the 12 negatives, any outcome other than support is correct. One negative,
  `emotion-weak-conditional-store`, was frozen with the note that contradiction is the complete answer. Only arms that
  can derive its facts contradict it, which moves it from correct abstention to correct complete. The other 11 negatives
  stay as abstentions or as `unknown`, which counts as an abstention.
- **Arithmetic.** 4 correct complete conclusions are 3 positives plus 1 contradicted negative, and 11 + 1 = 12 negatives.

## 3. Derivation of the graphql-js `memoize3` conclusion

Source: [`graphql/graphql-js` `src/jsutils/memoize3.ts`](https://github.com/graphql/graphql-js/blob/a4bf9ebf52062ddae62000b7497c71ae5fc004ff/src/jsutils/memoize3.ts)
(MIT), SHA-256 `fde552a5…cf9439f1` at commit `a4bf9ebf`. The full machine-readable trace is
[`memoize3-derivation.json`](../eval/research/checkpoint-4/memoize3-derivation.json), produced by
[`eval/derivation-trace.ts`](../eval/derivation-trace.ts) from the frozen implementation.

```ts
14  return function memoized(a1, a2, a3) {
15    cache0 ??= new WeakMap();
17    let cache1 = cache0.get(a1);
18    if (cache1 === undefined) {
19      cache1 = new WeakMap();
20      cache0.set(a1, cache1);
    }
23    let cache2 = cache1.get(a2);
24    if (cache2 === undefined) {
25      cache2 = new WeakMap();
26      cache1.set(a2, cache2);
    }
29    let fnResult = cache2.get(a3);
30    if (fnResult === undefined) {
31      fnResult = fn(a1, a2, a3);
32      cache2.set(a3, fnResult);
    }
34    return fnResult;
```

**Compiler-derived facts.** TypeScript lowers the file to CommonJS ES2022. Hermes `-O0` then supplies:

- **Scopes.** `%VS1` belongs to `memoize3` and holds `fn`, `cache0` and `memoized`. `%VS2` belongs to `memoized` and
  holds `a1`, `a2`, `a3`, `cache1`, `cache2` and `fnResult`. `memoized` is a `CreateFunctionInst` over `%VS1`, so
  `cache0` and `fn` are captured cells and the rest are activation locals.
- **Line 15.** `??=` becomes `LoadFrameInst [%VS1.cache0]`, `BinaryEqualInst … null`, and a branch to a
  construct call followed by `StoreFrameInst [%VS1.cache0]`.
- **Receiver-explicit calls.** Each `cacheN.get(k)` and `cacheN.set(k, v)` is a `LoadPropertyInst` of `"get"` or
  `"set"` on the loaded cell, then a `CallInst` whose `this` operand is that same loaded value. The receiver cannot be confused with the key.
- **Control flow.** The tests at lines 18, 24 and 30 are `BinaryStrictlyEqualInst … undefined` branches. A single `ReturnInst` loads `fnResult` at line 34.
- **Translation.** All 63 operations of `memoized` were translated, none unsupported. Every cited site maps back
  through the source map to the original line shown.

**Facts Sembrel derived independently.** These come from the frontend-independent interpreter in normal-return scope.

1. **Allocation identities.** `alloc:15` (cache0), `alloc:19` (cache1) and `alloc:25` (cache2), all `WeakMap`.
2. **Escape and contents pre-pass.**
   - None of the three sites escapes.
   - Each is used only as a `get`/`set` receiver, or as a stored value inside the collection one level up.
   - Collections from `alloc:15` contain only `alloc:19` objects, and those contain only `alloc:25` objects.
   - The only writer of `cache0` is line 15 itself.
3. **History.**
   - Autonomous inquiry calls `memoize3`, receives the `memoized` closure, and then inquires `memoized` with symbolic
     `a1`, `a2` and `a3`, after earlier calls.
   - `cache0` is therefore either `undefined` (first call) or the history summary of `alloc:15`.
   - Lookups on earlier collections return a per-lookup summary of the inner site (see section 4).
4. **Paths.**
   - There are 14 paths: 5 complete normally and 9 throw.
   - The 9 throws are `WeakMap.prototype.set` TypeErrors for keys that may not be objects. They are excluded by the question's normal-return scope.
   - The normal paths are 0, 4, 8, 11 and 13. Path 13 hits at all three levels. The others miss at the third level after hitting or missing earlier.

**Acquired contracts applied.** These are from ECMA-262 `84b38ad8`, acquired in Checkpoint 1. There were 12
applications, at lines 17, 20, 23, 26, 29 and 32.

| Method | Clause | Algorithm SHA-256 | Effect | Invalid key |
| --- | --- | --- | --- | --- |
| `WeakMap.prototype.get` | `sec-weakmap.prototype.get` | `994ebf81…c470` | read-key | returns `undefined` |
| `WeakMap.prototype.set` | `sec-weakmap.prototype.set` | `19a294c2…2297` | write-key | throws `TypeError` |

**Proof obligations.** The `stored-value-reuse` rule (version 1, frozen) binds `probe = 2`, `resource = alloc:25` and `key = a3`.

- **Witness.** Path 13 has `lookup(2, alloc:25, a3)` at line 29, `hit(2)` at line 30, `returns(stored:2)` at line 34, and `complete`.
- **Obligation.** For every completing path where probe 2 misses, the rule requires `storesAfter(2, alloc:25, a3, produced)` and
  `returns(produced)`. It must not find `mayStoreAfter` without them.
  - Discharged on paths 0, 4, 8 and 11.
  - The store at line 32 goes to the same heap instance that line 29 probed, with the same key value `a3`.
  - The stored value is the result of the line 31 call, and line 34 returns it.
  - No later or interfering write to a possibly aliased collection exists.
  - The evidence on each obligation is lines 29 or 30, 32 and 34, with the cited clause on each contract site.
- **Why probes 0 and 1 produce no finding.** Their stored values, the inner caches, are never returned, so the rule's witness does not match them.
  This is the label's rationale: the reuse is the innermost `cache2.get(a3)`.

**Assumptions the verdict depends on.** These are recorded with the result.

- Built-in integrity: `WeakMap` and its methods are not replaced.
- Module initialization completes before the entry is called. Imported bindings are opaque.
- Earlier calls may have populated persistent collections.
- Opaque calls, here `fn`, may throw, reenter or mutate escaped state. Nothing reachable from `fn` can reach the three caches, because none escapes.

## 4. Correctness fixes found while preparing the derivation

Both fixes were found on **authored** fixtures, not on holdout cases. After each fix, the frozen holdout was rerun
only as a regression check. All 17 × 7 scores and every verdict were identical
([`regression/`](../eval/research/checkpoint-4/regression/)). The development and diagnostic outputs were identical
apart from timings.

1. **Summary-object conflation (soundness).**
   - Previously, all objects retrieved from collections of one allocation site shared one heap reference per path.
   - In an authored fixture, two inner caches came from the same `new WeakMap()` site: `inner = outer.get(a)` and
     `wrong = outer.get(other)`. The miss stored into `wrong`, yet reuse of `inner` was reported **supported**. That support was unsound.
   - The interpreter now gives each retrieval its own reference and pairs a store with a lookup only through the same reference (must-alias).
   - Distinct references of the same site, or a fresh allocation and a summary, are treated as possibly the same
     instance (may-alias) for interference and for writes earlier on the path.
   - The fixture is now contradicted. A positive control that stores into `inner` is still supported. Both are
     committed regression tests: `retrieved-alias` and `retrieved-inner`.
   - The memoize3 conclusion was never affected, because its probe and store use the same value.
2. **Unmapped positions (attribution).**
   - 14–39 sites per holdout file, mostly the CommonJS preamble TypeScript adds, have no original position.
   - The adapter used to cite the lowered JavaScript line for them as if it were original source.
   - Such instructions now carry no site and cannot be cited.
   - No cited evidence changed. Only module-preamble sites disappeared from the trace.

## 5. Hermes deployment feasibility

| Concern | Finding | Evidence |
| --- | --- | --- |
| Licence | MIT (facebook/hermes). The npm package redistributes ICU and MSVC runtime DLLs on Windows, each under its own licence. | `gh api repos/facebook/hermes/license` and the tarball listing |
| Distribution | `hermes-compiler` on npm ships `linux64-bin`, `osx-bin` and `win64-bin` in one tarball. Releases follow React Native trains, 109 versions to date. `-version` reports "Hermes release version: 1.0.0" for both tested builds, so the npm version and tarball hash must be the pin. | `hermes-compiler@250829098.0.19` and `@260318099.0.8` |
| Text IR stability | Between the pinned build and `260318099.0.8`, 43 of 46 dumps (23 inputs at `-O0` and `-O`) were byte-identical. 95 of 12,242 lines changed, in `sindresorhus/memoize` and `thi-ng` `memoize1`. One opcode, `ResolveScopeInst`, disappeared from those dumps. Holdout and diagnostic outcomes were identical under both builds. | [`followup/hermes-ir-text-stability.json`](../eval/research/checkpoint-4/followup/hermes-ir-text-stability.json), [`followup/`](../eval/research/checkpoint-4/followup/) runs |
| IR contract | There is no structured or stable IR export. The text format is internal and documented only in `doc/IR.md`. The adapter must stay version-pinned. Unknown instructions become explicit `unsupported` gaps rather than silent omissions, which held across the version change. | [`hermes-ir.ts`](../eval/frontends/hermes-ir.ts) |
| Source mapping | Only `-dump-source-location` on the lowered JavaScript is available. Positions return through the TypeScript source map. Unmapped sites are now dropped (section 4). Columns are approximate after lowering; lines matched the quoted source for every cited site in the memoize3 trace. | memoize3 trace |
| Module mode | `-commonjs` crashes (exit 139) on Windows, and ESM requires module mode, so TypeScript lowers every file to CommonJS first. That keeps TypeScript as a second trusted frontend dependency. | Checkpoint 4 |
| Isolation | Fixed arguments, a private temporary directory, an empty environment, a timeout and an output cap. The analyzed code is compiled, never run. Hermes is a native C++ parser of untrusted input that has crashed on one mode, so a product lane must run it as a disposable, low-privilege subprocess and treat a crash as a gap. Linux could add seccomp or a container; Windows has no equivalent here without a job object or AppContainer, which is not implemented. | [`hermes-ir.ts`](../eval/frontends/hermes-ir.ts) |
| Windows and Linux | Windows: measured. Linux: the binary ships, but it was not run in this investigation. Running it needs a hosted job, which was not part of the authorized JSIR probe. | |
| Cost | Cold compile per holdout file took 57–113 ms, including about 50 ms of process start. The cold adapter path, including TypeScript lowering and parsing, took 69–181 ms. Inquiry took 0.5–59 ms. IR text is 6.1× the source size. `hermesc` has no server or batch-of-files mode, so each file is one spawn. | `cost` rows; the second build's spawn median was 93 ms in a run made while other work was active |
| Caching and incremental | Results depend only on the blob bytes, the compiler pin and the adapter version. A cache keyed by (blob SHA-256, compiler tarball hash, flags, adapter version) makes warm queries pay only the inquiry. Incremental refresh pays one compile per changed file, done lazily at query time or in the existing background analysis queue, never per ordinary query. A translated program is about 6× source size as text; storing it compactly is not yet measured. | |

**Assessment.** Hermes is feasible as an *optional, pinned, sandboxed* perception backend for single-file questions.
It is not feasible as an unconditional product dependency yet, for four reasons:

- the IR is an unversioned internal text format
- `-commonjs` is broken on Windows
- Linux execution is unmeasured
- a native parser of untrusted input needs OS-level isolation that is not yet built

All four are engineering conditions, not research unknowns. If adopted, Sembrel must report the frontend and version
with every claim, as the harness does, and remain fully functional without it.

## 6. JSIR comparison

GitHub Actions run `47890336080` built `jsir_gen` from `google/jsir@ece7d59e4450f2d16a3d80abe180eb6aa5cbcbb6`.

- **Runner and tools:** `ubuntu-24.04`, Bazel 8.6.0, public free runner, cold cache.
- **Build:** completed in 1,737 s (about 29 minutes), with 3,090 actions and 26 compiler warnings. Binary SHA-256 `0dbcd58c…68a1a`.
- **Inputs:** the 21 inputs are 9 authored fixtures, 3 diagnostic files and 9 holdout files. They were the same TypeScript-lowered
  ES2022 files as the local run, with identical `inputs.json`, and every upstream file was hash-checked.
- **Passes:** only static passes ran. `dynconstprop` and `--jsir_analysis` were not used.

| Pass list | Succeeded | Median wall time per file | Max RSS |
| --- | ---: | ---: | ---: |
| `source2ast,ast2jsir` | 21/21 | 466 ms | 38 MiB |
| `source2ast,ast2jsir,movenamedfuncs` | 21/21 | 467 ms | 38 MiB |
| `source2ast,ast2jsir,jsir2ast,ast2source` | 21/21 | 472 ms | 38 MiB |

**Round trip.**

- 12 of 21 printed sources are identical to the input, ignoring whitespace.
- In the three others I inspected, the differences were printer choices only: parentheses around a single arrow parameter, grouping parentheses, and import spacing.

**What the IR is.** The dump is `jshir`, JSIR's high-level dialect. It mirrors the Babel AST:

- `jshir.if_statement` and `jshir.block_statement` are nested regions, not a basic-block CFG.
- Default parameters stay `assignment_pattern_ref`, and rest parameters stay `rest_element_ref`.
- A method call is `call_expression` over a `member_expression`, so the receiver is implicit as in the source.
- Identifier uses are `jsir.identifier` with a name and no binding reference.
- Declaration identifiers carry line and column. Operations carry no MLIR location in the dumped form (0 `loc(` entries).
- `movenamedfuncs` changed 5 of 21 dumps. It moves named function declarations to the top of their scope, but `var`
  bindings stay where they are.
- MLIR text is the only export, as with Hermes.

**Frontend coverage for the facts the interpreter consumes:**

| Fact | Hermes IR (`-O0`) | JSIR `jshir` (as dumped) |
| --- | --- | --- |
| Binding resolution, shadowing | Explicit scopes and cells | Names only. The consumer must resolve them. |
| Closure environments and captures | `CreateScope`, `CreateFunction` over an environment | Not explicit |
| Hoisting | Resolved by scope construction | Function declarations can be moved (`movenamedfuncs`). `var` is not resolved. |
| Default and rest parameters | Lowered to compares, branches and array construction | Kept as patterns |
| Control flow and completion | Basic-block CFG with `return` and `throw` terminators | Structured regions. The consumer must lower them. |
| Receiver-explicit calls | Explicit `this` operand | Implicit through the member callee |
| Per-operation source position | Yes, through the source map | Declarations only, in this dump |
| Round trip to source | No | Yes |
| Cost per file | About 60 ms compile, about 50 ms of it process start (Windows) | About 470 ms including the QuickJS-hosted Babel parse (Linux runner). The machines differ, so this is not a like-for-like timing. |
| Build | Prebuilt npm binaries for three platforms | Linux only. A 29-minute cold Bazel build compiles LLVM. |
| Licence | MIT | Apache-2.0 |

**Reasoning coverage was not measured for JSIR.** No JSIR-to-semantic-IR adapter was written, so condition D has no
verdicts. That is not evidence that its architecture is inferior. To feed the interpreter, an adapter would have to:

- resolve bindings
- build environments
- lower patterns
- lower structured regions into a CFG

Those are the same responsibilities that stopped the Checkpoint 3 AST lowering. JSIR's design appears to target
source-to-source transformation and dataflow analysis over a faithful AST. That design gives it the round trip and a
lossless structure Hermes lacks. Hermes's design targets execution, which gives it the environment and CFG structure
the interpreter needs.

The comparison therefore supports Hermes as the better *perception* frontend for this question class. JSIR remains a
plausible future frontend if its scope analysis and a lowered dialect are exposed, or if Sembrel ever needs edits that
round-trip to source.

The repository keeps the run summary, inputs manifest, build log tail, help text, and the IR of the authored
fixtures ([`jsir/`](../eval/research/checkpoint-4/jsir/)). Dumps and round-trip outputs of upstream files stay in the
local archive (195 files, `jsir-artifact-SHA256SUMS`) and are not redistributed.
