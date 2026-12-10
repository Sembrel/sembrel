#!/usr/bin/env node
import { parseArgs } from "node:util";
import { fileURLToPath } from "node:url";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { basename, dirname, resolve } from "node:path";
import { Store, withStore, databasePath } from "../core/store.ts";
import { installationKey } from "../core/auth.ts";
import { configProblems, mode } from "../core/config.ts";
import { contextForPath, impact, importContent, importRepo, locate, openLiveProject, overview, search, seedDemo, syncRepo } from "../core/service.ts";
import { briefingBudgetInput } from "../core/briefing.ts";
import { sessionContext, sessionReadInput } from "../core/session-input.ts";
import { deleteSession } from "../core/sessions.ts";
import { expandContext, taskContext } from "../core/task-context.ts";
import { changeImpact } from "../core/change-impact.ts";
import { requirementCoverage } from "../core/coverage.ts";
import { connection, manageConnection } from "../core/github/repositories.ts";
import { githubAvailable, githubConfig } from "../core/github/client.ts";
import { createPrivateKey } from "node:crypto";
import { agentTargets } from "../core/agent-instructions.ts";
import { backup, exportTeam, importBundle } from "../core/portable.ts";
import { agentInventory, applyAgent, installAgentInstructions, localClients, previewAgent, projectAt, registeredAgent } from "../core/local-agents.ts";
import { enqueueIndex, enqueueRefresh, indexJob, projectIndexSettings } from "../core/index-jobs.ts";
import { controlIntelligence } from "../core/intelligence-state.ts";
import { briefingWithIntelligence, inspectIntelligence } from "../core/intelligence-synthesis.ts";

const script = fileURLToPath(import.meta.url);

const usage = `sembrel — The knowledge layer for agentic software development.

Repositories
  init [path ...]              Open a live folder or selected source files (defaults to cwd) [--name NAME]
  init --committed [folder]    Index the Git commit at HEAD
  init --archive FILE.zip     Index a ZIP without extracting it to disk
  preview [path ...]           Show the live indexing scope without importing
  index [path ...]             Queue a large live index (use npm run index:local or npm run local)
  index-status ID              Inspect progress and the published project ID
  enable-live                  Switch a committed checkout to live files, preserving history
  demo                         Create the labeled Fieldnotes sample
  workspaces                   List repositories with their workspace and IDs
  sync                         Index changes (GitHub: queue a sync)
  status                       Snapshot, entity counts, and review state
  intelligence [OP] [ARG]      Code analysis from source alone: overview, status, features, subsystems,
                               patterns, invariants, entry-points, uncertainty, search QUERY, symbols NAME,
                              Control local analysis with pause, resume, cancel, or retry.
                               symbol PATH#NAME, references PATH#NAME, path "ROUTE or question", subsystem KEY,
                               outcomes "PATH#NAME or ROUTE", effects "PATH#NAME or ROUTE" [--depth 1..4],
                               summary "PATH#NAME" [--knowledge baseline|ecma262-2025],
                               concepts "PATH#NAME or ROUTE" [--explain] [--knowledge baseline|ecma262-2025]

Knowledge
  task "development task"      Budgeted context for a change [--budget TOKENS] [--explain]
  expand ID|path [...]         Full detail for entities or paths from task output
  search "terms"               Search knowledge
  feature "name or id"         Inspect a feature
  briefing                     Project orientation [--budget compact|standard|expanded|TOKENS]
  sessions [SESSION_ID]        List recent sessions or inspect findings [--limit N] [--offset N] [--before-id N]
  handoff [HANDOFF_ID]         List open handoffs or inspect one [--query TEXT] [--limit N] [--offset N]
  delete-session SESSION_ID    Permanently delete a session, its findings and handoffs (local)
  context path/to/file         Evidence and dependents for a file
  impact path/to/file          Mapped impact, intent, tests and drift signals [--entity for an ID or exact name]
  coverage                     Requirement coverage [--status discrepancy|stale|no-evidence|evidence]

Agents
  mcp --workspace ID           Start the MCP server over stdio [--read-only]
  connect [client]             Find this project’s supported coding clients or preview project configuration
                                [--project DIR] [--propose] [--operation permissions|repair|disconnect|rollback]
                                [--approve PREVIEW_FINGERPRINT]
  agents install claude|codex|cursor [dir]   Preview guidance; use --approve FINGERPRINT to write it

Operations
  doctor                       Validate configuration and database
  backup FILE                  Write a consistent copy of the database
  export FILE [--team ID]      Export a workspace's knowledge as JSON (--workspace ID for one repository)
  import FILE [--team ID]      Import an export into a workspace (defaults to the local workspace)
  semantic status|download|remove|enable|disable|calibrate|index
                               Manage optional local semantic retrieval
  key                          Print this installation's browser access key (local mode)

Options: --workspace ID, --team ID, --db PATH, --json, --help`;

try {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: { workspace: { type: "string" }, team: { type: "string" }, name: { type: "string" }, db: { type: "string" },
      budget: { type: "string" }, limit: { type: "string" }, offset: { type: "string" }, "before-id": { type: "string" }, query: { type: "string" }, status: { type: "string" }, committed: { type: "boolean" }, archive: { type: "boolean" }, ref: { type: "string" }, retrieval: { type: "string" }, model: { type: "string" },
      project: { type: "string" }, "agent-client": { type: "string" }, operation: { type: "string" }, approve: { type: "string" }, propose: { type: "boolean" },
      json: { type: "boolean" }, depth: { type: "string" }, entity: { type: "boolean" }, explain: { type: "boolean" },
      knowledge: { type: "string" }, help: { type: "boolean", short: "h" }, "read-only": { type: "boolean" } },
  });
  const [command, argument, ...extra] = positionals;
  if (command && command !== "help" && !values.help) {
    process.env.SEMBREL_DB = values.db ? resolve(values.db) : databasePath(resolve(dirname(script), ".."));
  }
  if (extra.length && !["expand", "agents", "init", "index", "preview", "semantic", "intelligence"].includes(command)) throw new Error("Pass one argument per command; quote arguments containing spaces.");
  const requireArgument = () => {
    if (!argument?.trim()) throw new Error(`An argument is required for ${command}.`);
    return argument;
  };
  const selected = (store) => {
    if (values.workspace) {
      if (!store.get("SELECT 1 FROM workspaces WHERE id=? AND staging=0", values.workspace)) throw new Error("Repository not found.");
      return store.workspace(values.workspace).id;
    }
    const workspaces = values.team ? store.teamWorkspaces(values.team) : store.workspaces();
    if (workspaces.length === 1) return workspaces[0].id;
    throw new Error("Select a repository with --workspace ID. Use sembrel workspaces to list IDs.");
  };
  const team = values.team ?? "local";
  if (!command || command === "help" || values.help) {
    console.log(usage);
  } else if (command === "mcp") {
    const { startMcp } = await import("../core/mcp.ts");
    if (values.retrieval && !["lexical", "structural", "hybrid"].includes(values.retrieval)) throw new Error("Choose lexical, structural, or hybrid retrieval.");
    if (values.project || values["agent-client"]) {
      const client = values["agent-client"];
      if (mode() !== "local" || values.workspace || !values.project || !localClients.includes(client)) {
        throw new Error("A managed connection requires a local --project and a supported --agent-client.");
      }
      const connection = withStore(store => registeredAgent(store, values.project, client));
      await startMcp(connection.workspace, databasePath(), connection.readOnly, connection.connection);
    } else {
      if (!values.workspace) throw new Error("MCP requires an explicit --workspace ID or project-scoped registration.");
      await startMcp(values.workspace, databasePath(), values["read-only"], undefined, values.retrieval);
    }
  } else if (command === "connect") {
    if (mode() !== "local") throw new Error("Use a repository-scoped remote credential for hosted Sembrel.");
    const operation = values.operation ?? "connect";
    if (!["connect", "permissions", "disconnect", "repair", "rollback"].includes(operation) || (argument && !localClients.includes(argument))) {
      throw new Error(`Usage: sembrel connect [${localClients.join("|")}] [--operation connect|permissions|disconnect|repair|rollback]`);
    }
    const result = withStore(store => {
      const project = values.workspace ? store.workspace(values.workspace) : projectAt(store, values.project ?? ".");
      const database = databasePath();
      if (!argument) return { project: project.name, clients: agentInventory(store, project.id, script, database) };
      if (!values.approve) return previewAgent(store, project.id, argument, operation, !values.propose, script, database);
      applyAgent(store, project.id, argument, operation, !values.propose, script, database, values.approve);
      return { client: argument, operation, applied: true, scope: "project" };
    });
    console.log(JSON.stringify(result, null, 2));
  } else if (command === "key") {
    if (mode() === "hosted") throw new Error("Hosted installations use GitHub sign-in; there is no access key.");
    console.log(values.json ? JSON.stringify({ key: installationKey() }) : installationKey());
  } else if (command === "agents") {
    if (mode() !== "local") throw new Error("Project guidance installation is only available in local mode.");
    if (argument !== "install" || !Object.hasOwn(agentTargets, extra[0]) || extra.length > 2) {
      throw new Error("Usage: sembrel agents install claude|codex|cursor [project directory] [--approve FINGERPRINT]");
    }
    console.log(JSON.stringify(installAgentInstructions(extra[1] ?? ".", extra[0], databasePath(), values.approve), null, 2));
  } else if (command === "doctor") {
    const problems = configProblems();
    if (githubAvailable()) {
      try {
        const settings = githubConfig();
        if (createPrivateKey(settings.privateKey).asymmetricKeyType !== "rsa") problems.push("The GitHub App private key must be an RSA private key.");
      } catch (error) {
        problems.push(error instanceof Error && error.message.startsWith("SEMBREL_GITHUB_CALLBACK_URL")
          ? error.message : "Check the GitHub App slug, callback URL, and that its RSA private key file is readable and valid.");
      }
    }
    const state = withStore(store => ({
      schema: Number(store.get("PRAGMA user_version")?.user_version), repositories: store.workspaces().length,
      worker: store.get("SELECT at FROM worker_heartbeats WHERE name='github'")?.at ?? null,
      lastWebhook: store.get("SELECT at, event FROM webhook_receipts WHERE source='github'") ?? null,
    }));
    console.log(values.json ? JSON.stringify({ mode: mode(), database: databasePath(), ...state, problems }, null, 2)
      : `Mode: ${mode()}\nDatabase: ${databasePath()} (schema ${state.schema}, ${state.repositories} repositories)\n` +
        `GitHub worker: ${state.worker ? new Date(Number(state.worker)).toISOString() : "not reporting"}\n` +
        `Last accepted GitHub webhook: ${state.lastWebhook ? `${state.lastWebhook.event} at ${new Date(Number(state.lastWebhook.at)).toISOString()}` : "none seen"}\n` +
        (problems.length ? `Problems:\n- ${problems.join("\n- ")}` : "Configuration is valid."));
    if (problems.length) process.exitCode = 1;
  } else if (command === "backup") {
    const target = resolve(requireArgument());
    if (existsSync(target)) throw new Error("The backup file already exists. Choose a new path.");
    withStore(store => backup(store, target));
    console.log(`Backup written to ${target}`);
  } else if (command === "export") {
    const target = resolve(requireArgument());
    const bundle = withStore(store => exportTeam(store, values.workspace ? store.workspace(values.workspace).team : team, values.workspace));
    writeFileSync(target, JSON.stringify(bundle));
    console.log(`Exported ${bundle.repositories.length} repositories to ${target}`);
  } else if (command === "import") {
    const bundle = JSON.parse(readFileSync(resolve(requireArgument()), "utf8"));
    const result = withStore(store => importBundle(store, team, bundle));
    console.log(`Imported ${result.imported.length} repositories into ${team}. GitHub connections must be reconnected.`);
  } else if (command === "preview" || (command === "init" && values.archive)) {
    if (mode() !== "local") throw new Error("Local project discovery is unavailable in hosted mode.");
    if (values.archive && (extra.length || values.committed)) throw new Error("Select one ZIP archive.");
    const path = resolve(argument || ".");
    const { previewLocal, localSelection } = await import("../core/local-source.ts");
    const source = values.archive ? await (await import("../core/archive-source.ts")).archiveSource(path)
      : null;
    if (command === "preview") console.log(JSON.stringify(source?.scope ?? previewLocal(localSelection([path, ...extra.map(file => resolve(file))]),
      { include: [], exclude: [] }), null, 2));
    else {
      const project = withStore(store => importContent(store, { team, mode: "archive", name: values.name ?? basename(path, ".zip").slice(0, 120) }, source, () => {}));
      console.log(values.json ? JSON.stringify(project, null, 2) : `${project.name} [${project.id}]\nIndexed ZIP snapshot ${project.snapshot}`);
    }
  } else if (command === "index" || command === "index-status") {
    if (mode() !== "local") throw new Error("Local indexing jobs are unavailable in hosted mode.");
    const result = withStore(store => command === "index-status" ? indexJob(store, requireArgument())
      : enqueueIndex(store, { id: "local-operator", login: "local", name: null, githubId: null },
        { paths: [resolve(argument || "."), ...extra.map(file => resolve(file))], team,
          source: values.archive ? "archive" : values.committed ? "committed" : "live", ...(values.ref ? { ref: values.ref } : {}) }));
    console.log(JSON.stringify(result, null, 2));
  } else if (command === "semantic") {
    // Optional local semantic intelligence. Downloads happen only through `semantic download`, which is the operator's consent.
    const embeddings = await import("../core/embeddings.ts");
    const action = argument || "status";
    const model = extra[0] ?? values.model;
    if (model && !(model in embeddings.semanticModels)) throw new Error(`Unknown model. Choose one of: ${Object.keys(embeddings.semanticModels).join(", ")}.`);
    const store = new Store(databasePath());
    const output = await (async () => {
      switch (action) {
        case "status": {
          const settings = embeddings.semanticSettings(store);
          const backends = await embeddings.availableBackends();
          return { settings, models: Object.fromEntries(Object.entries(embeddings.semanticModels).map(([id, spec]) => [id,
            { ...spec, installed: embeddings.modelInstalled(id) }])), storage: embeddings.modelStorage(), backends,
          preferred: embeddings.resolveBackend(settings, backends), directory: embeddings.modelDirectory(),
          progress: values.workspace ? embeddings.semanticProgress(store, selected(store), settings.model) : null };
        }
        case "download": return embeddings.downloadModel(store, model ?? embeddings.defaultModel);
        case "remove": embeddings.removeModel(store, model ?? embeddings.semanticSettings(store).model); return embeddings.semanticSettings(store);
        case "enable": return embeddings.saveSemanticSettings(store, { enabled: true, ...(model ? { model } : {}) });
        case "disable": return embeddings.saveSemanticSettings(store, { enabled: false });
        case "calibrate": return embeddings.calibrate(store);
        case "index": {
          const workspace = selected(store), settings = embeddings.semanticSettings(store);
          const active = await embeddings.activeEmbedder(settings);
          const started = performance.now();
          const result = await embeddings.indexSemantic(store, workspace, active.embedder);
          return { ...result, backend: active.embedder.backend, reason: active.reason, ms: Math.round(performance.now() - started), progress: embeddings.semanticProgress(store, workspace, settings.model) };
        }
        default: throw new Error("Use sembrel semantic status|download|remove|enable|disable|calibrate|index.");
      }
    })().finally(() => store.close());
    console.log(JSON.stringify(output, null, 2));
  } else {
    const semantic = command === "task" && values.retrieval !== "lexical" && values.retrieval !== "structural"
      ? await withStore(store => import("../core/embeddings.ts").then(module => module.semanticQuery(store, selected(store), requireArgument()))) : null;
    const result = withStore(store => {
      switch (command) {
        case "init": {
          if (mode() !== "local") throw new Error("Local project discovery is unavailable in hosted mode.");
          const path = resolve(argument || ".");
          if (values.committed) {
            if (extra.length) throw new Error("Select one committed Git checkout.");
            return importRepo(store, { path, name: values.name, team });
          }
          return openLiveProject(store, { paths: [path, ...extra.map(file => resolve(file))], name: values.name, team });
        }
        case "enable-live": {
          if (mode() !== "local") throw new Error("Live project operations are unavailable in hosted mode.");
          return syncRepo(store, selected(store), { live: true });
        }
        case "demo": return seedDemo(store, team);
        case "workspaces": return store.workspaces();
        case "sync": {
          const workspace = selected(store);
          const remote = connection(store, workspace);
          if (!remote && mode() !== "local") throw new Error("Local project operations are unavailable in hosted mode.");
          if (!remote) return projectIndexSettings(store, workspace) ? enqueueRefresh(store, workspace) : syncRepo(store, workspace);
          manageConnection(store, workspace, "sync");
          return { queued: true, name: remote.fullName, branch: remote.branch };
        }
        case "search": return search(store, selected(store), requireArgument());
        case "feature": return locate(store, selected(store), requireArgument(), "feature");
        case "intelligence": {
          const operation = argument ?? "overview", subject = extra.join(" ");
          if (["pause", "resume", "cancel", "retry"].includes(operation)) {
            if (mode() !== "local") throw new Error("Use the authorized workspace controls on hosted installations.");
            return controlIntelligence(store, selected(store), operation);
          }
          const key = { symbol: "id", references: "id", path: "from", outcomes: "from", effects: "from", summary: "from", concepts: "from", subsystem: "key", investigate: "query", search: "query", symbols: "query" }[operation];
          if (key && !subject) throw new Error(`sembrel intelligence ${operation} needs an argument.`);
          return inspectIntelligence(store, selected(store), { operation, ...(key ? { [key]: subject } : {}),
            ...(operation === "effects" && values.depth !== undefined ? { depth: Number(values.depth) } : {}),
            ...(operation === "summary" && values.knowledge !== undefined ? { knowledge: values.knowledge } : {}),
            ...(operation === "concepts" ? { includeFacts: values.explain, knowledge: values.knowledge } : {}) });
        }
        case "briefing": {
          const budget = values.budget !== undefined && /^\d+$/.test(values.budget) ? Number(values.budget) : values.budget;
          return briefingWithIntelligence(store, selected(store), { budget: briefingBudgetInput.optional().parse(budget) });
        }
        case "sessions":
        case "handoff": {
          const number = option => option === undefined ? undefined : Number(option);
          return sessionContext(store, selected(store), sessionReadInput.parse({
            ...(command === "sessions" ? { sessionId: argument } : { handoffId: argument, handoffStatus: "open", query: values.query }),
            limit: number(values.limit), offset: number(values.offset), beforeId: number(values["before-id"]),
          }));
        }
        case "delete-session": {
          if (mode() !== "local") throw new Error("Use the web application to delete hosted sessions.");
          return deleteSession(store, { workspaceId: selected(store), sessionId: requireArgument(), actorId: "Local CLI" });
        }
        case "context": {
          const workspace = selected(store);
          const entities = contextForPath(store, workspace, requireArgument());
          return impact(store, workspace, entities.map(entity => entity.id));
        }
        case "impact": return changeImpact(store, selected(store), requireArgument(), values.entity ? "entity" : "path");
        case "status": return overview(store, selected(store));
        case "task": return taskContext(store, selected(store), requireArgument(), { budget: values.budget ? Number(values.budget) : undefined, explain: values.explain,
          semantic, ...(values.retrieval ? { retrieval: values.retrieval } : {}) });
        case "expand": return expandContext(store, selected(store), [requireArgument(), ...extra], values.budget ? Number(values.budget) : undefined);
        case "coverage": {
          const coverage = requirementCoverage(store, selected(store));
          return { ...coverage, requirements: coverage.requirements.filter(item => !values.status || item.status === values.status) };
        }
        default: throw new Error(`Unknown command: ${command}. Run sembrel --help.`);
      }
    });
    if (values.json || command === "expand" || command === "impact" || command === "intelligence") {
      console.log(JSON.stringify(result, null, values.json ? 2 : 1));
    } else if (Array.isArray(result)) {
      console.log(result.length ? result.map(item => item.entity
        ? `${item.distance ? `↳ ${item.distance}` : "·"}  ${item.entity.name}  [${item.entity.id}]`
        : `${item.kind ? `${item.kind.padEnd(12)} ` : ""}${item.name}  [${item.id}]${item.team ? ` · workspace ${item.team}` : ""}${item.demo ? " · sample" : ""}`).join("\n") : "No results.");
    } else if (result.job) {
      console.log(`Index job ${result.job} · ${result.status}. Inspect with sembrel index-status ${result.job}.`);
    } else if (result.queued) {
      console.log(`Queued sync for ${result.name} · ${result.branch}`);
    } else if (result.budget) {
      const line = item => `  ${item.type.padEnd(11)} ${item.name} [${item.id}] · ${item.basis}${item.freshness !== "current" ? ` · ${item.freshness}` : ""}` +
        (item.expected ? `\n      expected: ${item.expected}` : "") + (item.sources.length ? `\n      ${item.sources.join(", ")}` : "");
      const sections = [["Requirements", result.requirements.map(line)], ["Features and systems", result.entities.map(line)],
        ["Decisions", result.decisions.map(line)], ["Discrepancies", result.discrepancies.map(item => `  ${item.name}: ${item.reported}`)],
        ["Tests", result.tests.map(item => `  ${item.path} (${item.basis})`)], ["Dependents", result.impact.map(item => `  ${item.name} ← ${item.via}`)]]
        .filter(([, lines]) => lines.length).map(([title, lines]) => `${title}\n${lines.join("\n")}`);
      console.log(`${result.workspace.name} @ ${result.workspace.revision?.slice(0, 10) ?? "sample"} · ${result.budget.used}/${result.budget.tokens} tokens · ${result.retrieval.mode}` +
        `${result.retrieval.backend ? ` (${result.retrieval.backend})` : ""}\n\n` +
        `${sections.join("\n\n") || result.notes[0]}${result.omitted.length ? `\n\nOmitted (sembrel expand ID): ${result.omitted.map(item => item.id).join(" ")}` : ""}`);
    } else if (result.summary) {
      const { summary } = result;
      console.log(`${summary.total} requirements · ${summary.approved} approved · ${summary.withEvidence} source linked · ${summary.withTests} with tests · ` +
        `${summary.stale} stale · ${summary.discrepancies} discrepancies\n\n` + result.requirements.map(item =>
        `${item.status.padEnd(12)} ${item.name}${item.approved ? "" : " (unapproved)"}${item.signals.length ? `\n             ${item.signals[0]}` : ""}`).join("\n"));
    } else if (result.workspace) {
      console.log(`${result.workspace.name}\nSource: ${result.workspace.sourceMode} · ${result.workspace.snapshot ?? result.workspace.commit ?? "—"}\n${Object.entries(result.counts)
        .map(([kind, count]) => `${kind}: ${count}`).join(" · ")}\n${result.pending} pending · ${result.unverified} unverified`);
    } else if (result.changed !== undefined) {
      console.log(`${result.snapshot ?? result.commit} · ${result.changed} changed · ${result.indexed} indexed`);
    } else if (result.kind) {
      console.log(`${result.name}  [${result.id}]\n${result.verification} · revision ${result.version}\n${result.description || ""}\n` +
        `Expected: ${result.expected || "Not documented"}\nObserved: ${result.observed || "No evidence indexed"}\n` +
        result.sources.map(source => `  ${source.path}:${source.line}`).join("\n"));
    } else {
      const revision = result.snapshot ?? result.commit;
      console.log(`${result.name}  [${result.id}]${result.demo ? " · sample" : ""}${revision ? `\nIndexed ${revision} · ${result.sourceMode}` : ""}`);
    }
  }
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
}
