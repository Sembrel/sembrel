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

Per file (`analyzeSource`, cached by blob and `analyzerVersion`):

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

## Behavioural paths

`path` starts from an entry point, a symbol id or a question and follows resolved and inferred calls in source order,
expanding each callee once. Middleware registered before a handler is listed first. The result lists steps,
participating symbols and subsystems, authorization and validation, side effects, failure handling, parameter
propagation, unresolved segments and whether the budget cut the path short.

A path is a reading of the source. Conditional steps may not run, ordering across awaited or deferred callbacks is
not established, and nothing was executed. When a question is matched to a starting point by word overlap, the
response says how many terms matched and lists alternatives.

## Feature candidates, subsystems, patterns and invariants

- **Subsystems** are directories; a flat directory with more than 14 files is split by shared file-name prefix.
  Descriptions list the most used exported symbols with their behaviour, tables read and written, effects,
  dependencies in both directions, associated tests and uncertainty. Keys are paths, not product names.
- **Feature candidates** group entry points that share a term in their route, name or handler and describe what
  their handlers reach. They are `implementation-discovered`, state why they were grouped, and are not product intent.
  Entry points that dispatch inside one shared function get no effects attributed. Behaviour with no entry point of
  its own, such as a background worker, is not found as a feature.
- **Patterns** are listed only when a stated observation holds: single-writer persistence, concentrated persistence,
  transactional mutation, retry, event-driven workflow, adapter interfaces, middleware chain, cleanup in finally,
  client and server entry points. Exceptions are listed with them.
- **Candidate invariants** have a level that never exceeds the analysis: `detected` or
  `observed-on-all-analysed-paths`. Associated tests are listed separately and are not verification. Promotion to a
  requirement goes through the existing review or delegated workflow.

## Incremental behaviour

- Per-file analysis is keyed by blob and analyzer version. An unchanged file is never parsed again.
- After an edit, only the changed file and the files whose last link pass touched it (directly or through re-exports)
  are relinked. Adding or removing files, or changing `package.json` or a `tsconfig`, relinks everything without
  reparsing unchanged files. A changed class hierarchy relinks files with type-based calls.
- Subsystem descriptions are cached by a fingerprint of their files and edges; unaffected ones keep their generation.
  Feature, pattern and invariant lists are recomputed when the analysis generation changes.
- Refresh runs on demand before each read, within a budget (2,000 files or 15 seconds by default). When the budget
  runs out the response says how many files are pending; linking waits until every stale file is analysed.
- Analysis persists in SQLite and is available after a restart without recomputation.

## Limits

- No type checker. Calls through untyped values, computed members, dependency injection containers and dynamic
  dispatch are unresolved. Project references are followed only through `paths` and `baseUrl`.
- Control flow is per function. Branches are marked conditional; paths are not enumerated and loops are not unrolled.
- Data flow is limited to parameters passed directly to callees. There is no taint analysis and no security guarantee.
- Only TypeScript and JavaScript have symbol and behaviour analysis.
- Budgets: 256 KiB per file (the indexing limit), 120,000 syntax nodes per file, 12,000 per function, 400 symbols,
  120 calls and 60 facts per function. Exceeding one is recorded in the file's `limits`.
- Files excluded from the index, including credential-like names such as `passwords.ts` and `.env`, are never analysed.
- Question matching is lexical over symbol names and derived behaviour summaries. It does not know synonyms.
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
