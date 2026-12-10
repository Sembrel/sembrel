# Code intelligence

Sembrel analyses TypeScript and JavaScript source on its own, before any agent or person has added knowledge. It
reconstructs symbols, cross-file relationships, per-function behaviour, entry points, behavioural paths, subsystems,
feature candidates, implementation patterns and candidate invariants. No model, GPU, network access or paid service is
involved, and no repository code is executed.

This is static analysis with stated limits. It does not understand arbitrary software, and nothing it produces is
approved intent or verification.

## Layers

| Layer | What it holds | Where |
|---|---|---|
| Structural | Files, findings, imports, dependency edges | `core/analyze.ts`, the index engine |
| Symbol and behaviour | Declarations, calls, guards, effects, entry points per file | `core/code-analysis.ts` |
| Cross-file resolution | Calls, inheritance and registrations tied to declarations, with a resolution level | `core/intelligence.ts` |
| Synthesis | Subsystems, feature candidates, patterns, candidate invariants, behavioural paths | `core/intelligence-synthesis.ts` |
| Semantic (optional) | Local embeddings and hybrid ranking for concepts | [SEMANTIC.md](../SEMANTIC.md) |
| Acquired | Concepts, requirements, decisions, sessions, verification from people and agents | existing review and delegation workflows |

The layers stay separate. Intrinsic analysis lives in its own `intel_*` tables, never writes concepts, requirements,
relationships or proposals, and has no mutation authority. Semantic similarity is not used to resolve calls.

## What is analysed

Per file (`analyzeSource`, cached by path, blob and `analyzerVersion`):

- Functions, methods, constructors, classes, interfaces, type aliases, enums, variables, object-literal methods,
  import bindings and aliases, exports, re-exports, `export *`, CommonJS `require` and `module.exports`.
- Per function: parameters, async, calls in source order, branches and early exits, and behaviour facts:
  guards, validation, authorization checks, throws, catch (rethrow, fallback, swallow), finally cleanup, retry loops,
  database reads and writes with table names from SQL literals, transaction boundaries, file, network and process
  effects through import-bound Node and library APIs, event emit and listen, `this` and module state assignment.
  Each fact records whether it is conditional (under a branch, loop, handler or callback).
- Parameter propagation: which parameters are passed directly to which callees.
- Entry points: HTTP routes and middleware (Express-style and `route(method, path, handler)` registrations), Next.js
  App Router routes, pages and server actions, Model Context Protocol tools, CLI commands, interactive JSX
  components, and test cases with their assertion counts.

Across files (`refreshIntelligence`): each call site is tied to a declaration through local declarations, import and
export bindings (following re-exports and `tsconfig` path aliases), declared parameter, field and variable types, and
class hierarchies.

### Application boundaries

Discovery records registration evidence as well as a handler when the handler can be resolved. Supported conventions
include VS Code command and event APIs and typed activation exports, Electron IPC, MCP server allocations and tool
registration, listeners on recognizable Node EventEmitter and WebSocket receivers, imported timers and node-cron,
and registration through the imported tsyringe container. Some APIs accept identifiers defined by a local constant.
Typed activation exports indicate a convention. They do not establish which extension manifest loads that module.
Computed labels or missing handlers can remain open. Imports and declared receiver types provide evidence about
source bindings. Providers, handlers and allocations can still be replaced or left unused at runtime.

The inventory covers recognized registrations in the published source revision. Arbitrary wrapper propagation,
dynamic service lookup, event delivery, reflective dispatch, transport activation and framework configurations
require additional evidence. Test registrations are labeled separately in the paginated investigation inventory.
The conventions follow the framework APIs. [VS Code commands](https://code.visualstudio.com/api/extension-guides/command) ·
[VS Code activation](https://code.visualstudio.com/api/references/activation-events) · [Electron IPC](https://github.com/electron/electron/blob/main/docs/api/ipc-main.md) ·
[MCP SDK server](https://ts.sdk.modelcontextprotocol.io/server)

## Resolution levels

Every relationship states how it was established:

| Level | Meaning |
|---|---|
| `resolved` | Followed a declaration, import or export binding to one target. |
| `inferred` | Followed a declared type or class hierarchy to one target. |
| `ambiguous` | Several candidates, for example an interface with two implementing classes. |
| `unresolved` | Decided at run time or outside analysed syntax: computed members, callback parameters, untyped values. |
| `external` | A package or a module outside the index. |

Method calls on untyped parameters and locals are counted per function rather than listed, because there is no
declaration to follow. Sembrel does not claim an exact call graph.

## Inference kinds

Every synthesized claim carries `inference`, evidence (`path`, `line`, `blob`) and the analyzer identity:

- `extracted`: read from syntax or an import-bound API, such as a SQL literal or a `throw`.
- `derived`: follows from extracted facts and resolved links.
- `heuristic`: based on naming or shape. Authorization, validation and retry classification is always heuristic.

All output carries `approved: false` and `origin: "intrinsic-analysis"`. Source comments are quoted as comments and
marked untrusted; they are never turned into claims.

## Investigating from Understanding

Open **Understanding**, use **Investigate the repository**, and choose a result based on the evidence:

| Input | What to look for |
| --- | --- |
| `List all MCP tools.` | A paginated inventory with registration evidence. `Show all MCP servers.` inventories server allocation sites, declarative `.mcp.json` / `mcp.json` external definitions, and implementation leads. |
| `How does MCP work?` | A bounded multi-stage architecture explanation citing core declarations, representative entry points (with eligible/omitted coverage counts), observed interactions, interfaces, source facts, and open questions. |
| `How does the application start?` | Reads declarative package and TypeScript manifests (`package.json`, `tsconfig.json`) and follows static startup links without executing repository scripts. |
| `How does the extension system work?` | Combines extension subsystem roots, activation exports, extension manifests (`main`, `browser`, `activationEvents`), and observed interactions. |
| `What happens when an MCP connection fails?` | Behavioral evidence and candidate starting declarations. Source facts and links indicate why the candidates are relevant. |
| `What calls createSession?` | A dependency investigation showing observed links around matching declarations. |
| `POST /mcp` | A trace if exactly one registered handler matches, starting with a concise **Behavior overview** above the main flow, authorization/middleware evidence, conditional outcomes, unresolved dependencies, and detailed trace. |
| `src/handler.ts#handle` | An exact symbol trace. Use the same identifier with **Behavioral summary** to inspect reusable source-derived knowledge. |

Natural-language investigations require a developer to select the starting declaration. Exact routes and exact
symbols can open traces directly. If a name has multiple declarations, the result offers choices. Topic words are
normalized independently of question wording. Related identifiers, source paths, behavior facts and bounded resolved
links supply evidence for the ranking. The optional local semantic retrieval lane remains available in **Task context**.
Embeddings do not establish registrations, grant certainty, or select a trace.

```powershell
node bin/sembrel.js intelligence investigate "How does MCP work?" --workspace YOUR_REPO_ID --json
node bin/sembrel.js intelligence path "POST /mcp" --workspace YOUR_REPO_ID --json
```

With MCP, call `inspect_intelligence` with `{"query":{"operation":"investigate","query":"List all MCP tools."}}`.
The same viewer-authorized workspace operation serves the web. Group results reuse persisted observations when the
source blobs, participating relationships and analysis version still match. Separate **Reviewed knowledge** links
lead to the atlas and Graph. The findings themselves remain derived observations.

## Behavioural paths

`path` starts from an exact entry point or symbol ID. The CLI and MCP can also select a unique registration on a strict
match to a question. The trace follows resolved and inferred calls in source order and expands each callee once, keeping
separate call sites even when a callee was already expanded. Ambiguity is shown as one call site with the recorded candidate
declarations and their source citations. Middleware associated with the route is listed first. The result lists steps,
participating symbols and subsystems, authorization and validation, side effects, failure handling, parameter
propagation, unresolved segments and whether the budget cut the path short.

A trace identifies call sites by a source character offset and cites the containing line. A route can show separately registered
Express middleware when a same-block constant receiver, earlier registration, literal mount prefix and normal-request handler
are established from source. Unresolved signatures and paths stay potential. Runtime coverage, mounted routers, aliases and
cross-file registration order remain open. An apparent check in applicable middleware does not establish authorization on every
path. [Express middleware API](https://expressjs.com/guide/using-middleware/)

Conditional steps may not run, and ordering across awaited or deferred callbacks is outside this model. The first view shows
a few early calls, with source-linked conditions, effects, validation, authorization and unresolved dependencies available
on demand.

### Conditional outcomes

`outcomes` lists scenarios for the selected function body. Each scenario includes assumed truthy or falsy `if` conditions,
direct call sites in its modeled path, recognized call effects, and an explicit return, throw, fallthrough or unknown. Evidence
links open indexed source. A route selects its handler. You can also supply an exact `PATH#NAME`.

In **Review → Understanding**, trace a behavior and inspect **Conditional outcomes**. The CLI takes
`sembrel intelligence outcomes "PATH#NAME"`. MCP accepts `{"query":{"operation":"outcomes","from":"PATH#NAME"}}` on
`inspect_intelligence`. Set `includeOutcomes: true` to include the same summary alongside a `path` response.

The analysis assumes expressions complete normally and does not solve condition feasibility. Calls are syntactic sites.
Their implementations, runtime execution and asynchronous failures are outside the model. Loops and exception handlers
can produce a cited unknown. See the [design and limits](project-cognition.md).

### Composed effects and inquiry

`effects` composes one depth of stable, resolved synchronous calls with the selected function. A caller input can constrain
the callee, and the callee's return or explicit throw can change the scenario that follows in the caller. Each effect cites
its statement and the caller site where applicable. The result distinguishes unconditional, conditional, possible and
unknown effects. Source scope covers selected filesystem operations and bare module state.

When an effect suggests a necessary input condition, Sembrel checks opposing scenarios and returns a supported,
contradicted or inconclusive inquiry. **Understanding** shows the finding under the existing trace, with expandable
support and counterexamples. The CLI takes `sembrel intelligence effects "PATH#NAME"`. MCP accepts
`{"query":{"operation":"effects","from":"PATH#NAME"}}` on `inspect_intelligence`. A `path` query can opt in with
`includeEffects: true`. All outcomes remain tied to the current published source and the scope described in the response.

Set `depth` from 1 to 4 on an `effects` query, or use `--depth 3` in the CLI. The default preserves one-depth
results for existing callers. Understanding uses three levels. A recognized guarded mutation includes a cited
target and investigation. Partial results show feasibility and unresolved source sites.

### Symbolic concepts

`sembrel intelligence concepts "src/cache.ts#load" --explain` reads one published source revision and reports
derived concepts, open proof obligations and cited facts. Without `--explain`, it returns findings and evidence.
On MCP use `inspect_intelligence` with `{"query":{"operation":"concepts","from":"src/cache.ts#load","includeFacts":true}}`.
The web `code-intelligence` action accepts the same query for an authorized repository viewer.

The default `ecma262-2025` knowledge profile includes acquired Map and WeakMap operations. To compare against
Map-only knowledge, use `--knowledge baseline` or send `"knowledge":"baseline"` in the query. Results include the
active pack hash, contract applications, and modeled exceptions. The `--explain` output ties applied contracts to
reviewed specification clauses and immutable source evidence. [Knowledge profiles](semantic-acquisition.md)

The analysis recognizes bounded guarded module mutation, property assignment attempts through parameter aliases,
and stored-value reuse over private Maps and null-prototype dictionaries. It distinguishes a contradictory
alternative from incomplete coverage. Each model identifies its assumptions and stop sites.
See the [design and coverage limits](conceptual-reasoning.md#typed-identity-and-stored-value-reuse).

### Behavioral summary inquiry

`sembrel intelligence summary "path.js#function"` shows derived input relationships, conditional assignment attempts, callbacks and completion across bounded direct calls. The `summary` operation is also available under the existing read-only code-intelligence HTTP and MCP queries. It uses published source and leaves unknown effects open. [Supported source and evidence](behavioral-summaries.md)

The response reports whether an artifact was stored, reused or recomputed. It includes the derivation revision and the current published revision used to validate it. Recomputed summaries identify changed dependency blobs or semantic profile components. A summary request during source publication returns incomplete until analysis has published the current revision. [Persistence and invalidation](persistent-semantic-intelligence.md)

Select `--knowledge ecma262-2025` to add the experimental `semanticEvidence` view. The same field is available as
`knowledge` on a `summary` query in MCP and the authorized web API. It reports the reviewed pack, its applications
and source citations, and open-world proof obligations for the selected entry. Read typed verdicts under
`semanticEvidence.assumptions` and its coverage gaps. The durable procedure summary has separate assumptions,
paths, evidence and cache provenance. The experimental evidence is computed for that request.

```sh
sembrel intelligence summary 'src/cache.ts#load' --knowledge ecma262-2025
```

See the [verified CLI, MCP and web API examples](cognition-guide.md) for the same inquiry on each surface.

## Feature candidates, subsystems, patterns and invariants

- **Source groups** (called subsystems in the API) are directory-based heuristics; a flat directory with more than 14 files is split by shared file-name prefix.
  Descriptions list the most used exported symbols with their behaviour, tables read and written, effects,
  dependencies in both directions, associated tests and uncertainty. Keys are paths, not product names.
- **Feature candidates** group entry points that share a term in their route, name or handler and describe what
  their handlers reach. They are `implementation-discovered`, state why they were grouped, and are not product intent.
  Entry points that dispatch inside one shared function get no effects attributed. Behaviour with no entry point of
  its own, such as a background worker, is not found as a feature.
- **Patterns** are listed only when a stated observation holds: observed write locations,
  transaction calls near writes, retry, event-driven workflow, adapter interfaces, middleware chain, cleanup in finally,
  client and server entry points. Exceptions are listed with them.
- **Candidate invariants** have a level that never exceeds the analysis: `detected` or
  `observed-on-all-analysed-paths`. Associated tests are listed separately and are not verification. Promotion to a
  requirement goes through the existing review or delegated workflow.

## Background analysis

The local indexing service and hosted worker automatically pick up each published source revision. A separate worker
thread performs extraction, linking, and synthesis. Each repository has a persistent job with checkpoints, a lease,
and a source-revision guard. An expired lease can be reclaimed after restart. Three consecutive slice failures mark
the job as failed and make it eligible for an explicit retry.

- Structure and authored knowledge remain available as analysis runs. Understanding shows supported, analyzed,
  unavailable, and pending files and previews a few exported declarations while parsing. A ready generation may
  still have coverage gaps.
- Parsing and linking use small write batches, with source loading, parsing, and link computation before the write
  lock. Link checkpoints update a small metadata table instead of rewriting parsed payloads. The second dispatch
  pass rewrites relationships only when dispatch changes and retains entry points. A revision or job-control
  change between computation and commit discards the stale batch.
- Parsed facts are keyed by analyzer, path and blob. Extraction includes path-dependent entry points, so the worker
  keeps a bounded one-prior-version cache per path for content reverts. Current unchanged files are reused.
- A source edit invalidates the file and affected importers. Additions, removals, resolver configuration changes and
  analyzer upgrades can require a full relink. Type-dispatch candidates get a second pass after heritage edges exist.
- Linking and synthesis findings become visible together for the current source revision. The API returns a progress
  response for a detail query while that revision is incomplete. A page already open can keep the previous findings
  visible with a stale label. The current revision and generation travel with published intelligence results.
- The synthesis worker checkpoints features, patterns, and candidate invariants before publishing the compact and
  standard overviews. Each synthesis query has its own coverage limits and can take longer than a parse/link slice.

Repository administrators can pause, resume, cancel, or retry analysis in Understanding. The local CLI accepts
the same operations as subcommands of `sembrel intelligence`. Cancelling prevents continuation for that revision
until retry or publication of a newer revision. Pause persists across revisions until resumed.

Set `SEMBREL_INTEL_FILES` or `SEMBREL_INTEL_LINKS` to change the per-slice file limits (256 by default, up to
2,000). `SEMBREL_INTEL_SLICE_MS` sets the parse/link scheduling target (750 ms by default, up to 10,000 ms).
Individual files are bounded by the extractor limits. The worker checks for structural activity before taking a slice.

## Limits

- No type checker. Calls through untyped values, computed members, dependency injection containers and dynamic
  dispatch are unresolved. Project references are followed only through `paths` and `baseUrl`.
- Control flow is per function. Branches are marked conditional; paths are not enumerated and loops are not unrolled.
- Data flow is limited to parameters passed directly to callees. There is no taint analysis and no security guarantee.
- Only TypeScript and JavaScript have symbol and behaviour analysis.
- Budgets: 256 KiB per file (the indexing limit), 120,000 syntax nodes per file, 12,000 per function, 400 symbols,
  120 calls and 60 facts per function. Exceeding one is recorded in the file's `limits`.
- Files excluded from the index, including credential-like names such as `passwords.ts` and `.env`, are never analysed.
- Question matching is bounded lexical/structural retrieval over symbol names, summaries and selected source identifiers, with a small set of operation and derivational forms. It is not general natural-language comprehension.
- Local generative reasoning is not implemented. Embedding inputs are unchanged by this work.

## Using it

CLI (JSON output):

```sh
sembrel intelligence                      # overview
sembrel intelligence status
sembrel intelligence features
sembrel intelligence subsystems
sembrel intelligence subsystem src/bookings
sembrel intelligence path "POST /bookings"
sembrel intelligence path "how is a booking cancelled"
sembrel intelligence symbol "src/bookings/service.ts#BookingService.create"
sembrel intelligence search "where are sessions written"
sembrel intelligence invariants
sembrel intelligence uncertainty
```

Web: **Review → Understanding** shows the overview and traces a behaviour from a route, symbol or question.

MCP: `inspect_intelligence` with `query.operation` one of `status`, `overview`, `search`, `symbols`, `symbol`,
`references`, `entry-points`, `path`, `subsystems`, `subsystem`, `features`, `patterns`, `invariants`, `uncertainty`.
It is a read tool, available at every permission level. `get_project_briefing` adds an `intrinsic` section inside the
requested budget.

## Benchmark

`npm run eval:cold` builds a new workspace and database from an unpublished fixture and scores the analysis against
hand-written ground truth. See [EVALUATION.md](../EVALUATION.md#cold-start-intelligence-2026-12-05).

## Query-time behavioral contracts

Architecture revision 25 supplements the published analyzer-8 index with bounded syntax inspection of retained source.
`core/investigation-evidence.ts` identifies callable ownership, returned API methods, captured declarations, parameters,
assignments, direct const argument bindings and lexical conditions. `core/investigation-behavior.ts` composes those
observations into cited extracted/derived contracts used by architecture and operation investigations. The same
`investigate` response is shared by the web, CLI and MCP through `inspectIntelligence`.

A returned function's body is described on invocation. It is not an effect of constructing the containing factory.
A call through a local argument is not a resolved runtime implementation. Registration guards remain separate from
callback execution guards. A returned call is described once in the operation contract; value-to-effect composition
retains the initializer and consuming call as evidence. Supporting legacy facts retain recovered callable ownership
where available, with an explicit uncertainty label when ownership is unavailable.

The source reader has separate budgets for candidate discovery and selected workflows. Each reader permits at most
48 symbols, 16 files and 2 MB, with 12,000 syntax nodes per inspected body, 480 observations and 40 nested callables.
These are per-reader limits, not a total request memory or CPU limit. Conditions are lexical observations and do
not establish complete feasible paths, alias safety, exceptional propagation, runtime scheduling or temporal order.

No new per-file output is persisted, so `analyzerVersion` stays 8. The derived answer cache is invalidated by
`architectureRevision` together with the published revision/generation. Answers over the existing 96 KB cache
payload limit are returned without caching; some large-repository repeats therefore recompute. Human-approved
knowledge and runtime verification remain separate. See the [accuracy report](accuracy-improvement-2026-12.md)
for measured results, source-reviewed examples and failed cases.
