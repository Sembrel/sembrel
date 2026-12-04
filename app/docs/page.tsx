import Link from "next/link";
import { ArrowRight } from "lucide-react";
import { Lockup } from "../ui.tsx";

export const metadata = { title: "Documentation" };

const sections = [
  ["start", "Get started"], ["migration", "Upgrade from Sema"], ["concepts", "Knowledge model"], ["github", "GitHub App"], ["agents", "Coding agents"],
  ["capture", "Agent capture"], ["coverage", "Verification"], ["linear", "Linear"], ["remote-mcp", "Remote MCP"], ["cli", "CLI"], ["semantic", "Model providers"],
  ["self-hosting", "Self-hosting"], ["limits", "Usage and limits"], ["security", "Security and privacy"],
] as const;

export default function Docs() {
  return <div className="docs-shell">
    <header><Link href="/about" className="brand" aria-label="Sembrel documentation"><Lockup height={20} /><span className="docs-crumb">Docs</span></Link>
      <Link href="/" className="button">Open Sembrel <ArrowRight size={14} /></Link></header>
    <div className="docs-layout">
      <nav aria-label="Documentation">{sections.map(([id, label]) => <a key={id} href={`#${id}`}>{label}</a>)}</nav>
      <main>
        <div className="title-block">
          <h1>Documentation</h1><p>From a repository to reviewed, source-backed context your coding agents can use.</p></div>

        <section id="start"><h2>Get started</h2>
          <p><strong>Hosted:</strong> sign in with GitHub. You get a personal workspace; create a team workspace to collaborate. Install the Sembrel GitHub App from <em>GitHub</em> in the sidebar and choose a repository. Analysis starts automatically.</p>
          <p><strong>Local (single operator):</strong> requires Node.js 24+ and Git.</p>
          <pre>{`npm ci\nnpm run sembrel -- key        # prints the access key\nnpm run build\nnpm run local -- --production # http://127.0.0.1:3000`}</pre>
          <p>Unlock with the key, then open a local folder, selected files, a ZIP, a committed Git checkout, or the Fieldnotes sample.</p></section>

        <section id="migration"><h2>Upgrade from Sema</h2>
          <p>Existing local installations reuse <code>.sema/sema.sqlite</code> in place, together with its key, cache, and indexed knowledge. Keep your existing database path and hosted secrets when upgrading. You can check the active path with <code>npm run sembrel -- doctor</code>.</p>
          <p>The previous <code>sema</code> command, <code>SEMA_*</code> settings, and MCP configurations continue to work. New commands and configuration use <code>sembrel</code> and <code>SEMBREL_*</code>. In <em>Agents</em>, use <em>Repair</em> to preview and approve an update to a managed connection, or <em>Roll back</em> to restore its backup.</p>
        </section>

        <section id="concepts"><h2>Knowledge model</h2>
          <p>A <strong>workspace</strong> holds repositories and members. Each <strong>repository</strong> has a product model of <em>features</em> (what users can do), <em>systems</em> (how it is built), <em>requirements</em> (what must stay true), and <em>decisions</em> (why). Entities carry a stable ID, revisions, relationships, and source evidence pinned to a Git blob and commit.</p>
          <p>Sembrel keeps three things apart: <em>observed</em> behavior extracted from code, <em>intended</em> behavior written by people, and <em>verification</em> (a person confirmed this revision). Sync updates observations through review and never rewrites intent. Agent submissions are proposals until a member accepts them, and accepted agent knowledge still starts unverified.</p></section>

        <section id="github"><h2>GitHub App</h2>
          <p>Register one GitHub App per Sembrel installation (Settings → Developer settings → GitHub Apps):</p>
          <ul>
            <li><b>Callback URL:</b> <code>{"{SEMBREL_PUBLIC_URL}"}/api/github/callback</code>. Leave “Request user authorization during installation” off; keep “Expire user authorization tokens” on.</li>
            <li><b>Setup URL:</b> <code>{"{SEMBREL_PUBLIC_URL}"}/api/github/setup</code>, with “Redirect on update” on.</li>
            <li><b>Webhook URL:</b> <code>{"{SEMBREL_PUBLIC_URL}"}/api/github/webhook</code> with a random secret of at least 24 characters.</li>
            <li><b>Repository permissions:</b> Contents: read, Pull requests: read, Metadata: read. No account or organization permissions.</li>
            <li><b>Events:</b> Push, Pull request, Repository. Installation events are delivered automatically.</li>
          </ul>
          <p>Generate a private key, store it outside the project, and set the <code>SEMBREL_GITHUB_*</code> variables listed in <code>.env.example</code>. Run <code>npm run worker</code> beside the web process. In local mode use <code>http://127.0.0.1:3000</code> as the base and expose only <code>/api/github/webhook</code> through HTTPS.</p>
          <p>Repository selection uses your own GitHub authorization, so you can only connect repositories you can see through an installation. Syncs use one-hour, read-only installation tokens scoped to a single repository. Pushes and merged pull requests queue an incremental sync of the tracked branch; the worker always reads the branch’s current tip, so duplicate or out-of-order deliveries cannot roll knowledge back. Renamed repositories are followed by ID. Deleted repositories, uninstalled Apps, and removed repository access stop sync and show the reason; knowledge is kept until you delete it. Use <em>Diagnose</em> on the GitHub page to check access, repository, branch, and worker step by step.</p></section>

        <section id="agents"><h2>Coding agents</h2>
          <p>Open <em>Agents</em> for copy-ready configuration. Project-scoped setup supports Claude Code, Codex, Cursor, OpenCode, and VS Code with Copilot. Review the proposed file change before approving it. You can also register stdio manually:</p>
          <pre>{`claude mcp add --transport stdio --scope local sembrel -- node /abs/sembrel/bin/sembrel.js mcp --workspace ID --db /abs/sembrel.sqlite --read-only\ncodex mcp add sembrel -- node /abs/sembrel/bin/sembrel.js mcp --workspace ID --db /abs/sembrel.sqlite --read-only`}</pre>
          <p>Preview optional guidance so the agent consults Sembrel before changing behavior. To install it, rerun the command with <code>--approve</code> and the preview fingerprint. Existing instructions are backed up.</p>
          <pre>{`npm run sembrel -- agents install claude /path/to/project   # CLAUDE.md\nnpm run sembrel -- agents install codex  /path/to/project   # AGENTS.md\nnpm run sembrel -- agents install cursor /path/to/project   # .cursor/rules/sema.mdc`}</pre>
          <p><code>get_task_context</code> is the starting point. It returns budgeted features, systems, requirements, decisions, constraints, discrepancies, tests and files. Each entry says whether it is <em>approved</em>, <em>unreviewed</em>, or <em>extracted</em>, and whether its source changed. Pass <code>explain: true</code> for matching reasons. Use <code>expand_context</code> on omitted references. Structural retrieval works without embeddings. When local semantic retrieval is ready, the response reports the hybrid mode and inference backend.</p>
          <p>Use <code>get_change_impact</code> with <code>detail: true</code> to see mapped dependencies, linked intent, tests and drift signals. Include the tested Git commit or live snapshot in <code>report_test_results</code>.</p></section>

        <section id="capture"><h2>Agent capture</h2>
          <p>With proposal access (stdio without <code>--read-only</code>, or a “read and propose” credential), agents can submit:</p>
          <ul>
            <li><code>propose_entity</code> / <code>record_decision</code> — new requirements, features, systems, or decisions with cited indexed paths and a rationale.</li>
            <li><code>propose_link</code> — e.g. a requirement <em>tested by</em> a test file.</li>
            <li><code>report_discrepancy</code> — code that appears to contradict approved intent.</li>
            <li><code>propose_knowledge_update</code> — revised wording for an existing entity.</li>
            <li><code>record_work</code> — what changed and why. Kept as attributed history on the entities involved.</li>
            <li><code>refresh_evidence</code> — re-index the latest commit.</li>
          </ul>
          <p>Every submission records the client and credential that sent it. Proposals appear in <em>Changes</em>; nothing alters the model until a member accepts it.</p></section>

        <section id="coverage"><h2>Requirements verification</h2>
          <p>Open a requirement in <em>Coverage</em> to see linked implementation, test associations, and recorded outcomes, or to record a manual check. People approve the intended behavior separately. A passing result is evidence for its specific check; Sembrel does not run tests or certify correctness. When relevant indexed blobs or the requirement text change, prior results can go stale.</p>
          <p>CI can POST to <code>/api/verification</code> with a repository-scoped read-and-propose credential in the bearer header and JSON containing <code>format</code> (<code>junit</code> or <code>json</code>), <code>report</code> as a string, the full Git <code>commit</code> SHA, and an optional <code>runUrl</code>. Sync that commit before reporting it. Associate tests explicitly, or include <code>[req: REQUIREMENT_ID]</code> in the testcase name. Coding agents can call <code>report_test_results</code>.</p></section>

        <section id="linear"><h2>Linear</h2>
          <p>In Linear’s security settings, create a read-only API key restricted to the teams you intend to share. A Sembrel workspace admin enters it in <em>Linear</em> and selects a project and the specific issues to share. Workspace members can read saved issues; admins can refresh them. The encrypted key stays server-side. Disconnect removes stored credentials and saved issues; revoke the source key in Linear to invalidate it there.</p>
          <p>Link an issue to knowledge or propose a requirement using an exact excerpt from its description. A person must review it in <em>Changes</em>. On a tracked GitHub branch, merged pull requests that reference a shared issue identifier appear with that issue. Issue workflow and status remain in Linear.</p></section>

        <section id="remote-mcp"><h2>Remote MCP</h2>
          <p>Hosted installations serve Streamable HTTP at <code>{"{SEMBREL_PUBLIC_URL}"}/api/mcp</code>. Create a credential in <em>Agents</em>: it is scoped to one repository, expires in 7–90 days, can be read-only or allow proposals, and stops working when its creator leaves the workspace. Clients send it as a bearer token; browser-origin requests are rejected.</p>
          <pre>{`claude mcp add --transport http sembrel https://your-host.example/api/mcp --header "Authorization: Bearer $SEMBREL_MCP_TOKEN"\ncodex mcp add sembrel --url https://your-host.example/api/mcp --bearer-token-env-var SEMBREL_MCP_TOKEN`}</pre>
          <p>OAuth-based MCP discovery is not implemented; clients must be able to send a bearer header.</p></section>

        <section id="cli"><h2>CLI</h2>
          <pre>{`sembrel task "Let authors publish drafts" --budget 1200 --workspace ID\nsema expand ID path/to/file.ts --workspace ID\nsema coverage --status stale --workspace ID\nsema sync --workspace ID\nsema export out.json --team ID      sembrel import out.json --team ID\nsema backup /backups/sembrel-2026-12-02.sqlite\nsema doctor`}</pre>
          <p>Add <code>--json</code> for machine-readable output and <code>--db</code> to choose a database.</p></section>

        <section id="semantic"><h2>Model providers</h2>
          <p>Optional. Sembrel is fully usable with deterministic extraction and agent-supplied interpretations. An operator can configure OpenAI or Anthropic for explicit, per-entity analysis of <em>public</em> GitHub repositories only. Sembrel sends only the derived observation, never source files or private content, validates the structured response and its quoted evidence, caches by evidence revision, and enforces both an installation-wide and a per-workspace daily estimate.</p>
          <pre>{`SEMBREL_SEMANTIC_PROVIDER=openai\nSEMA_SEMANTIC_MODEL=your-structured-output-model\nSEMA_SEMANTIC_API_KEY=...\nSEMA_SEMANTIC_DAILY_MICROS=250000\nSEMA_SEMANTIC_INPUT_USD_PER_MTOK=...\nSEMA_SEMANTIC_OUTPUT_USD_PER_MTOK=...`}</pre></section>

        <section id="self-hosting"><h2>Self-hosting</h2>
          <p>The image runs the web app or the worker; both share a SQLite database on a persistent volume. Copy <code>.env.example</code> to <code>.env.production</code>, put the App key in <code>./secrets</code>, then:</p>
          <pre>{`docker compose up -d --build\ncurl -fsS https://your-host.example/api/health`}</pre>
          <p>Terminate TLS at a reverse proxy, forward to <code>127.0.0.1:3000</code>, and set <code>SEMBREL_TRUST_PROXY=1</code>. Run <code>npm run doctor</code> (or <code>node bin/sembrel.js doctor</code> in the container) to validate configuration. Health returns 503 when configuration is invalid or the schema is not current.</p>
          <p><strong>Backups:</strong> <code>sembrel backup FILE</code> writes a consistent copy with SQLite’s <code>VACUUM INTO</code> while the app runs. Schedule it and copy the file off the host. To restore, stop both processes, replace the database file, and start them; migrations run on open. <code>sembrel export</code> produces a portable JSON bundle per workspace (knowledge, revisions, provenance, review state) for moving between installations.</p>
          <p><strong>Scale:</strong> one web process and one worker per database on the same host and a local persistent volume. Rate limits are kept in process memory. Configure the correct <code>SEMBREL_TRUSTED_PROXY_HOPS</code> and prevent direct access to the application port. See the repository README for the full public launch checklist.</p></section>

        <section id="limits"><h2>Usage and limits</h2>
          <p>Sembrel meters repositories, files analyzed, syncs, agent requests, and estimated model spend per workspace per UTC day. Hosted installations apply default limits that the operator can change with <code>SEMBREL_LIMIT_*</code> variables or per-workspace entitlements. Local installations are unlimited unless configured. Settings shows today’s usage. There is no billing during the beta.</p></section>

        <section id="security"><h2>Security and privacy</h2>
          <ul>
            <li>Every browser and API request is authorized by workspace role (owner, admin, member, viewer). People outside a workspace receive “not found”.</li>
            <li>Sessions are random tokens stored as SHA-256 digests and revoked on sign-out, membership removal, and account deletion. Mutations require same-origin JSON requests.</li>
            <li>GitHub user tokens are kept only in an encrypted, HTTP-only cookie for at most an hour; installation tokens are minted per repository and never stored.</li>
            <li>Repository content and agent submissions are untrusted evidence. Sembrel never executes repository code and labels agent-sourced content.</li>
            <li>Hosted installations cannot import server file paths. Private repository content is never sent to model providers.</li>
            <li>Deleting a repository or workspace removes its knowledge from the active database. Account deletion removes personal workspaces and leaves shared workspaces with other owners intact. Backups follow the operator’s retention policy. Exports exclude credentials and server checkout paths.</li>
          </ul></section>
      </main>
    </div>
  </div>;
}
