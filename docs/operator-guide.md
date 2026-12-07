# Sembrel operator guide

[Project overview and quick start](../README.md)

## Modes

| | Local (default) | Hosted |
| --- | --- | --- |
| Sign-in | Installation access key | GitHub |
| People | One operator | Personal and team workspaces, invitations, owner/admin/member/viewer |
| Repositories | Live folders and files, ZIP archives, committed checkouts, and GitHub | GitHub |
| Agents | stdio MCP; optional remote MCP | Remote MCP with scoped credentials |
| Network | Loopback only; optional webhook/MCP ingress | Behind an HTTPS reverse proxy |

Both modes use the same code, schema, and authorization checks. Local installs are a single "Local" workspace owned by the
local operator.

## Run locally

Requires Node.js 24+. Git is optional for live folders and files; install it to index committed local snapshots.

```sh
npm ci
npm run sembrel -- key         # access key for the browser
npm run local               # development on http://127.0.0.1:3000, with automatic indexing
```

Unlock with the key, choose **Open a local project**, and use **Open folder**, **Open file**, **Open multiple files** or
**Import ZIP** on Windows. The dialogs are native and run on the same machine as the loopback Sembrel web server. The absolute
path fallback works on macOS and Linux too. Use **Preview scope** before opening a large folder. Reopen an indexed project from
the project switcher. You can also connect GitHub or explore the Fieldnotes sample.

- **Live files** is the default. It reads the actual files on disk, including untracked and unstaged changes. Indexing keeps the
  last successful snapshot if the location is unavailable. In **Settings**, pause or resume automatic indexing; use **Check
  for changes** to rescan immediately. Choose **Use live files** to convert a committed checkout in place.
- New live projects use the persistent indexing queue. Leave the progress screen and return later through **Indexing activity**.
  Pause, resume, retry, or cancel from the job page. **Indexing scope and budget** sets directories and limits before opening;
  **Settings → Indexing performance** can apply new preferences and reindex an existing live or committed project.
- **Source evidence** shows the cited revision. For a local file, compare the indexed excerpt with current disk contents,
  copy either path, reveal the file, or open the current file at the cited line in a detected VS Code or Cursor installation.
- For a production local run, use `npm run build` then `npm run local -- --production`. `npm run dev` and `npm start` still
  start the web server alone; use `npm run index:local` for the job queue and `npm run watch:local` for filesystem updates.
  Fresh installations use `.sembrel/sembrel.sqlite`. Existing installations reuse `.sema/sema.sqlite`. Set
  `SEMBREL_DB` to an absolute path to select an installation.

## Deploy a public beta

The GitHub worker stages analysis in SQLite and keeps the previous searchable revision available until publication. Repository
admins can adjust GitHub-relative directories, file and byte budgets, and parser workers in **Settings → Indexing performance**.
GitHub's REST rate limits can delay a large initial sync. The connection page shows its stage and next retry time.

1. Use one host with persistent local storage and configure an HTTPS reverse proxy for your Sembrel domain. Forward to `127.0.0.1:3000`, preserve the original `Host`, and append the client IP to `X-Forwarded-For`. Do not expose the upstream port directly. For one proxy, set `SEMBREL_TRUST_PROXY=1` and `SEMBREL_TRUSTED_PROXY_HOPS=1`.
2. In GitHub **Settings → Developer settings → GitHub Apps**, create an App with **Contents: Read**, **Pull requests: Read**, and **Metadata: Read**. Subscribe to **Push**, **Pull request**, and **Repository**; installation events are automatic. Leave “Request user authorization during installation” off, keep token expiration on, and turn on “Redirect on update” for the setup URL.
   - Callback: `https://YOUR_HOST/api/github/callback`
   - Setup: `https://YOUR_HOST/api/github/setup`
   - Webhook: `https://YOUR_HOST/api/github/webhook` (Active). Generate a dedicated webhook secret, e.g. `openssl rand -hex 32`.
3. Copy `.env.example` to `.env.production`. Set `SEMBREL_MODE=hosted`, `SEMBREL_PUBLIC_URL=https://YOUR_HOST`, `SEMBREL_DB=/data/sema.sqlite`, the proxy settings, and `SEMBREL_SECRET` (a **separate** random value, e.g. `openssl rand -hex 32`). Set the App slug, client ID, client secret, callback URL and the exact webhook secret in `SEMBREL_GITHUB_*`. Generate an App RSA private key in GitHub; put it at `./secrets/sembrel-app.pem` on the host and set `SEMBREL_GITHUB_PRIVATE_KEY_FILE=/secrets/sembrel-app.pem`. Give the container user (UID `10001`) read access and restrict access to the operator and service. Keep real values and the key out of version control.
4. Run `docker compose up -d --build`, `docker compose exec web node bin/sembrel.js doctor`, and `curl -fsS https://YOUR_HOST/api/health`. Confirm the database and worker checks are healthy. For native deployment, use Node 24+ and Git, run `npm ci` and `npm run build`, then supervise `npm start` and `node bin/worker.ts` with the same exported hosted environment, the same absolute `SEMBREL_DB` on local disk, and a host-readable private key path.
5. Before inviting users, sign in with a real GitHub account, install the App on a disposable **private** repository, and select it in **GitHub**. Confirm **Diagnose** and the first snapshot. Push a commit, merge a PR, and check the installation’s **Recent deliveries** and Sembrel’s sync history. Redeliver a webhook and confirm it does not duplicate work. Stop and restart the worker with a queued run and ensure it finishes. Revoke an MCP credential and confirm it is rejected before sharing access. These live checks and the container image still need verification at the target installation.

Back up with `sembrel backup FILE` (consistent copy via `VACUUM INTO`). Use a unique filename on persistent storage, copy the backup off the host, and retain the matching `SEMBREL_SECRET` or local installation key separately to recover encrypted integration settings. To restore, stop the web and worker, move the old database and any `-wal`/`-shm` sidecars aside, copy in the backup, fix ownership, and restart. Confirm health, repository access and sync before restoring traffic. Use `sembrel export` / `sembrel import` for portable knowledge, omitting credentials and server paths.

## Verify and maintain knowledge

- Open **Coverage** to distinguish linked tests, recorded results, and approved intent. Record a manual check from the requirement, or report structured results using `report_test_results` over MCP. CI can post JUnit or JSON to `/api/verification` as `{ format, report, commit, runUrl? }` with `Authorization: Bearer $SEMBREL_MCP_TOKEN` (read-and-propose credential). `report` is a string; `commit` is the full commit SHA from the run. Use `[req: REQUIREMENT_ID]` in the testcase name to say explicitly what it checks; import-based associations count as test evidence rather than explicit behavioral verification. A run against a different indexed revision is retained as history.
- In **Changes**, copy the enrichment prompt into your agent. `start_enrichment` guides the agent through gaps and groups its proposed entities and links for review. Use the maintenance panel to review similar or conflicting knowledge, merge duplicates, and restore archived records.
- Connect **Linear** with a read-only API key restricted to the relevant teams, then share specific issues from a project. Sembrel encrypts the credential at rest and lets workspace members read the selected issues. An issue excerpt can become a review proposal; Linear remains the place to edit the issue. Merged GitHub PRs that include a shared issue identifier are associated automatically. Refresh or unshare issues on demand; this version uses API keys and manual refresh.
- Use the feedback button in the application to report incorrect knowledge, weak retrieval, confusing interactions, or bugs. Workspace admins triage reports in **Settings**.

## Connect a coding agent

In a local project, open **Agents**. Set **Permissions for new connections** and select **Connect** beside Claude Code,
Codex, OpenCode, Cursor, or GitHub Copilot in VS Code. The default is **Read-only**. **Read & contribute** also allows
session and handoff updates, findings, proposals, enrichment, and verification reporting. Durable proposals still require
human review in Sembrel. Review the project-scoped change and select **Approve change**.

For an existing connection, select **Change permissions**, choose the new level, and select **Review change**. Confirm
the current and proposed permissions and select **Approve change**. The managed launcher reads the updated registration
on the next connection. Sembrel invalidates existing managed MCP processes after a change, including after rollback.
Follow the restart and trust instructions for the client in the preview. Keep generated launcher paths out of version
control because they refer to this installation.

**Test connection** uses a standalone MCP client to verify the repository, effective permissions, and knowledge retrieval.
It reports available write workflows without creating sessions, handoffs, or proposals. The agent row separately shows
when a coding client initializes MCP or retrieves task context. To verify inside the coding agent, ask it to call
`get_server_info` and `get_task_context` and refresh the Agents page.

From the terminal, `sembrel connect` lists detected clients for the deepest registered folder containing the current working
directory (when `sembrel` is on `PATH`). From the Sembrel checkout the equivalent commands are:

```sh
npm run sembrel -- connect --project "/path/to/project"
npm run sembrel -- connect claude --project "/path/to/project"
npm run sembrel -- connect claude --project "/path/to/project" --approve PREVIEW_FINGERPRINT
npm run sembrel -- agents install claude /path/to/project   # preview a marked section in CLAUDE.md
npm run sembrel -- agents install claude /path/to/project --approve PREVIEW_FINGERPRINT
```

For **Understand this project with your coding agent**, enable **Read & contribute**. Copy the focused task into the
connected agent, then review the batch in **Change review**. To resume an interrupted investigation from a local handoff,
restart or reload the client and ask it to call `get_server_info`. Then supply the saved handoff and ask the agent to continue
from its last verified findings. Ask it to recheck cited paths against the current index before recording findings or
submitting proposals. You control which findings to record and which proposals to approve.

### Delegate local knowledge management

Open **Connections → Agents → Change permissions** for a managed client. Choose **Full access** and a duration, review
the repository and capability summary, and select **Grant full access**. Reload the client and call get_server_info.
Use manage_knowledge previews before applying batches. Use **Protect from agents** in concept detail for requirements
or decisions that require human edits. Inspect receipts and eligible undo actions in **Change review → History**.
To revoke access, switch the connection to Read-only or Read & contribute, or disconnect it. See the
[full MCP tool matrix](mcp-operations.md) for scope and analysis limits.

### Curate pending proposals

In **Change review → Inbox**, open a proposal and select **Edit**. Use **Observed implementation** for a source-backed
fact and the intended-behavior field for a requirement or architectural decision. Expand **Original source evidence**
to inspect the pinned excerpt while editing. If the source has changed, compare it with the current index and explicitly
refresh or replace its citation before approving.

Select **Save draft** to continue later or have another reviewer inspect the draft. The comparison shows the original
submission and human edits. **Reset to original proposal** restores the original values in the form. Save the reset to
persist it. **Accept with edits** applies the reviewed values and retains the comparison in **History**. New concepts
and edited intent require separate verification.

To consolidate a proposed discovery, choose **Associate with existing concept** in the editor. Sembrel attaches reviewed
citations and relationships and keeps the reviewed wording in History. For repository updates, **Accept evidence-only
updates** rechecks the selected batch against the current index and leaves changed observations for individual review.

Hosted: create a repository-scoped credential in **Agents** and use
`claude mcp add --transport http sembrel https://HOST/api/mcp --header "Authorization: Bearer $SEMBREL_MCP_TOKEN"` or
`codex mcp add sembrel --url https://HOST/api/mcp --bearer-token-env-var SEMBREL_MCP_TOKEN`.

Read tools: `get_task_context`, `expand_context`, `search_knowledge`, `get_coverage`, `get_feature`, `get_system`,
`get_requirements`, `get_decisions`, `get_dependencies`, `get_related_files`, `get_change_impact`, `get_product_overview`.
Proposal tools (people review each one): `record_work`, `propose_entity`, `record_decision`, `propose_link`,
`report_discrepancy`, `propose_knowledge_update`, `propose_interpretation`, `refresh_evidence`.

## Transfer work between clients

Use a disposable project and start Sembrel using `npm run local`. Open the project through the app, wait for indexing, then use **Agents → Connect** to preview and approve a project-scoped connection for both Claude Code and Codex, with proposal access. Do not approve changes to agent files without reviewing the preview. In that project directory, launch the installed clients on your machine:

```sh
claude
# After saving the handoff and exiting Claude Code, launch the second client:
codex
```

Ask the first agent to call `get_project_briefing` with `{"budget":"compact"}`, call `get_task_context` with the task, and start a session with `manage_session` and `{"change":{"operation":"start","title":"Investigate the draft flow","objective":"Trace the draft flow and identify a regression test"}}`. To append findings or verification, use `operation: "record"`, the returned `sessionId`, a `kind` such as `discovery` or `verification`, and concise `content`. Supply indexed relative `paths` and the published `snapshot` so claims can be checked against changes.

Ask the agent to save `operation: "save-handoff"` with the session ID, snapshot, paths, and `data` containing `progress`, optionally `remaining`, `tests`, `uncertainties` and `nextActions`. Durable findings should be submitted separately through the knowledge proposal tools and reviewed by a person in **Change review**. To exercise stale evidence, edit a cited path after saving and let the live watcher publish a new snapshot.

Ask the second agent to call `get_session_context` with `{"handoffStatus":"open"}`, open the result by `handoffId`, read current task context, and verify any stale claims. Use `manage_session` with `operation: "update-handoff"`, `handoffId`, `expectedVersion` and `status: "resumed"` or `"completed"` to track the transition. Restart Sembrel and check **Project context** to verify persistence. Only run a model session if you intend to spend the provider's quota.

Without a model, inspect the same records from the installation's checkout with `npm run sembrel -- briefing --budget compact --workspace ID --json`, `npm run sembrel -- sessions --workspace ID --json` or `npm run sembrel -- handoff HANDOFF_ID --workspace ID --json`. Repository admins can delete a session and its records from **Project context**. An operator can also run `npm run sembrel -- delete-session SESSION_ID --workspace ID` locally. Handoffs are not a transcript export. Everyone authorized to read the repository in Sembrel can read the saved context, so omit secrets and irrelevant private information.

For enrichment, use **Coverage** to generate a focused investigation for a concept or use `get_knowledge_gaps`. Submit observations, inferences, uncertainties, and reproducible verification separately with evidence. No agent needs to be invoked automatically.

## CLI

Use `sembrel impact PATH` to trace an indexed file, or `sembrel impact ID --entity` for a concept.
The same report is available under **Task context → Trace a file or concept** and in MCP with
`get_change_impact` and `detail: true`. It combines mapped dependents, linked intent, and tests and
separates stale evidence from possible drift.

```sh
npm run sembrel -- init "/abs/path/to/project"    # open a live project
npm run sembrel -- index "/abs/path/to/project"   # queue a large live index (local job service required)
npm run sembrel -- index --committed --ref main "/abs/path/to/checkout"  # a branch, tag or commit through the job engine
npm run sembrel -- index --archive "/abs/path/to/project.zip"            # stream a ZIP through the job engine
npm run sembrel -- index-status JOB_ID
npm run sembrel -- preview "/abs/path/to/project"
npm run sembrel -- init --committed "/abs/path/to/checkout"
npm run sembrel -- init --archive "/abs/path/to/project.zip"
npm run sembrel -- enable-live --workspace ID
npm run sembrel -- task "Let authors publish drafts" --budget 1200 --workspace ID   # --retrieval lexical|structural to compare
npm run sembrel -- semantic status                       # optional local semantic retrieval (see SEMANTIC.md)
npm run sembrel -- semantic download bge-small-en-v1.5   # explicit consent: downloads about 35 MB beside the database by default
npm run sembrel -- semantic enable ; npm run sembrel -- semantic calibrate ; npm run sembrel -- semantic index --workspace ID
npm run sembrel -- expand ID core/accounts.ts --workspace ID
npm run sembrel -- coverage --workspace ID
npm run sembrel -- sync --workspace ID
npm run sembrel -- export out.json --team ID ; npm run sembrel -- import out.json --team ID
npm run sembrel -- backup /backups/sembrel.sqlite
npm run sembrel -- doctor
```

Add `--json` for machine-readable output and `--db PATH` to select a database.

### Code intelligence

`sembrel intelligence` prints what Sembrel inferred from source alone: `overview`, `status`, `features`, `subsystems`,
`subsystem KEY`, `patterns`, `invariants`, `entry-points`, `uncertainty`, `search QUERY`, `symbols NAME`, `symbol PATH#NAME`,
`references PATH#NAME`, `path "ROUTE or question"`, `outcomes "PATH#NAME or ROUTE"` and `effects "PATH#NAME or ROUTE"`. The web app shows the same under
**Review → Understanding**. The background worker analyzes published source after indexing and refreshes it after sync.
See [code intelligence](code-intelligence.md).

## Evaluation

`npm run eval` measures task-context retrieval on representative repositories, Sembrel's own source, and separate
holdout tasks. Set `SEMBREL_MODEL_DIR` to a directory with downloaded models to include hybrid runs. Use
`npm run eval -- --out REPORT.md` to save a new report. `npm run eval:agent -- --check` validates the four agent
conditions and their MCP responses without contacting a coding agent. See [EVALUATION.md](../EVALUATION.md) for measured
retrieval results and the explicitly opt-in paid run. Agent effectiveness has not been measured.
`npm run eval:cold` runs the cold-start intelligence benchmark; add `-- --repo PATH` to time a local checkout in a throwaway database.

## Analysis scope

Sembrel honors `.sembrelignore`, `.semaignore`, and `.gitignore` when scanning local folders.
Sembrel skips linked files and directories, common generated and secret paths, detected key material, binary and invalid UTF-8
files, and files over 256 KiB. Folder discovery applies nested `.gitignore` and `.semaignore` patterns, with `.semaignore` last
in each directory. Explicit file selections bypass ignore rules (built-in exclusions still apply). ZIPs are immutable
imports; their entry paths are validated and no files are extracted. ZIP ignore files are not applied. The live job engine
defaults to 125,000 files and 2 GiB on machines with at least 8 GiB RAM, and 50,000 files and 512 MiB otherwise. Set a project
limit in the interface (up to 250,000 candidates or 4 GiB). Disk, dependency size, and relationship safeguards still apply;
an over-budget job does not publish. Committed revisions and ZIPs opened in the interface or with `sembrel index` use the same
engine and budgets. GitHub sync and synchronous `sembrel init --committed` / `sembrel init --archive` still use the in-memory limits: 20,000 files and 128 MiB on local machines with at least 16 GiB RAM, 10,000 files and 64 MiB with 8 GiB,
otherwise (and in hosted mode) 2,500 files and 16 MiB. `SEMBREL_INDEX_MAX_FILES` / `SEMBREL_INDEX_MAX_MIB` override them. Use live files or
`sembrel index` for larger projects.
Sembrel recognizes Next.js file routes, literal router calls, exported JS/TS symbols, relative and repository-configured alias imports, tests, selected package
dependencies, Prisma and SQL declarations, READMEs and ADRs. Other supported languages are indexed as structural files; coverage
outside JS/TS is limited. Extractor upgrades re-extract existing repositories on their next
sync; changes for identical source are applied as attributed revisions, real code changes go through review.

## Checks

```sh
npm test            # unit, integration, authorization, tenant isolation, MCP (stdio + HTTP), migration, retrieval gate
npm run typecheck
npm run lint
npm run build
npm run eval
npm run audit:deps
```

Architecture: [ARCHITECTURE.md](../ARCHITECTURE.md). Status and next steps: [ROADMAP.md](../ROADMAP.md).
Live indexing benchmark: [LOCAL-PERFORMANCE.md](../LOCAL-PERFORMANCE.md).
