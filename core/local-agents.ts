import { createHash, randomUUID } from "node:crypto";
import { lstatSync, mkdirSync, readFileSync, realpathSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { delimiter, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { applyEdits, findNodeAtLocation, getNodeValue, modify, parseTree } from "jsonc-parser";
import type { Node, ParseError } from "jsonc-parser";
import { parse as parseToml } from "smol-toml";
import type { Store } from "./store.ts";
import { agentInstructions, agentTargets, mergeInstructions } from "./agent-instructions.ts";
import type { AgentTarget } from "./agent-instructions.ts";

export const localClients = ["claude", "codex", "opencode", "cursor", "vscode"] as const;
export type LocalClient = typeof localClients[number];
export type AgentOperation = "connect" | "permissions" | "disconnect" | "repair" | "rollback";
export type LocalConnection = { client: LocalClient; generation: string };
type ConfigEntry = Record<string, unknown>;
type Registration = { config_path: string; entry: string | null; read_only: number; connected_at: number | null; connected_name: string | null;
  context_at?: number | null; generation?: string };
type AgentBackup = { config_path: string; content: string | null; applied_hash: string; prior: string | null };

const clients: Record<LocalClient, { command: string; name: string; path: string; fields: string[]; jsonc?: boolean; hint: string }> = {
  claude: { command: "claude", name: "Claude Code", path: ".mcp.json", fields: ["mcpServers"], hint: "Restart Claude Code in this project and approve the MCP server if prompted." },
  codex: { command: "codex", name: "Codex", path: ".codex/config.toml", fields: ["mcp_servers"], hint: "Trust this project in Codex and start a new session." },
  opencode: { command: "opencode", name: "OpenCode", path: "opencode.jsonc", fields: ["mcp", "servers"], jsonc: true, hint: "Reload OpenCode with /reload or restart it in this project." },
  cursor: { command: "cursor", name: "Cursor", path: ".cursor/mcp.json", fields: ["mcpServers"], hint: "Reload the Cursor window and enable the MCP server if prompted." },
  vscode: { command: "code", name: "VS Code / Copilot", path: ".mcp.json", fields: ["mcpServers"], hint: "Restart the server from MCP: List Servers in VS Code and confirm trust if prompted." },
};

const configKey = (client: LocalClient, legacy = false) => (legacy ? "sema" : "sembrel") + (client === "vscode" ? "-vscode" : "");
const marker = (legacy: boolean) => `${legacy ? "Sema" : "Sembrel"} MCP (managed)`;
const managedBlock = (legacy: boolean) => new RegExp(
  `^# >>> ${marker(legacy).replace("(managed)", "\\(managed\\)")}\\r?\\n[\\s\\S]*?^# <<< ${marker(legacy).replace("(managed)", "\\(managed\\)")}(?:\\r?\\n|$)`, "m");
const hash = (value: unknown) => createHash("sha256").update(JSON.stringify(value) ?? "undefined").digest("hex");
const missing = (error: unknown) => (error as NodeJS.ErrnoException).code === "ENOENT";
const real = (path: string) => realpathSync.native(/* turbopackIgnore: true */ path);

function stat(path: string) {
  try { return lstatSync(/* turbopackIgnore: true */ path); }
  catch (error) { if (!missing(error)) throw error; }
}

function rootOf(store: Store, workspace: string) {
  const project = store.workspace(workspace);
  if (!project.repo || !["live", "committed"].includes(project.sourceMode ?? "")) throw new Error("Open a local project folder to configure an agent.");
  if (real(project.repo) !== project.repo || !stat(project.repo)?.isDirectory()) throw new Error("The original project folder is unavailable.");
  return project.repo;
}

/** Use the deepest registered folder. File selections, archives and repository names never qualify. */
export function projectAt(store: Store, directory: string) {
  const cwd = real(resolve(directory));
  const projects = store.workspaces().filter(project => {
    if (!project.repo || !["live", "committed"].includes(project.sourceMode ?? "")) return false;
    const path = relative(project.repo, cwd);
    return !isAbsolute(path) && path !== ".." && !path.startsWith(`..${sep}`);
  }).sort((a, b) => b.repo!.length - a.repo!.length);
  if (!projects.length) throw new Error("This directory is not under an open Sembrel project. Open the project first.");
  if (projects[0].repo!.length === projects[1]?.repo?.length) throw new Error("Several projects match this directory. Select one explicitly.");
  return projects[0];
}

export function registeredAgent(store: Store, root: string, client: LocalClient) {
  const project = projectAt(store, root);
  if (rootOf(store, project.id) !== real(resolve(root))) throw new Error("This integration must name the exact registered project root.");
  const state = registration(store, project.id, client);
  if (!state?.entry) throw new Error("This project's agent configuration is not active.");
  return { workspace: project.id, readOnly: Boolean(state.read_only), connection: { client, generation: state.generation! } };
}

export function assertAgentScope(store: Store, workspace: string, connection: LocalConnection, readOnly: boolean) {
  const current = registration(store, workspace, connection.client);
  if (!current?.entry || current.generation !== connection.generation || current.read_only !== Number(readOnly)) {
    throw new Error("This agent connection was removed or its permissions changed. Reconnect in the coding client.");
  }
}

function registration(store: Store, workspace: string, client: LocalClient) {
  return store.get("SELECT config_path,entry,read_only,connected_at,connected_name,context_at,generation FROM local_agents WHERE workspace_id=? AND client=?",
    workspace, client) as Registration | undefined;
}
function backup(store: Store, workspace: string, client: LocalClient) {
  return store.get("SELECT config_path,content,applied_hash,prior FROM local_agent_backups WHERE workspace_id=? AND client=?",
    workspace, client) as AgentBackup | undefined;
}

function configPath(root: string, client: LocalClient) {
  if (client !== "opencode") return join(/* turbopackIgnore: true */ root, clients[client].path);
  const files = [".opencode/opencode.jsonc", ".opencode/opencode.json", "opencode.jsonc", "opencode.json"];
  const present = files.filter(file => stat(join(/* turbopackIgnore: true */ root, file)));
  if (present.length > 1) throw new Error("Multiple OpenCode configurations apply here. Resolve their precedence before connecting Sembrel.");
  return join(/* turbopackIgnore: true */ root, present[0] ?? clients.opencode.path);
}

function checkConfigLocation(root: string, path: string) {
  const inside = relative(root, path);
  if (!inside || inside === ".." || inside.startsWith(`..${sep}`) || isAbsolute(inside)) {
    throw new Error("Agent configuration is outside the project.");
  }
  for (let parent = dirname(path); parent !== root; parent = dirname(parent)) {
    const parentStat = stat(parent);
    if (parentStat && (!parentStat.isDirectory() || real(parent) !== parent)) throw new Error("Linked configuration directories are not supported.");
  }
  const file = stat(path);
  if (file && (!file.isFile() || file.size > 512 * 1024 || real(path) !== path)) throw new Error("Configuration must be a regular file smaller than 512 KiB.");
  return file;
}

function configContent(root: string, path: string) {
  const file = checkConfigLocation(root, path);
  return file ? readFileSync(/* turbopackIgnore: true */ path, "utf8") : null;
}

function jsonTree(text: string, client: LocalClient, legacy = false) {
  const errors: ParseError[] = [];
  const file = parseTree(text, errors, { disallowComments: !clients[client].jsonc, allowTrailingComma: !!clients[client].jsonc });
  if (errors.length || file?.type !== "object") throw new Error("The project configuration is invalid. Repair it before connecting Sembrel.");
  let root: Node | undefined = file;
  for (const part of [...clients[client].fields, configKey(client, legacy)]) {
    if (!root) break;
    if (root.type !== "object") throw new Error("The project's MCP configuration is not an object.");
    if ((root.children?.filter(property => property.children?.[0].value === part).length ?? 0) > 1) {
      throw new Error("The project configuration has duplicate MCP keys.");
    }
    root = findNodeAtLocation(root, [part]);
  }
  return root;
}

function getEntry(text: string | null, client: LocalClient, legacy = false): ConfigEntry | undefined {
  if (text === null) return undefined;
  if (client !== "codex") {
    const node = jsonTree(text, client, legacy);
    return node ? getNodeValue(node) as ConfigEntry : undefined;
  }
  const config = parseToml(text);
  return (config.mcp_servers as ConfigEntry | undefined)?.[configKey(client, legacy)] as ConfigEntry | undefined;
}

function reviewedEntry(root: string, client: LocalClient, script: string, database: string, legacy = false) {
  const args = [script, "mcp", "--db", database, "--project", root, "--agent-client", client];
  const command = process.execPath;
  if (client === "opencode") return { type: "local", command: [command, ...args] };
  if (client === "vscode" && !legacy) return { type: "stdio", command, args, tools: ["*"] };
  if (client !== "codex") return { type: "stdio", command, args };
  return { command, args };
}

function setEntry(text: string | null, client: LocalClient, entry: ConfigEntry | undefined, legacy = false) {
  const eol = text?.includes("\r\n") ? "\r\n" : "\n";
  if (client === "codex") {
    const start = `# >>> ${marker(legacy)}`, end = `# <<< ${marker(legacy)}`;
    const blockRange = managedBlock(legacy);
    const key = configKey(client, legacy);
    const previous = text?.match(blockRange)?.[0];
    if (previous && !new RegExp(`^# >>> [^\\r\\n]+\\r?\\n\\[mcp_servers\\.${key}\\]\\r?\\ncommand = [^\\r\\n]+\\r?\\nargs = [^\\r\\n]+\\r?\\n# <<< [^\\r\\n]+\\r?\\n?$`).test(previous)) {
      throw new Error("The Codex managed block has changed. Review it before continuing.");
    }
    const base = (text ?? "").replace(blockRange, "");
    if (base.includes(start) || base.includes(end)) throw new Error("The Codex managed section has unbalanced markers.");
    const block = entry ? [start, `[mcp_servers.${key}]`, `command = ${JSON.stringify(entry.command)}`, `args = ${JSON.stringify(entry.args)}`, end, ""].join(eol) : "";
    const next = base + (block && base && !base.endsWith("\n") ? eol : "") + block;
    if (hash(getEntry(next, client, legacy)) !== hash(entry)) throw new Error("The Codex entry is outside its managed block.");
    return { next, snippet: block };
  }
  const base = text ?? `{${eol}}${eol}`;
  const key = configKey(client, legacy);
  const next = applyEdits(base, modify(base, [...clients[client].fields, configKey(client, legacy)], entry, { formattingOptions: { insertSpaces: true, tabSize: 2, eol } }));
  jsonTree(next, client, legacy);
  return { next, snippet: entry ? JSON.stringify({ [key]: entry }, null, 2) : "" };
}

function discover(command: string) {
  const locations = [join(homedir(), ".local", "bin"), ...(process.env.PATH ?? "").split(delimiter)].filter(isAbsolute);
  const names = process.platform === "win32" ? [".exe", ".cmd", ".ps1"].map(ext => command + ext) : [command];
  return locations.some(directory => names.some(name => {
    try { return Boolean(stat(join(/* turbopackIgnore: true */ directory, name))); } catch { return false; }
  }));
}

export function agentInventory(store: Store, workspace: string, script: string, database: string) {
  const root = rootOf(store, workspace);
  return localClients.map(client => {
    const { command, name, hint } = clients[client];
    const installed = discover(command);
    try {
      const registration_ = registration(store, workspace, client);
      const path = configPath(root, client);
      const content = configContent(root, path);
      const existing = getEntry(content, client, false), legacyEntry = getEntry(content, client, true);
      const recorded = hash(registration_?.entry ? JSON.parse(registration_.entry) : undefined);
      const configuredLegacy = legacyEntry !== undefined && hash(legacyEntry) === recorded &&
        hash(legacyEntry) === hash(reviewedEntry(root, client, join(dirname(script), "sema.js"), database, true));
      const configured = registration_?.config_path === path && (configuredLegacy ||
        (existing !== undefined && hash(existing) === recorded && hash(existing) === hash(reviewedEntry(root, client, script, database))));
      return { client, name, installed, configured, legacy: configured && configuredLegacy,
        problem: !configured && (existing !== undefined || legacyEntry !== undefined || registration_?.entry)
        ? "Sembrel configuration is missing, modified, or points to a different installation." : null,
        connectedAt: configured ? registration_?.connected_at ?? null : null,
        contextAt: configured ? registration_?.context_at ?? null : null, hint, readOnly: Boolean(registration_?.read_only ?? 1),
        canRollback: Boolean(backup(store, workspace, client)), path };
    } catch {
      return { client, name, installed, configured: false, legacy: false, connectedAt: null, contextAt: null, readOnly: true, canRollback: false,
        hint, problem: "The project configuration could not be read or safely updated.", path: clients[client].path };
    }
  });
}

export function agentLaunch(store: Store, workspace: string, client: LocalClient, script: string, database: string) {
  const status = agentInventory(store, workspace, script, database).find(agent => agent.client === client);
  if (!status?.configured) throw new Error("Connect or repair this client before testing the Sembrel launch.");
  const entry = reviewedEntry(rootOf(store, workspace), client, status.legacy ? join(dirname(script), "sema.js") : script, database, status.legacy);
  const [command, ...args] = Array.isArray(entry.command) ? entry.command : [entry.command, ...entry.args!];
  return { command, args, hint: status.hint };
}

function planAgent(store: Store, workspace: string, client: LocalClient, operation: AgentOperation, readOnly: boolean, script: string, database: string) {
  const root = rootOf(store, workspace);
  const prior = registration(store, workspace, client);
  const path = configPath(root, client);
  const before = configContent(root, path);
  const current = getEntry(before, client, false);
  const legacy = getEntry(before, client, true);
  if (prior && prior.config_path !== path) throw new Error("The agent configuration location changed. Resolve its location before editing.");
  if (operation === "rollback") {
    const saved = backup(store, workspace, client);
    if (!saved || saved.config_path !== path || saved.applied_hash !== hash(before)) {
      throw new Error("Rollback would overwrite changes made since Sembrel’s last edit.");
    }
    return { root, path, before, prior, next: saved.content, after: saved.prior ? JSON.parse(saved.prior) as Registration : null,
      snippet: "Restore the previous configuration, including the previous Sembrel permission." };
  }
  const owned = prior?.entry ? JSON.parse(prior.entry) : undefined;
  const ownedLegacy = legacy !== undefined && hash(legacy) === hash(owned) && hash(current) !== hash(owned);
  if ((current !== undefined && hash(current) !== hash(owned) && !(ownedLegacy && operation === "disconnect")) ||
      (legacy !== undefined && !ownedLegacy && current === undefined)) {
    throw new Error("An existing MCP entry is not managed by this installation. Review it in the coding client.");
  }
  if (operation === "permissions" && (!prior?.entry || (!current && !ownedLegacy))) {
    throw new Error("Connect or repair this client before changing its permissions.");
  }
  if (prior?.entry && operation !== "permissions" && (operation !== "connect" || ownedLegacy)) readOnly = Boolean(prior.read_only);
  const entry = operation === "disconnect" ? undefined : operation === "permissions" ? owned : reviewedEntry(root, client, script, database);
  const migrate = ownedLegacy && operation !== "permissions";
  const base = migrate ? setEntry(before, client, undefined, true).next : before;
  const changed = migrate || (!ownedLegacy && hash(entry) !== hash(current));
  const change = changed && (!migrate || entry) ? setEntry(base, client, entry, false) : { next: base, snippet: "" };
  const snippet = [migrate ? `Remove managed server ${configKey(client, true)}.` : "", change.snippet].filter(Boolean).join("\n\n");
  const after: Registration = { config_path: path, entry: entry ? JSON.stringify(entry) : null, read_only: readOnly ? 1 : 0,
    connected_at: null, connected_name: null };
  return { root, path, before, prior, next: change.next, after, snippet };
}

function fingerprint(plan: ReturnType<typeof planAgent>, operation: AgentOperation) {
  return hash([operation, plan.path, plan.before, plan.next, plan.prior?.generation, plan.prior?.read_only, plan.after?.entry, plan.after?.read_only]);
}

export function previewAgent(store: Store, workspace: string, client: LocalClient, operation: AgentOperation, readOnly: boolean, script: string, database: string) {
  const plan = planAgent(store, workspace, client, operation, readOnly, script, database);
  const scope = (state?: Registration | null) => state?.entry ? (state.read_only ? "read" as const : "propose" as const) : null;
  return { path: plan.path, snippet: plan.snippet, fingerprint: fingerprint(plan, operation), readOnly: scope(plan.after) !== "propose",
    currentScope: scope(plan.prior), proposedScope: scope(plan.after), fileChanged: plan.before !== plan.next };
}

function writeConfig(root: string, path: string, before: string | null, next: string | null) {
  if (before === next) return;
  if (configContent(root, path) !== before) throw new Error("Configuration changed since preview. Review it again.");
  if (next === null) { unlinkSync(/* turbopackIgnore: true */ path); return; }
  mkdirSync(/* turbopackIgnore: true */ dirname(path), { recursive: true });
  checkConfigLocation(root, path);
  const temporary = `${path}.sembrel-${randomUUID()}.tmp`;
  try {
    const permission = stat(path)?.mode ?? 0o600;
    writeFileSync(/* turbopackIgnore: true */ temporary, next, { flag: "wx", mode: permission });
    if (configContent(root, path) !== before) throw new Error("Configuration changed since preview. Review it again.");
    renameSync(/* turbopackIgnore: true */ temporary, /* turbopackIgnore: true */ path);
  } finally {
    try { unlinkSync(/* turbopackIgnore: true */ temporary); } catch (error) { if (!missing(error)) throw error; }
  }
}

export function installAgentInstructions(directory: string, target: AgentTarget, database: string, approval?: string) {
  const root = real(resolve(directory)), path = join(root, agentTargets[target].file);
  const before = configContent(root, path);
  const next = mergeInstructions(before ?? "", target);
  const fingerprint = hash([path, before, next]);
  if (!approval) return { path, snippet: agentInstructions(target), fingerprint, changed: before !== next };
  if (approval !== fingerprint) throw new Error("Instructions changed since preview. Review the new preview.");
  let backupPath: string | null = null;
  if (before !== next && before !== null) {
    const backups = join(dirname(database), "instruction-backups");
    mkdirSync(/* turbopackIgnore: true */ backups, { recursive: true, mode: 0o700 });
    backupPath = join(backups, `${target}-${randomUUID()}.bak`);
    writeFileSync(/* turbopackIgnore: true */ backupPath, before, { flag: "wx", mode: 0o600 });
  }
  writeConfig(root, path, before, next);
  return { path, applied: before !== next, backupPath };
}

export function applyAgent(store: Store, workspace: string, client: LocalClient, operation: AgentOperation, readOnly: boolean,
  script: string, database: string, expected: string) {
  store.transaction(() => {
    const plan = planAgent(store, workspace, client, operation, readOnly, script, database);
    if (fingerprint(plan, operation) !== expected) throw new Error("The configuration changed since preview. Review it again.");
    const { path, before, next, prior, after } = plan;
    if (operation !== "rollback" && before === next && prior?.entry === after?.entry && prior?.read_only === after?.read_only) return;
    if (operation === "rollback") store.run("DELETE FROM local_agent_backups WHERE workspace_id=? AND client=?", workspace, client);
    else store.run(`INSERT INTO local_agent_backups VALUES (?,?,?,?,?,?)
      ON CONFLICT(workspace_id,client) DO UPDATE SET config_path=excluded.config_path,content=excluded.content,
      applied_hash=excluded.applied_hash,prior=excluded.prior`, workspace, client, path, before, hash(next), prior ? JSON.stringify(prior) : null);
    if (after) store.run(`INSERT INTO local_agents (workspace_id,client,config_path,entry,read_only,connected_at,connected_name,context_at,generation) VALUES (?,?,?,?,?,NULL,NULL,NULL,?)
      ON CONFLICT(workspace_id,client) DO UPDATE SET config_path=excluded.config_path,entry=excluded.entry,read_only=excluded.read_only,
      connected_at=NULL,connected_name=NULL,context_at=NULL,generation=excluded.generation`,
    workspace, client, after.config_path, after.entry, after.read_only, randomUUID());
    else store.run("DELETE FROM local_agents WHERE workspace_id=? AND client=?", workspace, client);
    writeConfig(plan.root, path, before, next);
  });
}

export function agentHandshake(store: Store, workspace: string, { client, generation }: LocalConnection, name: string) {
  const names: Record<LocalClient, RegExp> = { claude: /^claude(?:-code)?$/i, codex: /^codex(?:-mcp-client)?$/i,
    opencode: /^opencode$/i, cursor: /^cursor(?:-vscode)?$/i, vscode: /^(?:Visual Studio Code|vscode)$/i };
  if (names[client].test(name)) store.run("UPDATE local_agents SET connected_at=?, connected_name=? WHERE workspace_id=? AND client=? AND generation=? AND entry IS NOT NULL",
    Date.now(), name, workspace, client, generation);
}

export function agentContextAccess(store: Store, workspace: string, { client, generation }: LocalConnection, name: string | undefined) {
  if (name) store.run("UPDATE local_agents SET context_at=coalesce(context_at, ?) WHERE workspace_id=? AND client=? AND generation=? AND connected_name=? AND entry IS NOT NULL",
    Date.now(), workspace, client, generation, name);
}
