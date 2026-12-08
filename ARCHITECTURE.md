# Sembrel architecture

Next.js serves the application and public site. The web app, CLI, GitHub worker, and MCP server (stdio and Streamable HTTP)
share one TypeScript core and one relational SQLite database (Node's built-in `node:sqlite`). The analyzer uses deterministic
extraction with the TypeScript parser; it never runs repository code or sends it to an external service.

See [MIGRATION.md](MIGRATION.md) for persistent identifiers and legacy configuration aliases.

## Naming

| UI term | Code | Table |
| --- | --- | --- |
| Workspace (personal or team) | team | `teams`, `memberships`, `invitations` |
| Repository (one product model, one tracked branch) | workspace | `workspaces` and everything keyed by `workspace_id` |

The historical table name `workspaces` was kept to avoid rewriting every query and stable entity ID derivation; new code and
docs say "repository" for it and "workspace" for a team.

## Accounts, tenancy and authorization

Users, server-side sessions, teams, memberships (owner, admin, member, viewer), invitations, and an audit log live in the same
database. Sessions are random tokens stored as SHA-256 digests; sign-out, membership removal and account deletion revoke
access immediately. Every repository-scoped request resolves `repository → team → membership` (`authorizeRepository`) before
doing anything; non-members get "not found". The minimum role per API action is a table in `app/api/workspace/route.ts`.
Server pages load only the signed-in person's teams and repositories.

Local mode is the same model, not a fork: a migration creates a `local` team owned by a `local-operator` user, and the access
key signs in as that user. Hosted mode (`SEMBREL_MODE=hosted`) uses GitHub sign-in, refuses server-path imports and stdio
diagnostics, and requires `SEMBREL_PUBLIC_URL` and `SEMBREL_SECRET`. Host and origin checks derive from the mode.

Remote MCP credentials are per repository, hashed, expiring, `read` or `propose` scoped, and bound to the person who issued
them: a credential stops authenticating if its creator leaves the workspace, and `propose` degrades to `read` if the creator
becomes a viewer. stdio access is trusted as the local OS user.

Managed local full access is tied to a repository, adapter, grantor, and generation, with optional expiry.
Each delegated mutation rechecks the grant and admin membership inside the SQLite write transaction. Revocation
serializes with the writer; expiry is checked before commit. The grant is excluded from portable exports, while
protected concepts, receipts, and undo history are preserved. Preview executes database-only changes in a savepoint
and rolls them back. Apply binds the normalized changes, request, versions, evidence and generation to the preview.
Human draft records and short-lived form leases prevent delegated review conflicts. See [MCP operations](docs/mcp-operations.md).

## Project appearance

The repository row keeps its source name, path, and ID. A separate appearance record stores an optional display name,
an icon mode, and a cached PNG. Admins edit appearance and viewers can read the current icon through the same-origin
repository icon endpoint. Appearance stays in the installation database and is excluded from portable knowledge exports.
Repository source images are distinct from authored knowledge and observations.

The first icon request ranks bounded asset inventories using data-only declarations, product names, platform conventions,
and image characteristics. Settings can list the cached PNG candidates and repository-relative paths, pin one as a saved
image, or explicitly rescan without reindexing. Local file reads respect the registered selection and reject links and
junctions. Committed checkouts and GitHub use their indexed commit, with GitHub reads using a repository-scoped token.
Local live icon checks are cached for a minute. Immutable Git results are cached by revision. Workspaces without a readable
source, including detached snapshots and ZIP imports, can use a custom image or a fallback.

Source images are capped at 256 KiB and custom uploads at 64 KiB. The stored PNG fits within 96 × 96. SVG input accepts
static shapes and internal references. ICNS discovery accepts embedded PNG frames. Active content, external references, stylesheets and unsupported image formats
are refused. Icon discovery does not execute project configuration or consult an external favicon service.

## Data ownership and review

Repositories partition entities, relationships, file index entries, revisions, sync runs, proposals, interpretations, agent
captures and work records. Entity IDs are stable for an extractor key within a repository. Intended behavior, observed
behavior, and verification are separate fields. Sync compares the source manifest with the index, re-extracts changed files,
and queues a proposal when an observation changes; accepting applies only observed fields and requires re-verification.
Identical source bytes with a different observation (an extractor upgrade, tracked by `extractorVersion`) are applied as an
attributed revision without review. Formatting-only changes refresh evidence silently.

Agent submissions (`capture_proposals`: new entities and links; `semantic_claims`: interpretations and discrepancies;
`proposals`: wording changes; `work_records`: completed work) record the actor (`Agent via <credential or stdio> · <client>`)
and cite indexed sources resolved to a blob and commit or content snapshot. Ordinary contributions require a human review decision.
An explicitly authorized local full-access delegate may apply eligible changes, with separate audit provenance. Delegated
entities and edited intent start unverified. Change one repository’s established requirements through its own review flow.

## Local sources and continuous indexing

Committed Git, live filesystem selections, ZIPs and GitHub share the extraction and index-application pipeline. A full live
revision hashes the ordered manifest of indexed paths and content hashes. A targeted revision hashes the previous snapshot
ID and its ordered changed paths and hashes. Both identifiers start with `sha256:`. Live and ZIP evidence is stored in
SQLite once per workspace and content hash. Moving or modifying a
file does not affect the indexed excerpt. The portable bundle includes those retained bytes, while dropping local paths and
agent registrations. Treat local export bundles as source-bearing data. Converting a Git checkout changes its mode and index
in one transaction and keeps entity IDs, earlier sync runs and authored knowledge. Earlier Git history still depends on its
objects being available; the last committed index is retained during conversion.

Local reads validate canonical roots, skip symlinks and junctions, and check file identity and size before reading.
Archive imports limit compressed size, entry count, individual uncompressed size and overall indexed bytes; they validate
entry integrity without extracting to disk. Ignore rules are read as data. The browser queues live imports through authenticated,
same-origin requests. A separate local scheduler claims each job with a renewable lease, walks candidates into batched SQLite
rows, and hands bounded batches to CPU workers. It checkpoints parsed rows and content-addressed evidence. Pausing leaves
checkpoints; cancellation deletes them; a stopped service resumes a leased job after expiry. A resumed walk validates file
identity and metadata against the checkpoint before reusing results. The progress page polls persisted counters and stages.

Parser workers pull batches independently from a path cursor, so one slow file never stalls the others; each result is
checkpointed as it arrives. Dependency mapping keeps a bounded projection of paths, imports, and finding keys in memory;
edges are staged in SQLite. A new project is published in path-ordered batches under a hidden repository row (`staging=1`,
no location, not live, refused by `authorizeRepository` and omitted from listings), then revealed with its snapshot and
sync run in one short transaction. Other connections therefore wait about a second at most for the write lock instead of
the whole publication. Cancellation, failure and resume purge the hidden rows. A refresh of an existing project publishes
its changes in one transaction. Source blobs already cited by earlier revisions remain readable. The local job runner
enables SQLite WAL, so readers keep using the last published model. Stage data is not served through the knowledge API or
portable exports.

The watcher turns ordinary edits, creations, deletions and atomic replacements of source paths into targeted jobs.
Directory events, ignore-file changes, unrecognized paths, a deleted directory with indexed files below it, and periodic
reconciliation use a walk. Targeted paths are checked against the same scope, link and ignore rules as a walk, reading only
their ancestors. Relationships change only around the affected files: a modified file's imports are re-resolved and its
importers (from the persisted reverse index `index_imports`) are re-linked; a deleted file's importers are re-resolved; a
new file re-resolves the importers whose specifier key could name it (`index_specifiers`: last segment before its first
dot, plus exact path aliases). Config changes and aliases the key cannot bound rebuild the graph from cached projections
without re-reading files. Tests compare each targeted result with a full rebuild.

Events that arrive while a project's job runs are folded into one persisted follow-up job; a project never runs two jobs
at once. A failed refresh is replaced by a full reconciliation after a delay that doubles per consecutive failure (one
minute to 30 minutes). Paused jobs wait for the person who paused them. Reconciliation reuses signatures for unchanged
files and runs every 15 minutes with a recursive watcher (30 seconds without one).

The engine reads through providers (`core/index-providers.ts`). A live folder is walked and read by the parser workers.
A committed Git revision (HEAD, a branch, tag or commit of a local repository) is listed with `ls-tree` and streamed in
batches through one `git cat-file --batch` process; the blob ID is the signature, so unchanged blobs reuse their cached
extraction across commits, evidence stays in immutable Git objects, and sources cite the commit. A ZIP archive's central
directory is listed and entries are streamed per batch with size and CRC checks; nothing is extracted to disk. Each uses
the same jobs, budgets, progress screen, checkpoints and batched publication. Committed projects created this way follow
their ref: the watcher polls it every 30 seconds and a new commit runs a full listing whose unchanged blobs are reused.
ZIP snapshots are immutable. The synchronous `sembrel init --committed` and `sembrel init --archive` paths retain their own budgets.

GitHub uses the same staged manifest, parser workers and relationship builder. Its authorized connection and existing webhook
queue control the lease, retry delays and cancellation. The worker checks the lease and connection at checkpoints and in the
publication transaction. It falls back to walking subtrees when GitHub truncates a recursive listing. Verified Git blobs are
read in bounded batches under a repository-scoped read-only installation token. Retryable failures reuse completed batches.
The indexing scope can be narrowed to repository-relative directories while retaining approved knowledge. GitHub publishes into
the existing repository in one transaction and keeps cited objects on GitHub. Blob acquisition still uses one REST request per
distinct blob within each batch. GitHub rate limits can extend a large initial import across retries.
[GitHub REST API for Git trees](https://docs.github.com/en/rest/git/trees?apiVersion=2022-11-28#get-a-tree)

Committed Git and GitHub syncs still list the selected tree. After parsing changed blobs, up to 128 changed paths can use the
same dependency invalidation as the local watcher. A large change or missing cache rebuilds the graph from staged projections.

The trusted local launcher starts the existing Next.js app and a filesystem worker. On Windows it uses a PowerShell/WinForms
dialog under the logged-in operator, so browser file input paths are never treated as filesystem access. The native bridge
and editor actions require both the local session and repository/workspace authorization. Hosted mode refuses them.

Managed coding-agent configuration is project-scoped. Config changes are previewed, bound to the exact file contents and
permission choice, backed up in the local database, then merged through client-specific adapters. Rollback refuses to erase
later edits. MCP launches use the explicitly registered project root and verify the client's grant before every managed
tool call. Project discovery by working directory picks the deepest registered ancestor; it does not infer projects from
names or grant a global connection all local models. Sembrel only records an observed client handshake once the stdio session
initializes. A successful task-context response records project-context access for that registration. Launcher diagnostics
use a separate client identity.

### Desktop packaging decision

The first local experience uses a small launcher and OS dialogs around the existing Node/Next.js application. It needs no
WebView installation or second backend, and starts the same SQLite and MCP code as the browser workflows on Windows.
Tauri could provide a small shell and installers, but still needs a bundled Node sidecar, Rust tooling, and WebView2.
Electron can host Next.js and provide dialogs and menus, but ships its own Chromium runtime and adds packaging, signing,
updates and validation for its Node/SQLite runtime. Prefer a small signed launcher or companion first. Packaging should
prove the web and worker lifecycle, loopback controls, upgrades, signature/uninstall behavior, and native dialogs on each
supported OS before broad release. Native installers, menus and auto-updates are not part of this launcher.

## Intrinsic code intelligence

`core/code-analysis.ts` analyses one TypeScript or JavaScript file with the TypeScript parser and returns symbols, calls, behaviour
facts and entry points. It reads nothing else and runs no repository code, so its result is cached by blob and `analyzerVersion`.
`core/intelligence.ts` stores those results in `intel_files` and `intel_symbols`, resolves calls, inheritance and registrations
across files into `intel_edges` and `intel_entries` with an explicit resolution level, and refreshes only changed files and the
files that depend on them. `core/intelligence-synthesis.ts` builds subsystems, feature candidates, patterns, candidate invariants
and behavioural paths on request and caches them in `intel_synthesis`.

These tables are derived data. They are separate from entities, relationships, proposals and verification, they carry no
approval, and the analysis has no path to mutate knowledge. Reads go through `inspectIntelligence`, which the web action
`code-intelligence` (viewer role), `sembrel intelligence` and the MCP tool `inspect_intelligence` share. Bump `analyzerVersion`
when per-file output changes. The separate intelligence worker checkpoints parsing and linking, then computes synthesis
against one published revision. CLI, HTTP and MCP read the current published generation, with progress available in
the meantime. The worker validates its revision and lease owner inside each write transaction. See
[docs/code-intelligence.md](docs/code-intelligence.md).

Analyzer 3 adds bounded conditional function outcomes to the blob-scoped symbol payload. Each scenario records assumed
branch values, direct call sites and a cited exit or unknown. The existing read boundary exposes the outcomes with the
published revision and generation. The [Project Cognition design](docs/project-cognition.md) records the representation,
invalidation, trust boundary and evaluation protocol.

Analyzer 4 stores reusable effect programs in the same blob-scoped payload. A bounded read follows stable resolved
calls to one callee depth and maps positional truthiness, callee exits, and evidenced effects back into caller
scenarios. The same read investigates a candidate input constraint against opposing scenarios and preserves unknowns.
Composition consumes current indexed dependencies on demand. Existing revision checks gate the derived response.

Analyzer 5 adds bounded composition to four resolved call levels and a guarded-mutation observation with
an attached investigation. A request-local cache reuses complete concrete single-path results with their
evidence. The active call stack detects cycles and the existing publication boundary gates the read.

The [Phase II research prototype](docs/conceptual-reasoning.md) evaluates typed rules over bounded,
revision-scoped effect scenarios and typed facts from an isolated TypeScript front end. The authorized `concepts`
read matches analyzed and published blob identities before analyzing source. It exposes evidence, opposing paths
and open proof obligations for guarded module mutation, property assignment attempts and stored-value reuse.
The model-assisted research runner is [separately versioned](docs/cognition-evaluations.md) and operates outside
product analysis.

Phase III's [semantic acquisition adapter](docs/semantic-acquisition.md) derives bounded collection contracts from
pinned ECMAScript source. The read-time interpreter evaluates a reviewed offline profile and cites source and
contract evidence together. Contract acquisition does not modify published analysis, approved intent or repository
permissions. Selecting the baseline profile removes the added contracts from that query.

The `summary` inquiry derives conditional behavioral paths from the current published source. Its workspace-scoped
`intel_behavior_summaries` cache stores evidence and the transitive file dependency vector in one row. A consistent
read snapshot validates the profile and vector. A separate short transaction verifies the publication again before writing.
These artifacts are derived data outside portable knowledge exports and human approval. See [semantic persistence](docs/persistent-semantic-intelligence.md).

A summary request can select a reviewed `knowledge` profile to read experimental typed semantic evidence alongside
the durable procedure summary. Both views select source inside the same published read transaction. The typed view
uses open-world obligations, records contract provenance and gaps, and is recomputed on request. The durable
summary's profile records its own dependencies and contains no collection contract pack. Hermes IR and
learned abstractions remain offline research. [Final architecture and readiness](docs/cognition-final.md)

## Context retrieval

The graph is a presentation of the same authorized repository snapshot. Its design, layout evaluation and browser measurements
are documented in [GRAPH-PERFORMANCE.md](GRAPH-PERFORMANCE.md). The default atlas landing for 5,000 or more active concepts queries
counts and a 40-item page from SQLite. Search queries the entire authorized repository.

The Graph view is an architecture explorer. It shows one bounded scope at a time.

- **Grouping.** `groupEntities` (`core/graph.ts`) places each concept in an area by authored parentage, then route and
  path evidence.
- **Scopes.** `ScopeModel` (`core/graph-scope.ts`) splits a large area into sections and blocks named after
  directories that exist. A page holds at most 30 members and 6 outside neighbours, within an edge budget.
  Connections over the budget are listed in the inspector, not dropped.
  - Scope ids are `""`, `a:<area>`, `a:<area>/s:<i>` and `a:<area>/b:<i>`.
  - `locate` finds the shallowest scope that shows a concept as itself.
- **Layout.** Both engines are deterministic.
  - Architecture scopes are laid out on the server with ELK Layered and orthogonal routing (`core/graph-elk.ts`).
  - Dependency and path views, and scopes with more than 900 edges, use the built-in layered engine
    (`core/graph-layout.ts`).
- **Delivery.** `GraphMap` (`core/graph-delivery.ts`) holds the index, grouping and scope model for each published
  graph version, and caches placed scopes.

`graph-read` checks repository membership inside the read transaction, then serves one of these queries:

- `overview`;
- `scope`, optionally revealing a concept;
- `concept`;
- `between`, the relationships an aggregated edge stands for;
- `dependencies`, 1–3 hops in, out or both, with cycles;
- `path`;
- `relationship`.

Graph-relevant writes increment a SQLite version. A request for an older version answers `{stale: true}`, and the
client reloads. Graph delivery reads published rows only.

The client (`app/graph.tsx`) keeps meaning, layout, rendering, camera, selection and inspector separate.

- Nodes are DOM buttons over one SVG edge layer.
- The camera is a class outside React. It writes a single transform and respects reduced motion.
- Selection and hover change classes only.
- Every request is aborted when it is superseded. Leaving Graph stops animation frames and map requests.
- Behavior and Impact reuse `code-intelligence` and `change-impact`, and keep their inference labels.

`get_task_context`, `sembrel task` and Impact share one implementation (`core/task-context.ts`):

1. **Lexical ranking** over names, paths, intent, observations and reviewed interpretations, weighted by term
   rarity, multi-term matches and a small vocabulary of aliases. Exact paths and IDs dominate.
2. **Structural expansion** up to two hops over relationships, preferring human-authored links, dependents and tests.
3. **Linked intent**: requirements and decisions connected to the strongest matches are pulled in even without word overlap.
4. **Budgeted packing**: approved requirements and discrepancies first, then the top matches, then remaining intent, tests and
    files, then weaker structure. Where space allows, omitted references can be sent to `expand_context`. A serialized budget
    (characters ÷ 4) applies to both tools; `explain` includes the matching terms or graph reason. Impact can include an explicitly
    selected sibling repository after both membership checks. Repository-bound MCP credentials do not cross that boundary.

No embeddings or paid models are required. When local semantic retrieval is turned on, a vector per concept (a small
ONNX model on this machine) adds a semantic ranking that is fused with the lexical one by reciprocal rank fusion before
step 2; see [SEMANTIC.md](SEMANTIC.md). Every result reports its retrieval mode. Requirement coverage (`core/coverage.ts`) is computed from relationships, test
paths, pending source changes, cited-blob freshness and reported discrepancies. Execution outcomes are stored independently
of approval. `verification_records` binds evidence to a requirement, commit, actor, and implementation/test blobs. Results from
an unindexed commit are retained for history. Changes to implementation blobs, scope, or intended behavior invalidate current
evidence. A test associated through imports may show a passing outcome but cannot verify the requirement by itself.
Agent and CI evidence is attributed to the submitting credential and remains an assertion about a specific check.
`eval/` measures retrieval against a file-search baseline and gates regressions in the test suite.

The web, CLI, and MCP change-impact reports follow directed relationships from a published path or concept. They show
stale source evidence and verification separately from possible drift based on review signals. A mapped relationship
supports structural impact. Behavioral consequences and reported contradictions still require evidence and human review.

## Persistent agent context

Project briefings read published repository data. They distinguish implementation observations, reviewed intent, pending proposals, freshness, and open questions. Depth controls the serialized response; token counts are estimates, not provider usage. Stable concept IDs can be passed to `expand_context`.

Development sessions, append-only events, and versioned handoffs are scoped by repository ID. MCP uses an already-scoped connection, and web mutations require repository roles. Appends are transactional; lifecycle edits check the version so separate clients cannot silently replace one another's work. Indexed relative paths resolve to the published blob and snapshot. Later reads compare cited blobs with the published index; this detects changed evidence, not whether the agent's conclusion was true. Findings and session verification stay unverified; approved project knowledge is maintained separately through human review.

Session records are opt-in, bounded, and deleted with their repository or explicitly by a repository admin. Do not record credentials, private absolute paths, conversation dumps, or hidden reasoning. Session data is not sent to a provider by Sembrel; an authorized client may include retrieved context in its own model request.

## GitHub connector

User authorization uses PKCE and a one-use state. A sign-in flow creates a Sembrel session; a repository-selection flow is bound
to the existing session. The user token lives only in an encrypted cookie for at most an hour and is used to list
installations and verify that the person can see the repository being connected. Sync uses one-hour installation tokens
scoped to one repository with Contents read.

Signed deliveries are recorded (ID and body digest) in the same transaction that enqueues work, so duplicates and replays are
ignored. The worker leases jobs, reads the branch's current tip (so out-of-order deliveries cannot regress the index),
coalesces queued work, retries transient failures with backoff and rate-limit hints, and marks connections revoked when access
is lost. Repository `renamed`/`transferred` events update names (sync addresses repositories by numeric ID); `deleted`,
suspension and uninstall stop sync with a recorded reason, and unsuspension returns to paused. The worker writes a heartbeat
used by health checks and per-connection diagnostics. Branch changes keep knowledge and route differences through review.

## Linear connector

Workspace administrators connect with a restricted Linear API key and choose which issues to share. The key is sealed using
AES-GCM with a workspace-derived key; rotating `SEMBREL_SECRET` requires reconnecting Linear, and old in-flight writes cannot
update a replaced connection. Calls are fixed to Linear’s GraphQL origin and are read-only. Local copies contain only explicitly
selected issues; users refresh those copies manually. Issue excerpts become attributable review proposals, and merged GitHub
pull requests are associated by exact selected issue identifiers within the receiving workspace. Description text is untrusted;
Sembrel renders it as text and does not submit it to a model provider.

## Knowledge maintenance

Concerns organize journeys, authorization rules, API contracts, data ownership and other knowledge alongside the four entity
kinds. The enrichment pass uses the operator's existing MCP client and groups new entities and links for review. Duplicate and
conflict suggestions are heuristics; members decide what to accept. Merges keep source revisions, move manual relationships
and reject hierarchy cycles. Archived entities remain in history but are omitted from current search and agent context.

## Usage and entitlements

`usage_events` counts repositories, files analyzed, syncs, agent requests and estimated model spend per team per UTC day.
`limitFor` resolves a limit from a per-team `entitlements` row, then `SEMBREL_LIMIT_*`, then hosted defaults (local: unlimited).
Enforcement happens before work starts. A billing system can later own the `entitlements` table without changing
enforcement. Provider calls additionally reserve their maximum estimated cost against an installation-wide daily ledger.

## Operations

- `GET /api/health`: database, schema version, worker heartbeat, configuration validity. 503 when not ready.
- JSON-line logs (`core/log.ts`) with credential-like fields redacted.
- In-process fixed-window rate limits on sign-in, key login, browser APIs, webhooks and MCP credentials.
- Behind HTTPS, limit by the trusted reverse proxy chain. Missing/invalid forwarding information uses one shared bucket.
- Migrations run on open, each in a transaction; table rebuilds run with foreign keys suspended and then verified.
- `sembrel backup` (`VACUUM INTO`), `sembrel export`/`import` (portable JSON bundle with stable IDs), account export and deletion.

## Persistence: SQLite now, PostgreSQL later

Evaluated for this phase and deliberately deferred. SQLite with one web process and one worker on a persistent volume covers a
beta: writes are short transactions, reads dominate, and backups are a single consistent file. The constraints that would force
a change are multiple web replicas, cross-region availability, or sustained SQLite lock contention. Both processes must share
a local persistent volume; network filesystems, serverless ephemeral storage and multiple replicas are outside the tested
deployment model. Before scaling, measure write lock time, worker backlog, job duration, and the size and restore time of backups.
The core accesses the database through `Store` (`all`/`get`/`run`/`transaction`).

Migration path when needed: implement an async `Store` for PostgreSQL behind the same methods (the main work is making callers
async), port migrations, and move data with the portable export bundle, which preserves stable entity IDs, revisions,
provenance and review state. Verify a restored copy in a separate database before switching traffic. Rate limits must move to a
shared store at the same time.
