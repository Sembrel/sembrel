# Project Cognition Phase III · Checkpoint 2

## What failed on the original upstream probes

The product query produced no concept verdict for any of the three cases before this checkpoint. None reached an acquired contract application. An empty verdict list means the relational rule did not get a viable candidate. It does not establish a negative answer.

| Question and relevant entities | Observed reasoning before the change | Root cause and remaining prerequisites |
| --- | --- | --- |
| **memoize** · Can the returned wrapper reuse a stored result and populate on a miss? The factory accepts an optional custom cache, constructs a default Map, returns `memoized`, delegates lookup to `getValidCacheItem`, reads a record's payload, and writes a new record. | Analyzer 5 indexed the factory and linked `getValidCacheItem` and `validateMaxAge`. Calls associated with dynamic keys and timers remain unresolved. The typed pass stopped at the factory signature on line 160 before emitting any facts or calls. No reuse obligation ran. | **Operational lowering and interprocedural composition** come first. The pass cannot enter defaulted/destructured parameters or follow a returned closure. Later requirements include receiver identity across the default-versus-custom cache, projecting the payload, handling expiration, and restricting the claim to cacheable misses. The Map contract is usable only after receiver and argument roles are established. [Pinned source](https://github.com/sindresorhus/memoize/blob/de93da75055d9e3bb1662c5ec17332b202707d61/index.ts#L160) |
| **dset** · Can a write through the traversal alias affect the supplied object? The initial alias is assigned from `obj`; each iteration tests a key, writes a dynamically selected property, and changes the traversal alias. | The typed pass emitted three parameter facts on line 1. No calls were resolved and no property-write fact was emitted. It stopped on the short-circuit expression on line 2, before the alias declaration or loop. No property-write rule match ran. | **Operational lowering and control flow** block even the first reachable assignment. A complete treatment needs the disjunction of incoming key types, effect-aware property access and call, legacy variable lowering, loop state, key guards, and a receiver identity per iteration. No keyed-collection contract is needed to express the first ordinary property assignment attempt. [Pinned source](https://github.com/lukeed/dset/blob/05b1ec0f8cebe3b5d5667285bc7da90f38a7215e/src/index.js) |
| **p-memoize** · Is the clearing entry point a stored-value reuse mechanism? `cacheStore` is a private module WeakMap, written by the producer on line 308 and read with a function key on line 399. | The index linked symbols including `cacheStore`, `sharedCaches` and `isThenable`. The typed pass emitted a parameter fact and rejected the receiver because of the producer's separate reference. The actual method calls remained unresolved. The acquired `WeakMap.get` contract was present but never applied. | **Receiver identity and type grounding** block the first call. Distinguish a known, non-leaking write by another entry point from a reference that can expose the receiver. The key's local callable type supplies a weak-key precondition. After lifting the lookup, the miss stops at an unsupported throw on line 402 and the hit stops at destructuring on line 405. The reuse rule still has no returned cached value and no candidate. [Pinned source](https://github.com/sindresorhus/p-memoize/blob/2822ff68ddecfef0abbddb8b52295f6d2f012fa4/index.ts#L398) |

## Grounding research and design choice

| Technique | What transfers to Sembrel | Boundary |
| --- | --- | --- |
| TypeScript compiler API and Clang | Bind identity to the declaration before interpreting a property name. Keep a flow condition separate from type and location. TypeScript can supply local call signatures. Clang's dataflow examples explicitly propagate conditions and model joins. | A type annotation alone cannot establish the identity of an allocation or the method installed on it. The prototype uses the existing single-file compiler host and loads no project toolchain. [TypeScript compiler API](https://github.com/microsoft/TypeScript/wiki/Using-the-Compiler-API) · [Clang dataflow](https://clang.llvm.org/docs/DataFlowAnalysisIntro.html) |
| CodeQL and Joern | Separate source nodes and their flow to receiver/argument positions. Preserve a graph-level distinction between a lexical reference, a call and a resolved target. | CodeQL's local flow and Joern's CPG overlay are representations. A path or name match does not certify must-alias or an unchanged method. Neither runtime is added. CodeQL CLI terms differ from query library licensing. [CodeQL JS flow](https://codeql.github.com/docs/codeql-language-guides/analyzing-data-flow-in-javascript-and-typescript/) · [CodeQL CLI terms](https://github.com/github/codeql-cli-binaries/blob/main/LICENSE.md) · [Joern CPG](https://cpg.joern.io/) |
| ESMeta and JSAVER | Specify the operation once, then require the appropriate receiver and abstract arguments when projecting a transition. ESMeta's extractor retains versioned algorithms. JSAVER uses an extracted definitional interpreter to perform meta-level analysis. | A specification engine still needs a grounding abstraction. The prototype keeps the narrow acquired contract format and does not require Scala/JDK artifacts. [ESMeta extractor](https://github.com/es-meta/esmeta/blob/v0.8.2/src/main/scala/esmeta/extractor/Extractor.scala) · [JSAVER artifact](https://github.com/kaist-plrg/jsaver) |
| TAJS and WALA | TAJS object labels distinguish singleton from summary objects. WALA instance keys represent abstractions of heap objects separately from pointer keys. This motivates distinguishing a stable allocation from knowledge of its contents. | Sembrel does not infer a whole-program points-to set or treat every allocation site as a unique object. Only a zero-argument private module allocation receives the shared receiver treatment. [TAJS ObjectLabel implementation](https://github.com/cs-au-dk/TAJS/blob/master/src/dk/brics/tajs/lattice/ObjectLabel.java) · [Recency and singleton abstractions](https://doi.org/10.1145/3088515.3088516) · [WALA InstanceKey implementation](https://github.com/wala/WALA/blob/master/core/src/main/java/com/ibm/wala/ipa/callgraph/propagation/InstanceKey.java) |
| MOPSA and Infer | Select an allocation partition and an abstract heap domain independently. Infer's Pulse domain keeps symbolic state, while contract reasoning separates an operation's footprint from the frame. | The current implementation checks a limited receiver footprint. It leaves external contents unconstrained. Loop domains and interprocedural heap summaries would be separate work. [MOPSA domains](https://mopsa.gitlab.io/mopsa-analyzer/user-manual/options/universal.html) · [Infer Pulse implementation](https://github.com/facebook/infer/blob/main/infer/src/pulse/PulseAbductiveDomain.ml) |
| Boomerang | Follow demand-driven alias and value questions only as far as a client needs them. An abstract alias set and a matched call context are distinct. | Reuse this principle locally. Boomerang's JVM dataflow and points-to assumptions do not transfer directly to JavaScript dispatch. [ECOOP paper](https://doi.org/10.4230/LIPIcs.ECOOP.2016.22) · [Implementation](https://github.com/boomerang-analysis/Boomerang) |

Exa located primary methods, OpenAlex resolved Boomerang's publication, Consensus cross-checked the recency-abstraction work, and Firecrawl surfaced public source and data-flow references. Context7 pointed to the versioned TypeScript corpus but surfaced legacy harness examples for the requested checker operations. Those examples were not used to justify the implementation. The external systems are references, with no imported code or new dependency requiring redistribution.

### Receiver-use classification

The previous pass discarded a stable module allocation as soon as another function referenced it. The revised pass examines how the reference is used. A private ESM allocation may retain its identity across entry points when outside references are direct calls to operations present in the acquired profile and their results are discarded. A reference used as an argument, an exported or returned receiver, an overridden method, or direct dynamic scope blocks the proof. The audit also checks how the selected function uses shared receivers. Evidence cites the allocation, qualifying outside use, and selected call separately. On failure it can cite the blocked use and the related escape site. Contents before the selected call remain abstract, because another invocation may already have written them. The existing state relations still require a matching receiver and key, evidence of a prior write when one is claimed, and a proof that the write remains valid along the analyzed path.

Under the existing parameter type contract, a resolved callable type supplies evidence of a weakly held object key. This uses local compiler call signatures rather than alias names or method spelling. No API or concept rule was added. The read-time semantic version is 3 and per-file Analyzer 5 payloads are unchanged.

## Oracle interventions

The evaluator-only fixtures add typed facts at the exact point the grounding pass ran out of evidence. They carry hypothetical scopes and never reach product queries.

- **memoize.** Supplying the wrapper's hit and returned payload produced an open coverage obligation. Supplying a complete cacheable miss at the same key discharged it. Adding the real early-return branch where caching is disabled produced a counterexample to the universal miss obligation. This exposes a downstream abstraction issue as well as the initial lowering gap. “Can populate” and “always populates on every miss” need different proof scopes.
- **dset.** Supplying a feasible first-iteration write attempt, with the traversal alias equal to the parameter, matched the existing property-write rule. It does not establish a write beyond the initial alias or guarantee successful runtime mutation.
- **p-memoize.** Supplying only the WeakMap lookup still yielded no candidate for reuse. With no oracle, the combined system now applies that contract at line 399, emits hit/miss facts and stops at lines 402 and 405. Resolving one operation improves the trace without answering the original mechanism question.

## Frozen transfer check

Three public implementations were selected by source family before the receiver-use change. Webpack represents a nested WeakMap merge cache, Vue a provided proxy-map receiver, and Reselect a cache behind a returned closure. The question is intentionally narrower than mechanism recognition. A success requires applying a normal lookup contract at the designated source line. The files, commits, SHA-256 digests, symbols and target lines are fixed in the [manifest](../eval/cognition-grounding-transfer.json). The code is upstream-authored, while selection and scoring are locally authored.

| Entry | Baseline | Acquisition only | Grounding only | Combined | First blocker |
| --- | --- | --- | --- | --- | --- |
| webpack `cachedCleverMerge` | Open | Open | Open | Open | Assigned arrow body has no compatible entry lowering |
| Vue `createReactiveObject` | Open | Open | Open | Open | Initial control flow at line 269 stops before the parameter receiver lookup |
| Reselect `weakMapMemoize` | Open | Open | Open | Open | Defaulted entry and returned closure are outside the supported scope |

The new mechanism recovered one real contract application in the diagnostic corpus. It produced zero new target applications on the frozen transfer set and no autonomous concept verdict on any diagnostic. The four arms share a single interpreter with independent legacy/improved grounding and baseline/acquired packs. They are controlled ablations. The original Phase II and Phase III checkpoints remain available separately.

## Reproduction

The runner verifies the exact transfer bytes with SHA-256, computes Git blob identities, and reads the three original sources from their pinned bare repositories. Its JSONL includes full typed facts, assumptions, contract citations, blocked bindings and verdicts. The hypothetical facts and verdicts are in a separate `oracleOnly` field.

```powershell
$scratch = Join-Path $env:TEMP 'sembrel-grounding-transfer'
New-Item -ItemType Directory -Force $scratch | Out-Null
Get-Content -Raw eval/cognition-grounding-transfer.json | ConvertFrom-Json | ForEach-Object {
    $url = "https://raw.githubusercontent.com/$($_.repository)/$($_.commit)/$($_.path)"
    Invoke-WebRequest -UseBasicParsing -Uri $url -OutFile (Join-Path $scratch $_.file)
}
node eval/cognition-grounding.ts --corpus PUBLIC_BARE_CORPUS --transfer $scratch
```

A next checkpoint should lower callable bodies and their captured/default arguments explicitly, and compare conditional and universal mechanism queries separately. A broader heap domain would still be needed for the dset traversal. None of those expansions requires adding more named API recognizers.
