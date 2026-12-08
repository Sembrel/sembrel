# Sembrel roadmap

Earlier phases refer to the Sema builds tested at the time. See [MIGRATION.md](MIGRATION.md) for the rebrand.

## Local MVP

- [x] Import a local Git repository and generate a persistent, evidence-backed model.
- [x] Browse, search, edit, verify, and connect knowledge in the web workspace.
- [x] Query the same model by CLI and MCP. Queue agent proposals for review.
- [x] Detect committed changes, index changed files, and review evidence updates.
- [x] Validate the workflow with a real Git fixture, stdio client, Claude Code connection check, and desktop/mobile browser.

## Phase 2 · delivered

- [x] GitHub App authorization, personal and organization repository selection, branch-scoped indexing, signed webhook sync, retries, pause, and confirmed deletion.
- [x] Agent-supplied interpretations plus opt-in public-observation enrichment with OpenAI and Anthropic, provenance, cache, and estimated budget accounting.
- [x] Entity filters and sorting, stale source indicators, review inbox, proposal editing and deferral, mapped dependents, and focused graph filters.
- [x] Bounded task context shared by Impact, CLI, and MCP. Dedicated integration configuration and stdio diagnostics; optional read-only HTTP with scoped bearer credentials.
- [x] Public product and documentation pages, including an extractor-backed Fieldnotes example.
- [x] Self-indexed a temporary Git snapshot of Sembrel (then named Sema). A webhook/queue task returned eight entries in about 4 KB of JSON after ranking adjustments; evidence included the webhook handler, worker, connection code, and GitHub integration test.

### Verification boundary

Real local Git, migrated phase-one data, browser review flows, desktop and mobile layouts, both MCP transports, and signed production-build webhook HTTP requests were exercised. GitHub OAuth/API and provider API exchanges used fixtures; no live App installation, private repository, or paid model run was used.

## Phase 3 · public beta foundation (delivered)

- [x] Accounts: GitHub sign-in, server-side sessions, personal and team workspaces, multiple repositories per workspace, workspace and repository switching, invitations, owner/admin/member/viewer roles, audit log, account export and deletion. Local mode runs on the same model (migrated `Local` workspace).
- [x] Tenant isolation enforced on every API action, page load, export, and MCP credential; route-level tests cover outsiders, viewers, members, admins, owners, and departed members.
- [x] GitHub: team-scoped connections, branch switching, step-by-step diagnostics, repository rename/delete events, suspend/unsuspend and uninstall handling with recorded reasons, lost-access detection, worker heartbeat.
- [x] Task context v2: budgeted, sectioned packages (requirements with coverage, decisions, constraints, discrepancies, tests, dependents, files, freshness), `expand_context`, intent-first packing, work and interpretations as retrieval signals.
- [x] Retrieval evaluation (`npm run eval`): three representative repositories plus Sema itself against a file-search baseline; regression gate in tests.
- [x] Agent capture: `propose_entity`, `record_decision`, `propose_link`, `report_discrepancy`, `record_work`, `refresh_evidence`, with provenance and review; installable instructions for Claude Code, Codex, and Cursor; MCP server instructions.
- [x] Requirement coverage at workspace and feature level, on entity pages, in task context, and via `get_coverage`.
- [x] Usage metering and per-workspace entitlements (repositories, files analyzed, syncs, agent requests, model spend); no pricing.
- [x] Operations: hosted mode with configuration validation (`doctor`), health endpoint, JSON logs, rate limits, Dockerfile and compose, backup, portable export/import, extractor upgrades without review floods.
- [x] Design: new mark and favicon, workspace/repository switchers, sectioned navigation with `G`-key shortcuts, command palette with entity, repository, workspace, and contextual actions, attention-first overview, coverage, members, agents setup, public site built from live sample output.

### Verification boundary (Phase 3)

Exercised for real: all automated tests (14), type checking, lint, production build; browser flows in local mode against a
migrated Phase 2 database and an imported snapshot of Sema; hosted mode in the browser with seeded GitHub identities
(sessions created directly, because no GitHub App credentials are available), including invitation acceptance by a second
person and a 403 for a member attempting workspace deletion; an MCP stdio client acting as an agent against Sema's own source.

Not verified: a real GitHub sign-in, App installation, private-repository sync, or live webhook delivery; the Docker image
(Docker was not available); OpenAI/Anthropic calls; behavior with multiple web replicas.

## Phase 4 · launch candidate

- [x] Requirements verification in Coverage and entity detail: manual records, agent results, and CI JUnit/JSON on `/api/verification`. Approval is separate from associations and run outcomes. Freshness checks source blobs, implementation scope and intended behavior.
- [x] Knowledge maintenance: editable/filterable concern categories, completeness checklists, revision comparison, duplicate and conflict review, archive/restore, merge, bulk review, and grouped MCP enrichment proposals.
- [x] First-context onboarding: index progress, copyable client configuration and prompts, local MCP diagnostics, and a milestone recorded when an MCP client retrieves useful context.
- [x] Context v3: optional ranking explanations, adaptive default budget, strict serialized bounds for initial and expanded context, deduplicated test references, index freshness, and opt-in sibling context in Impact. Repository-scoped MCP does not read other repositories.
- [x] Linear: encrypted read-only key, paginated project/issue selection, issue links, context retrieval, exact-excerpt proposals, discrepancy hints, and merged GitHub PR associations for shared issues. Issue refresh is manual.
- [x] Feedback submission and workspace-admin triage; public site and onboarding updates; desktop and mobile review of the changed flows.
- [x] Security and readiness: trusted proxy hops, bounded requests, Git executable resolution, safe account deletion, scoped export/evidence, GitHub retry and lease recovery tests, doctor checks, and SQLite backup restoration. Keep one web process and one worker on a local persistent volume.
- [x] Retrieval regression suite and an opt-in matched Claude Code runner. CommonJS holdout exposed an extraction gap; results and methodology are in [EVALUATION.md](EVALUATION.md).

### Launch gates

GitHub OAuth, private App installation and delivery recovery still need confirmation with a registered live App. Linear was tested with GraphQL fixtures; connect a restricted key to validate it against the target workspace. Docker tooling was unavailable on the development host, so build and smoke-test the image at the deployment target. No paid coding-agent comparison was run. The operator runbook is in [README.md](docs/operator-guide.md#deploy-a-public-beta).

## Next milestones

### Persistent development context

The first workflow covers budgeted project orientation, persistent session findings, indexed handoff freshness, human-reviewed durable knowledge, and navigation from knowledge gaps to focused investigations. Scripted MCP reconnects verify protocol and persistence, not model performance. Keep matched agent measurements, retention policy beyond explicit deletion, and large concurrent workloads as separate release gates.

### Developer preview gates

- [x] Exercise live folder indexing, MCP task retrieval, revision-bound test reporting, and human review as one workflow.
- [x] Share a bounded change-impact report across the web, CLI and MCP, with stale evidence and possible drift called out separately.
- [x] Compare lexical, structural and local BGE retrieval against an expanded holdout at equal budgets.
- [x] Validate the offline four-condition coding-agent harness and prepare Windows/Linux CI and release documentation.
- [ ] Verify task retrieval in each supported coding client and run the matched agent effectiveness experiment with approval.
- [ ] Approve a license and publication refs, verify the hosted container and live GitHub App, and validate packaged installation on supported platforms.

### Large local projects and indexing experience

- [x] Durable live indexing jobs with a filesystem manifest, bounded parser workers, checkpoints, and atomic publication.
- [x] Dedicated indexing screen and activity links; real stage counters, background continuation, pause, cancel, resume and retry.
- [x] Per-project directory scope, source budget, CPU concurrency, and a paged, searchable first atlas view for large projects.
- [x] Targeted refresh for modified, new and deleted files with reverse-import and specifier-key invalidation, verified against full rebuilds; persisted follow-up jobs, one job per project, exponential failure backoff.
- [x] Batched initial publication on a hidden row (concurrent edits wait about 1 s instead of the whole publication); determinate publication progress, time-remaining estimate, automatic transition to the atlas. Measurements to 100,000 files in [LOCAL-PERFORMANCE.md](LOCAL-PERFORMANCE.md).
- [x] Committed Git revisions (HEAD, branches, tags, commits) and ZIP archives run on the staged engine through streaming providers, with the same jobs, budgets and progress screen; committed projects follow their ref.
- [x] Stage GitHub synchronization in the hosted worker, with repository-relative scope and a rate-limit checkpoint test. Verify with a live installed App before rollout.
- [x] Share targeted dependency invalidation with committed Git and GitHub refreshes after the tree comparison.
- [x] Measured the graph at 40,000 concepts (49 FPS in a dev build) and shipped a compact graph payload; a GPU renderer was not justified by the profile (recorded in GRAPH-PERFORMANCE.md before the architecture explorer, in Git history).
- [x] Columnar graph payload (17.3 → 5.5 MB JSON at 40,000 concepts) measured in a production build: 6.0 MiB decoded, first node 2.35 s, 50 FPS.
- [x] Overview-first graph, whole-repository search, versioned viewport tiles, paged areas, and scoped neighbourhoods and paths.
- [x] Interruptible camera controls, spatially stable semantic zoom and neighbourhood expansion, and graph Back/Forward with camera restoration.
- [x] Diagnosed graph drag cost (GPU raster of an un-promoted viewport) and fixed it with a pan-only compositor layer; 28 → 60 FPS at 100,000 concepts.
- [x] Hierarchical, bounded area cards with sections and blocks from real directories, per-area semantic zoom, per-area tiles, side-aware link routing with a link budget, and DOM churn at level changes cut from about 16,000 to 450 mutations. Validated on synthetic fixtures and on a private 16,031-concept monorepo, which is not reproducible. Superseded by the architecture explorer below; the record is in Git history.
- [x] Architecture explorer: one bounded scope at a time with drill-down, breadcrumbs and history; ELK Layered with orthogonal routing chosen after comparing ELK, Dagre and Graphviz on real repositories; Systems, Dependencies (1–3 hops, cycles, paths), Behavior and Impact perspectives; an edge inspector with evidence, origin and graph version. 60 fps pan and zoom at 100,000 concepts, without a GPU requirement ([GRAPH-PERFORMANCE.md](GRAPH-PERFORMANCE.md)).
- [ ] Explorer follow-ups: cold overview at 100,000 concepts (about 4.5 s after a server start); search results p95 at 100,000; the first Graph departure in a fresh browser process (130–165 ms); phone zoom controls overlapping the map.
- [ ] Profile sustained interaction on physical touch devices and large, densely connected real repositories.
- [x] Optional local semantic retrieval ([SEMANTIC.md](SEMANTIC.md)): bge-small-en-v1.5 via ONNX Runtime in Node, consent-gated downloads, content-hashed incremental vectors, background scheduling, calibrated CPU/DirectML/WebGPU selection, hybrid rank fusion in task context, and settings.
- [ ] Faster semantic indexing for very large repositories (about 13–17 concepts/s on a laptop CPU) and evaluation on repositories written by someone other than the ranking's author.

### Local-first developer experience

- [x] Live folders and selected files, immutable ZIP imports, committed/GitHub compatibility, and in-place conversion to live mode.
- [x] Windows native picker and path fallback, scope preview, automatic indexing with pause/resume, and historical source comparison.
- [x] Project-scoped MCP configuration adapters, approval and rollback, project-root resolution, and launcher diagnostics separated from client handshakes.
- [x] Structural project landing and focused enrichment task using existing review proposals.
- [ ] Package a desktop release and add native dialogs for macOS/Linux, drag-and-drop, project relocation, and richer recent-project history.
- [ ] Verify each installed client and IDE against isolated configurations; add Windsurf and supported enrichment launch/resume affordances.
- [ ] Expand polyglot discovery, upstream-relative indexing, and large-scope preview; profile filesystem hashing and graph update costs before adding caches.

Validation used scratch projects and SQLite databases. Browser checks covered import, automatic updates, indexed versus
working-tree evidence, and Codex configuration approval and launcher diagnostics. The Windows native file chooser was
available in the UI but its selection interaction was not exercised. The managed stdio handshake and revocation were
tested with the MCP SDK. Installed Claude Code 2.1.332 reported pending project approval; OpenCode 2.4.3 did not list the
local MCP server in standalone mode even after its own CLI wrote an equivalent entry. Neither was counted as a connected
client. No paid model calls or live validation against private repositories were performed.

- [ ] Live verification with a registered GitHub App: sign-in, organization installation, private repository sync, push and merged-PR webhooks, rename and uninstall events. Build and run the container image.
- [ ] Measure agent outcomes, not just retrieval: run matched tasks with and without Sembrel in Claude Code/Codex and compare files read, tokens, and correctness. Add evaluation repositories written by someone other than the ranking's author.
- [ ] Expand verification to CI identity federation and independent verification review policies.
- [ ] Cross-repository MCP grants, richer journey/API-contract views, and Linear OAuth plus event-driven refresh where needed.
- [ ] Hosted scale-out: async `Store` for PostgreSQL, shared rate limiting, job supervision and alerting, data retention policies, OAuth-based remote MCP.
- [ ] Accessibility review with assistive technology; keyboard focus management across all dialogs and menus.

### Delegated knowledge operations

- [x] Explicit local full-access grants, expiry, revocation, protected concepts, human draft reservations and atomic batches.
- [x] Bounded indexed source and architectural inspection, delegated review, enrichment receipts and guarded individual undo.
- [ ] Evaluate local embedding-assisted duplicate ranking and richer historical file manifests.
- [ ] Develop safe compensating undo for merges and proposal decisions; keep human intervention for conflicts.

### Intrinsic code intelligence

- [x] Per-file symbol and behaviour analysis for TypeScript and JavaScript, cached by blob.
- [x] Cross-file call, inheritance and registration resolution with explicit resolution levels.
- [x] Entry points, source-ordered behavioural paths, subsystems, feature candidates, patterns and candidate invariants with evidence.
- [x] Incremental refresh, persistence across restarts, CLI, web view, read-scope MCP tool and briefing section.
- [x] Cold-start benchmark on an unpublished fixture (conditions A–D, counterfactual, incremental).
- [x] Delegated batches accept one starting revision per concept; evidence-only updates keep human approval.
- [ ] Type-checker-backed resolution for untyped receivers, project references and generics.
- [ ] Symbol-level embedding representations and a benchmark of code-aware embedding models. Not started; no model was evaluated.
- [x] Archive the completed portion of the frozen Analyzer 6 Windows evaluation and record the missing combinations.
- [x] Verify the [hosted smoke](docs/cognition-evaluations.md) and run the focused historical comparison.
- [x] Compare declarative guarded mutation with Analyzer 5 on an authored cross-file fixture, including a callee edit and opposing scenarios.
- [x] Track lexical identity and demonstrate reuse over two storage forms with one rule, plus an alias-sensitive composition.
- [x] Acquire version-pinned keyed collection contracts and demonstrate data-only knowledge changes in the same interpreter.
- [x] Resolve one previously blocked upstream receiver and measure acquisition and grounding on a separately frozen transfer set.
- [x] Model callable activations, captured cells and completion exits, and measure staged progress on a frozen callable transfer set.
- [x] Interpret source-mapped Hermes IR through a frontend-independent interface with autonomous inquiry, and score it once on a frozen upstream holdout.
- [x] Run the hosted JSIR probe and compare its region IR on the same fixtures.
- [x] Return the independent holdout review, then compare it with the frozen labels and rescore under both label sets. (AI-assisted review; [reconciliation](docs/checkpoint-4-reconciliation.md).)
- [ ] Obtain human expert review of the frozen and adjudicated `ir-transfer-1` labels.
- [x] State hit, value and identity readings on every reuse claim, and replace closed-world contradictions on unresolved receivers with may-stores or coverage gaps. Evaluate on new cases. ([Checkpoint 5](docs/epistemic-reasoning.md), evaluator-only.)
- [x] Compose guarded assignment attempts, argument identity and explicit exits across resolved procedures. Publish an optional read-only inquiry over published source and test transitive summary invalidation. ([Checkpoint 6](docs/behavioral-summaries.md).)
- [x] Reuse bounded derived summaries across processes with published-blob and semantic-profile checks. ([Checkpoint 7](docs/persistent-semantic-intelligence.md).)
- [x] Discover and freeze symbolic behavioral abstractions in an offline research lane. Measure conditional transfer, confusable controls and supporting blob invalidation. ([Checkpoint 8](docs/concept-formation.md).)
- [x] Consolidate the revision-aware read inquiry, with an opt-in open-world contract evidence view and a frozen integration comparison. ([Checkpoint 9](docs/cognition-final.md).)
- [x] Persistent background analysis with pause and resume, revision-gated retrieval, and progressive Understanding.
- [x] Bounded conditional function outcomes in Understanding, CLI and MCP, with source evidence and explicit stop reasons.
- [x] One-depth effect composition and bounded intrinsic inquiry with supporting, opposing and unresolved evidence.
- [x] Bounded multi-depth composition, short-circuit branch constraints and guarded-mutation inquiry.
- [x] Frozen upstream source pilot for conditional behavior, effects and uncertainty.

### Post-Cognition research

- [ ] Seek human review and independently authored positive transfer before exposing learned abstractions.
- [ ] Validate platform-specific compiler integrity, isolation and source attribution before reconsidering product access to Hermes.
- [ ] Validate summary composition on independently selected code. Investigate heap footprints, callback retention, convergent loop and recursion summaries, and finer-grained invalidation.
- [ ] Obtain human expert review of the pre-registered `claims-1` labels, then evaluate on a fresh, independently authored claim set.
- [ ] Flow-sensitive escape analysis, conjunctive and producer-side conditions, and incremental reuse of claim analysis across edits.
- [ ] Acquire `Function.prototype.call`/`apply` contracts, summarize loops by widening, and evaluate candidate cross-module edges without treating them as guarantees.
- [ ] Compare documentation, compiler and source-derived acquisition on independently selected operations and versions.
- [ ] Expand the semantic subset for closures, library and dynamic dispatch. Evaluate inquiry and composition on a fresh, independently reviewed split.
- [ ] Broader state and library effects, behavioral schema discovery and persistent budgeted inquiry.
- [ ] Abstract state and exceptional flow, causal and revision comparisons, and evidence-linked Atlas and Explorer integration.
- [ ] Independent conditional-comprehension holdout and matched developer or agent usefulness measurement.
- [ ] Further scale work on repository-wide synthesis, broad structural refreshes, and measuring end-to-end contention and responsiveness across all views.
- [ ] Requirement verification tied to specific test cases and assertions.
- [ ] Independent cold-start fixtures and repositories by other authors; the current fixture was used during development.
- [ ] Languages beyond TypeScript and JavaScript.
