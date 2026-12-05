# MCP knowledge operations

## Permission matrix

| Capability | Read-only | Read & contribute | Full access |
| --- | --- | --- | --- |
| Briefing, task context, source, architecture, verification and memory reads | Yes | Yes | Yes |
| Proposals, findings, enrichment, sessions, handoffs and test reports | | Yes | Yes |
| Direct concept and relationship changes, eligible review decisions, bounded atomic batches | | | Yes |
| Read saved human review drafts | | | Yes |
| Modify protected concepts or human review drafts, independently certify a test, issue grants, or manage users | | | |
| Hosted or remote credentials | Yes | Yes | |

Full access is available to explicitly approved managed connections in local mode. Independent stdio launchers and remote bearer credentials keep the existing two scopes. Existing grants keep their scope through the migration. The local operator can grant an hour, a workday, a day, or access until revoked. Change permissions or Disconnect to revoke it. The prior MCP process must reconnect. An expired full-access launcher reconnects as read-only. Repair and rollback do not restore full authority from a prior grant.

Ordinary contributions still require review. An authorized local delegate can apply eligible changes under that grant. The grant approval exposes this policy choice and leaves independently authored repository requirements intact. Lock a requirement or decision in its concept detail to reserve changes for people. Test outcomes reported through MCP remain agent assertions tied to the tested snapshot or commit. Human approval and CI provenance stay separate.

## Tool families

Existing tools retain their names. The original catalog had 17 read tools and 11 contribution tools, including briefings, task context, change impact, sessions and handoffs, proposals, and verification reports. Direct editing, merging, archiving, revision review, and reviewing proposals had web paths. Agents often needed several calls for source, relationships, and tests, and previously could not apply those changes. The expanded catalog contains 21 read tools, 32 contribution tools, and 34 full-access tools.

- **get_server_info** reports the scope, grant expiry, and available workflow categories. Check it once after each reconnect.
- **inspect_knowledge** accepts a query with operation list, get, revisions, compare, or history. List filters include kind, parent, path prefix, verification, archive state, provenance, and citation freshness. History can filter by changeOperation. Exact IDs can retrieve archived merge aliases.
- **inspect_source** accepts a query with operation paths, symbols, ranges, file-structure, or compare-evidence. Ranges accept repository-relative paths, optional blob pins, and line windows. Fetch up to eight ranges and 160 lines per request. Compare-evidence resolves citations from two concept revisions. Reads use published blobs or retained source snapshots, with no working-tree access. A local Git object may be unavailable after garbage collection. Published content without a retained or locally readable blob cannot be expanded by this tool.
- **inspect_review** lists pending, deferred, and decided items. Get returns a scoped capture, update, or interpretation with freshness signals. Full access can inspect saved human drafts. Active human forms reserve the proposal temporarily. The delegate cannot edit or resolve either form of human work.
- **investigate_architecture** groups impact, bounded directed relationship paths, coverage and verification, recent snapshots, review changes since a snapshot, and deterministic maintenance candidates. Path results include edge direction, authored or observed origin, and cited source. Review changes describe recorded proposals, not a complete Git diff. Maintenance candidates are bounded and similarities require judgment.
- **manage_knowledge** accepts requestId, reason, optional session and enrichment run IDs, and 1–12 changes. Leave approval absent to preview; resend the same request with the returned approval to apply. Use @ref to refer to a concept created earlier in the batch. Changes support create, update, link, archive or restore, restore-revision, merge, resolve-proposal, and accept-evidence. To relabel a relationship, remove and add its authored edges in one batch. Body and audit limits apply. Preview and apply both validate the grant, the targeted versions, the current index, and protection. A retry with the same request ID and content returns the same receipt within the grant.
- **manage_enrichment** lists recent runs or completes an agent-owned delegated run, with before/after knowledge dimensions and stated uncertainties. Start through start_enrichment, attach the run ID to batches, and save meaningful session findings and a handoff. Ordinary runs remain proposal-oriented.
- **report_test_results** still accepts a batch of actual observed outcomes and now accepts sessionId. The session event summarizes the attributed report. Results require an explicit tested revision and never certify execution independently.

TypeScript and JavaScript file-structure results use syntax. Names, exports, and call-site spellings are not a resolved call graph. Other languages return indexed paths, excerpts, existing extractor findings, and whatever dependency information was published. There is no cross-file language-server reference index. Common credential formats are redacted from new excerpt reads, and excluded paths are refused. Keep secrets outside index scope; redaction cannot identify every possible secret in arbitrary source text.

## Recovery

Open **Change review → History → Delegated knowledge changes** to filter by adapter, run, session, operation, or date. Open a receipt for previous and applied values, citations, reasons, resulting revisions, and grantor attribution. Administrators can undo an eligible selected create, update, link, archive, or revision restoration when its resulting revision is still current and its dependencies permit it. The reversal creates a new revision and retains the audit. Merge, proposal resolutions, and evidence-review decisions require a compensating human edit. Archived merge aliases preserve the losing concept and its revisions.

Use inspect_source and investigate_architecture to check existing behavior before writing. A repository change can make citations or reported verification stale without changing intended behavior. Re-cite the current blob or report drift for review. Finish runs with remaining uncertainties rather than creating placeholders to increase counts.
