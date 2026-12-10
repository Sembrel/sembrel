# Security and data-integrity audit checkpoint

This checkpoint covers a source review and disposable-database regressions performed on 9 December 2026. It is a bounded audit of the current working candidate, not a claim that all security properties have been established.

## Findings fixed

| Finding | Severity | Root cause | Correction and verification |
| --- | --- | --- | --- |
| Team and account exports could include partially published repositories | High correctness / data-boundary defect | The staged index publishes hidden rows in short transactions, but portable export queried all repositories in a team. The repository export helper also accepted an explicit repository without checking the selected team. | Both selection and row loading require `staging=0`; explicit selection also requires the requested team. The account regression checks automatic omission, refusal of staged and foreign selectors, and availability after publication. |
| MCP could read unpublished rows through an explicit repository ID | High correctness / publication-boundary defect | Server construction accepted `Store.workspace`, which intentionally exposes rows to internal indexing code. Per-tool authorization did not independently check publication. Credential lookup joined a repository without a publication predicate. | Server construction and every tool invocation require a published repository; credential issuance and authentication do too. The account regression checks a connected session after the repository becomes staged, new connections and credentials, and resumed visibility after publication. |
| Explicit CLI repository selection could disclose unpublished knowledge | High correctness / publication-boundary defect | Lists hid staged rows, while `--workspace` called the unrestricted internal workspace accessor. | The shared CLI selector checks publication before dispatch. Disposable regressions exercise `status`, `search`, and `intelligence overview` with an explicit staged ID. |

These defects exposed incomplete source revisions to an otherwise authorized team or local operator. The tested export helper also lacked a defensive tenant predicate, although the HTTP export route already authorized the explicitly selected repository. No cross-tenant HTTP exploit was established. Internal indexing retains access to `Store.workspace`; its staging access is required for publication and was not globally removed.

## SQL review

Reviewed dynamic query construction in `core/portable.ts`, `core/service.ts`, `core/accounts.ts`, `core/linear.ts`, `core/store.ts`, `core/sessions.ts`, `core/coverage.ts`, `core/briefing.ts`, `core/intelligence.ts`, `core/intelligence-synthesis.ts`, `core/knowledge-inspection.ts`, `core/behavior-summary-cache.ts`, and the publication portion of `core/index-engine.ts`. Reviewed the investigation builder query sites while the parent audit owned changes to that file.

Values at those reviewed sites use SQLite parameters. Dynamic identifiers and SQL fragments are selected from internal table/column lists or fixed branches. Portable import filters columns against actual schema columns before constructing insertion statements and forces `workspace_id` to the new repository. Its import runs inside one write transaction. Bounded coverage and summary lookups guard empty lists or use `json_each(?)`; the revised investigation/search disjunctions guard empty token lists. No additional reproducible SQL injection or ordinary-input SQL syntax exception was found in this slice. This is a review of the listed paths, not a proof over every possible database state or all query sites in the application.

## Other boundaries reviewed

- Browser mutations enforce allowed host, exact application origin, JSON content type, session identity, and repository/team role. Existing account tests cover outsiders, membership loss, role restrictions and scoped credentials. New publication tests check both owner and outsider reads of a staged repository.
- Local source reads validate the repository-relative path and registered root, refuse links/junctions, compare descriptor identity and size before reading, and reject changes during reads. Existing local/indexing tests exercise retained evidence, scope, refresh, watcher recovery and malformed ZIP paths.
- Git reads use an absolute executable, neutral working directory, immutable object IDs, disabled fsmonitor/replace objects/lazy fetch, and argument arrays. This review and its synthetic tests did not execute indexed repository code.
- Source-derived claims remain in derived tables and do not approve or mutate authored knowledge. The reviewed behavioral cache checks profile, content digest, workspace-scoped dependency vector and publication generation before reuse/write.
- Optional provider interpretation only accepts a connected public GitHub repository, rechecks live public visibility, sends a bounded derived observation, validates quoted support and records proposals for review. Intrinsic investigation needs no external provider. No live model or private-repository request was made in this audit.
- Published source/derived redaction is pattern based. It cannot guarantee discovery of arbitrary embedded secrets. Existing disclosure regressions verify a synthetic AWS-shaped value and opaque string values; broader secret formats remain a limitation.

## Validation recorded

- `node --test tests/accounts.test.ts`: 5 passed, 0 failed (includes the new export, CLI and MCP publication regression).
- `node --test tests/indexing.test.ts tests/local.test.ts tests/delegation.test.ts`: 23 passed, 0 failed. This covers atomic/interruptible indexing, targeted/full equivalence, cancellation, immutable evidence, ZIP traversal rejection, local watcher recovery, managed configuration and delegated permission/revision checks.

Full type checking, linting, production build and the complete test suite remain part of the parent release gate. These focused results do not replace those checks.

## Remaining verification limits

No live GitHub OAuth/App installation, live Linear workspace, external model provider, packaged application, container, sustained multi-user deployment or physical filesystem-race stress test was performed here. HTTP authorization was inspected and exercised with synthetic accounts; formal completeness over every API action and every future action addition is not established. The new regressions deliberately create staged rows in a disposable database; real long-running publication races remain covered by the separate indexing suite rather than a concurrent export/load stress run.
