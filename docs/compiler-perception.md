# Compiler-assisted semantic perception (Checkpoint 4)

Research record for Project Cognition, Phase III, Checkpoint 4. The question is whether existing compiler and
static-analysis infrastructure can perceive JavaScript semantics well enough that Sembrel's frozen reasoning engine
reaches upstream conclusions it could not reach from source lowering. Everything here is evaluator-only. The product
query path, the concept rules, `analyzerVersion` and `extractorVersion` are unchanged.

## Conditions

| Condition | Frontend | Reasoning |
| --- | --- | --- |
| A | Checkpoint 3 source evaluator, generic scenario (three unknown arguments, earlier calls) | frozen `interpretConcepts` |
| B | TypeScript 5.9.3 `transpileModule` to ES5/CommonJS, then the Checkpoint 3 evaluator | frozen |
| C | Hermes `-O0` IR → [frontend-independent IR](../core/semantic-ir.ts) → [path-sensitive interpreter](../core/ir-interpreter.ts) | frozen |
| Co | Hermes `-O` IR, same adapter and interpreter | frozen |
| D | JSIR at `google/jsir@ece7d59e` | not run locally; see [JSIR](#jsir) |
| E | C plus Jelly 0.13.0 candidate call edges | candidate relationships only |

Each of A, B and C runs with the reviewed baseline pack and with the pack acquired from ECMA-262 at
`84b38ad8` (Checkpoint 1). The reasoning engine, the contract format and the concept rules were frozen for the whole checkpoint.

## Frontends

### Hermes

`hermes-compiler@250829098.0.19` (npm tarball SHA-256 `839af099…280e`, Windows binary SHA-256 `eb0a9422…fe02`), IR
semantics from `facebook/hermes` `doc/IR.md` at `06df7c8c`. The adapter is [`eval/frontends/hermes-ir.ts`](../eval/frontends/hermes-ir.ts).

- **Export.** Hermes has no structured IR export. `-dump-ast` emits JSON, but only for the AST. The adapter parses
  `-dump-ir -dump-source-location=both` text, keeps each instruction's native text and source position, and reports
  every untranslated instruction as `unsupported` rather than dropping it.
- **Invocation.** It uses a fixed argument list, a private temporary directory, an empty environment, a 20 s timeout
  and an 8 MB output cap. The analyzed program is never executed. Hermes only compiles it.
- **`-commonjs` crashes** (exit 139) on Windows for every input tried. TypeScript therefore lowers each file to
  CommonJS ES2022 with a source map, and Hermes compiles it in script mode. Positions are mapped back through the source map.
- **What the IR supplies.**
  - Explicit `CreateScope`/`ResolveScope` environments with named cells. This resolves captures, shadowing and `var`/function hoisting.
  - `CreateFunction` with its captured environment.
  - `LoadParam`, and the `arguments` and rest-argument array construction.
  - Argument defaults lowered to explicit `undefined` compares and branches.
  - Property `get`/`put`, calls with an explicit receiver, construction, compares, coercions and `phi`.
  - A CFG with `return`/`throw` terminators.
  - Stable per-function identities, plus line and column for each instruction.
- **`-O0` against `-O`.**
  - What `-O` changes:
    - It removes unused cells and promotes locals to SSA values.
    - It inlines object-literal properties.
    - It emits `TypeOfIsInst` and `FAddInst`.
    - It gives closures that capture nothing an `empty` environment.
    - It inserts `BranchIfBuiltinInst [HermesBuiltin.functionPrototypeCall]`, which speculatively specializes `.call` when the callee is the built-in.
  - The adapter models that branch as an unknown test after a `coerce` and makes no assumption about which path is taken.
  - Every development, diagnostic and holdout verdict was identical at both levels. `-O` dumps compiled about 40% faster.
- **Not modelled.**
  - Async and generator functions are flagged as unsupported.
  - Property enumeration (`GetPNames`/`GetNextPName`), `try`, `switch` and `unreachable` become unsupported operations or terminators.
  - Exceptional completion of opaque calls is not enumerated.

### TypeScript and Babel

Condition B normalizes source by lowering it to ES5. That removes rest parameters, default parameters and arrow
functions. It does not make control flow or scopes explicit, and the Checkpoint 3 evaluator rejects the resulting
`for`/`switch` helpers as "control flow outside the semantic model". On the authored memoizer it abstains at line 2, where A
abstained at line 1. Babel 7.28.5, with explicit plugins only and no repository configuration, was compared in
Checkpoint 3 and was not rerun. Neither tool supplies environments, cells or a CFG. Source normalization
changes the syntax the evaluator must handle, but not what it can know.

### JSIR

`google/jsir` at `ece7d59e4450f2d16a3d80abe180eb6aa5cbcbb6` (Apache-2.0, Bazel 8.6.0).

- **Build and parsing.**
  - `jsir_gen` parses through Babel running inside an embedded QuickJS.
  - It lifts the Babel AST to an MLIR dialect (`ast2jsir`) and can lower it back (`jsir2ast`, `ast2source`).
- **Passes.**
  - Static passes include `constprop`, `movenamedfuncs`, `normalizeobjprops` and `dead_code_elimination`.
  - The `dynconstprop` pass executes a prelude. It is excluded.
- **Output.** `--output_type=ir` writes MLIR text. There is no JSON export.
- **Representation.**
  - JSIR is a region-based IR that mirrors the AST, with scopes attached as analysis.
  - It is not a lowered CFG with explicit environments.
- **Build on Windows.** Upstream builds on Linux only. A cold build compiles LLVM from source. Building locally would
  need WSL or Docker, which were not installed.
- **Hosted probe.** [`.github/workflows/jsir-research.yml`](../.github/workflows/jsir-research.yml) is reachable through
  the `jsir-probe` choice of the research-branch `workflow_dispatch`. It builds `jsir_gen` at the pinned revision on
  `ubuntu-24.04`. It runs three static pass lists over the committed fixtures and the twelve pinned public upstream
  files (hash-checked by [`eval/frontends/jsir-inputs.ts`](../eval/frontends/jsir-inputs.ts)), and uploads the dumps,
  timings and RSS.
- **Update after this checkpoint:** the probe ran in run `47890336080`, built successfully, and parsed all 21 inputs.
  See [the follow-up comparison](compiler-perception-followup.md#6-jsir-comparison).
- **Not yet run.** The probe has not been pushed or dispatched, so condition D has **no results**. It awaits authorization.

### Jelly, WALA and TAJS

- **Jelly 0.13.0** (`@cs-au-dk/jelly`, BSD-3-Clause).
  - Installed with `--ignore-scripts` and run statically, with `-b src -j cg.json -i 60`.
  - `--approx` and `--dynamic` are excluded because both execute code.
  - It was run on five RxJS files at `e5351d02`.
  - It took 165 ms of analysis, 2.0 s of process wall time and 40 MiB.
  - It reported five unresolved imports and 20 analysis errors.
  - It produced the two cross-module edges the IR could not:
    - `lift.ts:24` `init(liftedSource, this)` → the `operate` callback in `map.ts:48`
    - `OperatorSubscriber.ts:70` → the value callback in `map.ts:54`

  Jelly is not guaranteed to be sound, so these are recorded as **candidate** edges
  ([`jelly-rxjs.json`](../eval/research/checkpoint-4/jelly-rxjs.json)). No verdict uses them as established call targets.
- **WALA** (JS front end through Rhino or J2V8) and **TAJS** (abstract interpretation with a modelled DOM and
  built-ins) were reviewed from their documentation and not run. Each would need a JVM toolchain. TAJS targets
  whole-program soundness for ES5 and rejects much modern syntax. WALA's JavaScript call graphs are similarly
  approximate in the presence of `call`/`apply` and reflective property access. Neither removes the bottleneck below.

## Interface and interpreter

[`core/semantic-ir.ts`](../core/semantic-ir.ts) is the frontend-independent interface. It covers:

- environments, cells, slots, closures, globals, rest arrays
- `get`/`put`, `call`/`construct`, compares, coercions that may reenter user code, and `phi`
- `jump`/`branch`/`return`/`throw`
- an explicit `unsupported` operation

Every instruction carries its source site and native text. `validateProgram` checks the structure.

[`core/ir-interpreter.ts`](../core/ir-interpreter.ts) interprets that interface path-sensitively.

- **Values and knowledge.** It tracks symbolic values, a knowledge lattice (undefined, nullish, truthy, object), allocation-site collection identities, and summary objects for history from earlier calls.
- **Pre-pass.** A flow-insensitive pre-pass computes escape, writable sites, contents and reassigned cells.
- **Contracts.** It applies pack contracts at the `has`/`get`/`set` calls whose receiver is a non-escaped, unmodified, built-in collection.
- **Invalidation.** Opaque calls invalidate (havoc) reassigned cells, and possible reentrancy downgrades stores.
- **Output.** It emits the same `Fact` relations as Checkpoint 3 to the frozen concept rules.
- **Recorded assumptions** (`irAssumptions`): built-in integrity, no enumeration of exceptional completion of opaque calls, and verdicts in normal-return scope.

## Autonomous inquiry

Given only a user-supplied question and an entry name, inquiry proceeds without evaluator-supplied scenarios.

1. It runs module initialization.
2. It calls the entry with symbolic arguments.
3. It inquires each returned callable under a history of earlier calls.
4. It also runs bounded speculative "if invoked" inquiries into escaped closures (two levels, at most six).

Path conditions it discovers itself, such as "argument 2 is undefined", travel with every verdict. Speculative inquiries are labelled and excluded from scoring.

## Results

### Development (authored memoizer)

Only C-acquired and Co-acquired derive reuse. They derive it under conditions they discovered themselves: options
undefined, or `options.cache` undefined. They make no claim when a cache is supplied, and nothing is supported with the baseline pack.

- A abstains with "initializer applicability unresolved".
- B abstains on ES5 control flow.

The nine adversarial fixtures in [`tests/ir-interpreter.test.ts`](../tests/ir-interpreter.test.ts) behave as Checkpoint 3 intended:

| Fixtures | Outcome |
| --- | --- |
| escape, override, alias-returned, shadowed | no applications |
| reassigned capture, wrong key | no support |
| conditional store | contradicted |
| explicit throw | support survives as an exceptional exit |

### Diagnostics (redux, RxJS, d3-scale)

These were the Checkpoint 3 holdouts and are now diagnostic cases, open to inspection.

| | A | B | C / Co | E |
| --- | :-: | :-: | :-: | :-: |
| Target line reached | 0/3 | 0/3 | 3/3 | — |
| Behavioral answer | 0/3 | 0/3 | 0/3 | 0/3 |

- **redux** (rest arguments). The IR establishes the full chain: the returned wrapper calls captured argument 2
  (`dispatch`) with the result of `actionCreator.apply(this, args)`, where `args` is the rest array. The remaining step
  is whether `Function.prototype.apply` invokes the creator with those arguments. The pack has no contract for it.
- **RxJS** (imported callback). The IR reaches the target only speculatively: if the inner callback is invoked, it
  computes `project.call(thisArg, value, index)` and forwards the result to `subscriber.next`. `index` is a captured cell
  written by `index++`, so the interpreter marks it as reassigned. Jelly supplies candidate edges for both invocation
  steps. A conclusion therefore remains conditional on two candidate edges and on a missing `Function.prototype.call` contract.
- **d3-scale** (hoisting). Hermes resolves the hoisted `function scale` and the `unknown` cell. The speculative `scale`
  returns `unknown` on the nullish path. The cell is written only by the `scale.unknown` setter in earlier calls. After
  the `+x` coercion, the interpreter must treat `x` as possibly changed by `valueOf` reentrancy, so it does not assert the nullish path.

### Frozen holdout (`ir-transfer-1`, run once)

Nine upstream memoizers and caches and eight mutants, frozen in
[`eval/cognition-ir-transfer.json`](../eval/cognition-ir-transfer.json) (SHA-256 `c742f0b5…cb643`) before any adapter code was written.

- Labels were authored by the implementer and have not been reviewed externally.
- The question is asked in normal-return scope under built-in integrity.
- The run happened once, after development, and nothing was tuned afterwards.

| Arm | Correct complete | Correct abstention | Missed | Incorrect |
| --- | ---: | ---: | ---: | ---: |
| A · baseline / acquired | 0 / 0 | 12 / 12 | 5 / 5 | 0 / 0 |
| B · baseline / acquired | 0 / 0 | 12 / 12 | 5 / 5 | 0 / 0 |
| C · baseline | 0 | 12 | 5 | 0 |
| **C · acquired** | **4** | **11** | **2** | **0** |
| **Co · acquired** | **4** | **11** | **2** | **0** |

C-acquired and Co-acquired produced:

- **`emotion-js/emotion` `weakMemoize`** (`b882bcba`): supported. It found three contract sites at lines 6, 9 and 12.
- **`graphql/graphql-js` `memoize3`**: supported through three nested WeakMaps, with six contract sites.
- **`thing-memoize1`**: supported only under its own discovered condition, "argument 2 (cache) is undefined". When
  the cache is supplied, it makes no claim (mutant `thing-supplied-cache`: correct abstention).
- **The `conditional-store` mutant**: contradicted.

It made no support claim on any of the four negatives (`memoize-one`, `sindresorhus/memoize`, the Tailwind LRU and
`es-toolkit`), or on the other seven mutants.

Misses:

- **`emotion-memoize`.** The miss was expected when the case was frozen. It uses a null-prototype dictionary, not a
  keyed collection, and no contract covers it.
- **`swr` `stableHash`.** Three contract sites were found, but the verdict stayed `unknown` because "the loop iteration
  bound was reached" (budget `loop: 2`) at line 49.

Unsupported assertions: 0 in every arm. Baseline-pack arms never support anything, so the acquired contracts are
necessary. A and B with acquired contracts also never support anything, so the IR frontend is necessary too.

### Costs (Windows 11, Node 26.13.0, i5-1335U)

| Measure | Value |
| --- | --- |
| Hermes process spawn and compile, median of 12 | 47.6 ms (max 67.9 ms) |
| Compile per holdout file, `-O0` | 59–87 ms (median 67 ms) |
| Compile per holdout file, `-O` | 34–91 ms (median 38 ms) |
| Inquiry per file, C-acquired | 0.6–59 ms (median 2.1 ms) |
| Inquiry per file, Co-acquired | 0.5–8.8 ms (median 1.3 ms) |
| Inquiry per file, A / B | 1.9 / 5.5 ms |
| Peak RSS (harness, all arms) | 229 MiB |
| IR text, if cached | 6.1× source bytes (171 KB for 28 KB of holdout source) |
| Jelly on five RxJS modules | 2.0 s process, 165 ms analysis, 40 MiB |

- **Spawn cost.** `hermesc` has no server or worker mode, so each file costs one process spawn. A product lane would
  compile once per immutable blob and cache the dump or the translated program by blob hash, as the harness does.
- **Refresh and latency.** Incremental refresh would then cost one compile per changed file, and warm queries would pay only the inquiry.
- **Database and offline status.** Nothing was persisted, so database growth was 0. The lane runs offline with no network.

## What this shows

- **Best frontend: Hermes IR at either optimization level.** It was the only frontend that reached target operations
  and produced correct complete conclusions. TypeScript and Babel normalization did not help the source evaluator.
- **What Hermes supplied:**
  - explicit environments and cells, which resolved captures, shadowing and hoisting
  - parameter, default and rest-argument lowering
  - receiver-explicit calls
  - a CFG with completion terminators
  - source positions
- **What Sembrel derived independently:**
  - escape and reassignment analysis
  - collection identity
  - path conditions, which inquiry discovered itself
  - contract application
  - completion scoping
  - the verdicts, from the frozen concept rules
- **Contracts helped. They were necessary.** Without the acquired presence contract, every arm abstains everywhere.
- **Autonomous inquiry improved.** Conditions that Checkpoint 3 needed an evaluator scenario to supply, such as a
  supplied versus a default cache, are now discovered and reported.
- **Transfer was demonstrated on the frozen holdout.** The holdout produced four correct complete conclusions, with no
  incorrect conclusions and no unsupported assertions. The most nontrivial is graphql-js `memoize3`, which reuses
  results through three nested WeakMaps.

  The validation is pre-registered, not independent. The labels were frozen before implementation but authored by
  the same implementer, so they still need human review before they count as independently validated.

## Remaining bottlenecks

1. **Callable built-ins.** `Function.prototype.call` and `apply` have no contracts (redux, RxJS). They are specified
   in ECMA-262, but the acquisition vocabulary covers only keyed collections.
2. **Cross-module invocation.** A single file cannot establish that an imported higher-order function invokes its
   callback (RxJS). Jelly supplies candidates. Turning them into guarantees would need a sound summary of the callee module.
3. **Reentrant coercion** (d3). `+x` on an unknown object may run user code. Without type facts showing a primitive
   input, the interpreter must give up knowledge that reentrant code could invalidate.
4. **Loop summaries** (swr). Two-iteration unrolling is not enough. The interpreter needs a widening loop summary.
5. **JSIR is unmeasured** until the hosted probe is authorized.

## Reproduction

```sh
# Hermes (pinned npm tarball, extracted to a private directory; nothing from it is executed except hermesc)
npm pack hermes-compiler@250829098.0.19   # verify SHA-256 839af099…280e, then extract
node eval/cognition-ir.ts --hermes <hermesc> --spec <spec.html> --set development
node eval/cognition-ir.ts --hermes <hermesc> --spec <spec.html> --set diagnostic --transfer <checkpoint-3 transfer inputs>
node eval/cognition-ir.ts --hermes <hermesc> --spec <spec.html> --set holdout --holdout <frozen sources> --measure
node --test tests/ir-interpreter.test.ts   # uses committed IR dumps; no binary needed
```

The raw outputs and hashes are in [`eval/research/checkpoint-4/`](../eval/research/checkpoint-4/README.md).
