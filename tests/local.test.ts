import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { DatabaseSync } from "node:sqlite";
import { setTimeout as delay } from "node:timers/promises";
import test from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { archiveSource } from "../core/archive-source.ts";
import { gitExecutable } from "../core/git.ts";
import { discoverLocal, liveSource, localSelection } from "../core/local-source.ts";
import { agentInventory, agentLaunch, applyAgent, previewAgent, projectAt, registeredAgent } from "../core/local-agents.ts";
import type { AgentOperation } from "../core/local-agents.ts";
import { localStatus, pauseLocal, watchLocal } from "../core/local-watch.ts";
import { migrations } from "../core/migrations.ts";
import { exportTeam, importBundle } from "../core/portable.ts";
import { addEntity, compareLocalEvidence, editEntity, importRepo, openLiveProject, readEvidence, review, syncRepo, verifyEntity } from "../core/service.ts";
import { Store, withStore } from "../core/store.ts";
import { recordVerification, verificationRecords } from "../core/verification.ts";

function scratch(t: test.TestContext) {
  const root = mkdtempSync(join(tmpdir(), "sema live test "));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  return root;
}
function stage(root: string, ...args: string[]) {
  return execFileSync(gitExecutable(), ["-C", root, "-c", "user.name=Sema Test", "-c", "user.email=sema@example.test",
    "-c", "core.hooksPath=/dev/null", ...args], { encoding: "utf8" });
}

test("live folders and selected files retain immutable evidence, approval, and project identity", t => {
  const root = scratch(t);
  const app = join(root, "app");
  mkdirSync(join(app, "src"), { recursive: true });
  const file = join(app, "src", "orders.ts");
  writeFileSync(file, "export const receipt = 1;\r\n");
  writeFileSync(join(app, "src", "ignored.ts"), "export const ignored = true;");
  writeFileSync(join(app, "src", "debug.ts"), "export const debug = true;");
  writeFileSync(join(app, ".gitignore"), "src/debug.ts\n");
  writeFileSync(join(app, "src", ".semaignore"), "ignored.ts\n");
  writeFileSync(join(app, "src", "new-ignore.ts"), "export const excluded = true;");
  writeFileSync(join(app, ".sembrelignore"), "src/new-ignore.ts\n!src/ignored.ts\n!src/debug.ts\n");
  mkdirSync(join(app, ".sembrel"));
  writeFileSync(join(app, ".sembrel", "local.ts"), "export const excluded = true;");
  writeFileSync(join(app, ".env.ts"), "export const secret = 'not real';");
  const outside = join(root, "outside");
  mkdirSync(outside);
  writeFileSync(join(outside, "outside.ts"), "export const privateFile = 'excluded';");
  symlinkSync(outside, join(app, "junction"), process.platform === "win32" ? "junction" : "dir");
  const plain = join(app, "main.py");
  writeFileSync(plain, "print('hello')\n");
  const next = liveSource(localSelection([app]));
  assert.deepEqual(next.files.map(item => item.path), ["main.py", "src/orders.ts"]);
  assert.deepEqual([...discoverLocal(localSelection([app]), undefined, ["src/debug.ts", "src/ignored.ts", "src/new-ignore.ts", "src/orders.ts"])]
    .flatMap(item => item ? [item.path] : []), ["src/orders.ts"]);
  assert.deepEqual(next.scope.languages, ["py", "ts"]);
  const store = new Store(":memory:");
  t.after(() => store.close());
  const workspace = openLiveProject(store, { paths: [app] });
  assert.equal(workspace.commit, null);
  assert.equal(workspace.snapshot, next.snapshot);
  assert.equal(workspace.sourceMode, "live");
  const requirement = addEntity(store, workspace.id, { name: "Keep receipts", kind: "requirement", expected: "Retain the receipt.", description: "", parentId: null });
  recordVerification(store, workspace.id, "person", "fixture", { requirement: requirement.id, outcome: "passed", note: "Checked the original snapshot." });
  assert.equal(verificationRecords(store, workspace.id, requirement.id)[0].snapshot, workspace.snapshot);
  assert.equal(openLiveProject(store, { paths: [app] }).id, workspace.id);
  const selection = openLiveProject(store, { paths: [plain, file] });
  assert.notEqual(selection.id, workspace.id);
  assert.equal(openLiveProject(store, { paths: [file, plain] }).id, selection.id);
  const entity = store.entities(workspace.id).find(item => item.name === "orders")!;
  assert.equal(entity.sources[0].snapshot, next.snapshot);
  const edited = editEntity(store, workspace.id, entity.id, { ...entity, expected: "Receipts are retained." });
  verifyEntity(store, workspace.id, entity.id, edited.version);
  const temp = join(app, "src", "orders.tmp");
  writeFileSync(temp, "export const printedReceipt = 2;\n");
  renameSync(temp, file);
  const changed = syncRepo(store, workspace.id);
  assert.equal(changed.changed, 1);
  assert.notEqual(changed.snapshot, next.snapshot);
  const indexed = store.entity(workspace.id, entity.id);
  assert.equal(indexed.verification, "verified");
  assert.equal(indexed.expected, edited.expected);
  const proposal = store.proposals(workspace.id)[0];
  assert.equal(proposal.patch.sources?.[0].snapshot, changed.snapshot);
  assert.deepEqual(readEvidence(store, workspace.id, entity.id, 0).lines, ["export const receipt = 1;", ""]);
  assert.equal(readEvidence(store, workspace.id, entity.id, 0).stale, true);
  const current = compareLocalEvidence(store, workspace.id, entity.id, 0);
  assert.equal(current.same, false);
  assert.equal(current.lines[0], "export const printedReceipt = 2;");
  assert.equal(verificationRecords(store, workspace.id, requirement.id)[0].stale, true);
  review(store, workspace.id, proposal.id, "accepted");
  rmSync(file);
  syncRepo(store, workspace.id);
  assert.equal(readEvidence(store, workspace.id, entity.id, 0, undefined, 1).lines[0], "export const receipt = 1;");
  assert.equal(syncRepo(store, workspace.id).changed, 0);
  const exported = exportTeam(store, "local", workspace.id);
  assert.equal(JSON.stringify(exported).includes(app), false);
  const restored = new Store(":memory:");
  try {
    importBundle(restored, "local", exported);
    assert.equal(restored.workspace(workspace.id).sourceMode, "detached");
    assert.equal(readEvidence(restored, workspace.id, entity.id, 0, undefined, 1).lines[0], "export const receipt = 1;");
  } finally { restored.close(); }
});

test("portable imports reallocate local sync ids and retain snapshot history and reviewed knowledge", t => {
  const root = scratch(t), sourceRoot = join(root,"source"), targetRoot = join(root,"target");
  mkdirSync(sourceRoot); mkdirSync(targetRoot);
  writeFileSync(join(sourceRoot,"main.ts"),"export const value = 1;");
  writeFileSync(join(targetRoot,"main.ts"),"export const other = 9;");
  const source = new Store(":memory:"), target = new Store(":memory:");
  t.after(() => { source.close(); target.close(); });
  const from = openLiveProject(source,{paths:[sourceRoot]}), existing = openLiveProject(target,{paths:[targetRoot]});
  const requirement = addEntity(source,from.id,{kind:"requirement",name:"Retain value",description:"",expected:"Preserve value.",parentId:null});
  writeFileSync(join(sourceRoot,"main.ts"),"export const value = 2;");
  syncRepo(source,from.id);
  const history = source.all("SELECT revision_id FROM sync_runs WHERE workspace_id=? ORDER BY id",from.id);
  assert.equal(source.get("SELECT min(id) AS id FROM sync_runs")?.id,target.get("SELECT min(id) AS id FROM sync_runs")?.id,"fixture must reproduce colliding ids");
  const bundle = exportTeam(source,"local",from.id);
  bundle.repositories[0].tables.sync_runs.reverse();
  assert.deepEqual(importBundle(target,"local",bundle).imported,[from.id]);
  assert.deepEqual(target.all("SELECT revision_id FROM sync_runs WHERE workspace_id=? ORDER BY id",from.id),history);
  assert.equal(target.workspace(from.id).snapshot,source.workspace(from.id).snapshot);
  assert.deepEqual(target.entity(from.id,requirement.id),source.entity(from.id,requirement.id));
  assert.equal(target.workspace(existing.id).snapshot,existing.snapshot);
  assert.deepEqual(target.all("PRAGMA foreign_key_check"),[]);
});

test("unborn, staged, unstaged and untracked Git content uses actual working-tree bytes", t => {
  const root = scratch(t);
  stage(root, "init", "-q");
  const file = join(root, "delivery.ts");
  writeFileSync(file, "export const delivery = 'staged';");
  stage(root, "add", "delivery.ts");
  writeFileSync(file, "export const delivery = 'unstaged';");
  writeFileSync(join(root, "untracked.ts"), "export const untracked = 1;");
  const store = new Store(":memory:");
  t.after(() => store.close());
  const live = openLiveProject(store, { paths: [root] });
  assert.equal(live.commit, null);
  const delivery = store.entities(live.id).find(item => item.name === "delivery")!;
  assert.ok(delivery);
  assert.match(readEvidence(store, live.id, delivery.id, 0).lines[0], /'unstaged'/);
  assert.ok(store.entities(live.id).some(item => item.name === "untracked"));
  assert.match(stage(root, "status", "--porcelain"), /AM delivery\.ts/);
});

test("an existing committed checkout switches to live mode without reimport", t => {
  const root = scratch(t);
  stage(root, "init", "-q");
  writeFileSync(join(root, "index.ts"), "export const initial = 1;");
  stage(root, "add", "index.ts");
  stage(root, "commit", "-qm", "Initial");
  const worktree = join(scratch(t), "linked worktree");
  stage(root, "worktree", "add", "--detach", worktree, "HEAD");
  const store = new Store(":memory:");
  t.after(() => store.close());
  const workspace = importRepo(store, { path: root });
  const entity = store.entities(workspace.id)[0];
  assert.equal(workspace.sourceMode, "committed");
  writeFileSync(join(worktree, "index.ts"), "export const liveFromWorktree = 3;");
  const linked = openLiveProject(store, { paths: [worktree] });
  assert.match(store.entities(linked.id)[0].observed, /liveFromWorktree/);
  assert.equal(linked.commit, null);
  writeFileSync(join(root, "index.ts"), "export const changed = 2;");
  assert.equal(openLiveProject(store, { paths: [root] }).sourceMode, "committed");
  syncRepo(store, workspace.id, { live: true });
  assert.equal(store.workspace(workspace.id).commit, null);
  assert.equal(store.workspace(workspace.id).sourceMode, "live");
  assert.equal(store.proposals(workspace.id)[0].entityId, entity.id);
  assert.equal(readEvidence(store, workspace.id, entity.id, 0).lines[0], "export const initial = 1;");
  assert.equal(store.data(workspace.id).syncs[1].commit, workspace.commit);
});

test("the watcher detects a burst of working-tree changes and honors pause and resume", { timeout: 30_000 }, async t => {
  const root = scratch(t);
  const app = join(root, "app");
  mkdirSync(app);
  writeFileSync(join(app, "first.ts"), "export const first = 0;");
  const database = join(root, "scratch.sqlite");
  const workspace = withStore(store => openLiveProject(store, { paths: [app] }), database);
  const stop = watchLocal(database);
  try {
    for (let index = 1; index <= 8; index++) writeFileSync(join(app, "first.ts"), `export const value${index} = ${index};`);
    const until = async (predicate: () => boolean) => {
      const end = Date.now() + 10_000;
      while (Date.now() < end && !predicate()) await delay(100);
      assert.ok(predicate(), "watcher eventually converges");
    };
    const data = () => withStore(store => store.data(workspace.id), database);
    await until(() => data().proposals[0]?.patch.observed?.includes("value8") === true);
    assert.equal(data().syncs.length, 2, "the burst produced one new snapshot");
    withStore(store => pauseLocal(store, workspace.id, true), database);
    writeFileSync(join(app, "second.ts"), "export const second = 2;");
    await delay(1600);
    assert.equal(data().syncs.length, 2);
    withStore(store => pauseLocal(store, workspace.id, false), database);
    await until(() => data().entities.some(item => item.name === "second"));
    assert.equal(withStore(store => localStatus(store, workspace.id).error, database), null);
  } finally { stop(); }
});

test("the watcher recovers after a busy SQLite writer without losing pending source changes", { timeout: 20_000 }, async t => {
  const database = join(scratch(t), "scratch.sqlite");
  const app = join(scratch(t), "source");
  mkdirSync(app);
  const file = join(app, "module.ts");
  writeFileSync(file, "export const before = 1;");
  const workspace = withStore(store => {
    store.get("PRAGMA journal_mode=WAL");
    return openLiveProject(store, { paths: [app] });
  }, database);
  const messages: string[] = [];
  const writer = new DatabaseSync(database);
  writer.exec("BEGIN IMMEDIATE");
  let stop: (() => void) | undefined;
  try {
    writeFileSync(file, "export const after = 2;");
    stop = watchLocal(database, message => messages.push(String(message)));
  } finally {
    writer.exec("ROLLBACK");
    writer.close();
  }
  try {
    assert.deepEqual(messages, ["Filesystem watcher: database busy; retrying."]);
    assert.equal(withStore(store => store.data(workspace.id).syncs.length, database), 1, "reads still use the published snapshot");
    const deadline = Date.now() + 8_000;
    const published = () => withStore(store => store.data(workspace.id).syncs.length, database);
    while (published() === 1 && Date.now() < deadline) await delay(100);
    assert.equal(published(), 2);
    assert.equal(withStore(store => localStatus(store, workspace.id).error, database), null);
  } finally { stop?.(); }
});

test("old SQLite sync runs migrate with commit provenance", t => {
  const file = join(scratch(t), "old.sqlite");
  const legacy = new DatabaseSync(file);
  const version = migrations.findIndex(migration => migration.includes("ADD COLUMN source_snapshot"));
  for (const migration of migrations.slice(0, version)) legacy.exec(migration);
  legacy.exec(`PRAGMA user_version=${version};
    INSERT INTO workspaces(id,name,commit_id,team_id) VALUES ('old','Old','abc','local');
    INSERT INTO sync_runs (workspace_id,commit_id,changed,indexed,created_at) VALUES ('old','abc',1,1,'then');`);
  legacy.close();
  withStore(store => assert.deepEqual(store.data("old").syncs[0], { commit: "abc", snapshot: null, changed: 1, indexed: 1, createdAt: "then" }), file);
});

test("ZIP provider reads content in memory and rejects traversal entries", async t => {
  const root = scratch(t);
  // A stored one-entry ZIP created from constant fixture bytes; no system archive tool or extraction.
  const zip = Buffer.from("UEsDBBQAAAAAAAAAIQAIqm9zBQAAAAUAAAAHAAAAZmlsZS5weWhlbGxvUEsBAhQDFAAAAAAAAAAhAAiqb3MFAAAABQAAAAcAAAAAAAAAAAAAAIABAAAAAGZpbGUucHlQSwUGAAAAAAEAAQA1AAAAKgAAAAAA", "base64");
  zip.writeUInt32LE(0x3610a686, 14); // CRC-32 of "hello", local file header.
  zip.writeUInt32LE(0x3610a686, 58); // Central directory header.
  const file = join(root, "fixture.zip");
  writeFileSync(file, zip);
  const source = await archiveSource(file);
  assert.deepEqual(source.files.map(entry => entry.path), ["file.py"]);
  assert.equal(source.read(source.files).get(source.files[0].blob), "hello");
  for (let offset = zip.indexOf("file.py"); offset !== -1; offset = zip.indexOf("file.py", offset + 7)) zip.write("../x.py", offset);
  writeFileSync(file, zip);
  await assert.rejects(archiveSource(file), /ZIP/);
});

test("project agent adapters preview, merge, launch, repair, disconnect and roll back in isolated configurations", async t => {
  const scratchDir = mkdtempSync(join(tmpdir(), "sema agent test "));
  const root = join(scratchDir, "my project");
  mkdirSync(join(root, "packages", "nested"), { recursive: true });
  mkdirSync(join(root, ".codex"));
  writeFileSync(join(root, "entry.ts"), "export const entry = true;");
  writeFileSync(join(root, "packages", "nested", "example.ts"), "export const example = true;");
  writeFileSync(join(root, ".codex", "config.toml"), "# preserve this comment\n[mcp_servers.other]\ncommand = 'other'\n");
  writeFileSync(join(root, "opencode.jsonc"), "{ // preserve this comment\n  \"mcp\": {\"servers\": { \"other\": {\"type\":\"local\",\"command\":[\"other\"]} }},\n}\n");
  const claude = join(root, ".mcp.json");
  const original = '{"mcpServers":{"other":{"command":"other","args":[]}}}\n';
  writeFileSync(claude, original);
  const database = join(scratchDir, "agents.sqlite");
  const store = new Store(database);
  t.after(() => { store.close(); rmSync(scratchDir, { recursive: true, force: true, maxRetries: 3 }); });
  const project = openLiveProject(store, { paths: [root] });
  const nested = openLiveProject(store, { paths: [join(root, "packages", "nested")] });
  assert.equal(projectAt(store, join(root, "packages")).id, project.id);
  assert.equal(projectAt(store, join(root, "packages", "nested")).id, nested.id);
  assert.throws(() => projectAt(store, scratchDir), /not under an open/);
  const script = resolve("bin/sembrel.js");
  for (const name of ["claude", "codex", "opencode", "cursor", "vscode"] as const) {
    const preview = (operation: AgentOperation) => previewAgent(store, project.id, name, operation, true, script, database);
    const apply = (operation: AgentOperation, fingerprint = preview(operation).fingerprint) =>
      applyAgent(store, project.id, name, operation, true, script, database, fingerprint);
    const plan = preview("connect");
    if (name !== "cursor") assert.match(readFileSync(plan.path, "utf8"), /other/);
    assert.throws(() => apply("connect", "bad-stamp"), /changed since preview/);
    apply("connect");
    const saved = readFileSync(plan.path, "utf8");
    if (name !== "cursor") assert.match(saved, /other/);
    if (name === "codex" || name === "opencode") assert.match(saved, /preserve this comment/);
    assert.match(saved, /sembrel/);
    assert.equal(registeredAgent(store, root, name).workspace, project.id);
    assert.equal(registeredAgent(store, root, name).readOnly, true);
    assert.throws(() => registeredAgent(store, join(root, "packages", "nested"), name), /not active/);
    apply("connect");
    assert.equal(readFileSync(plan.path, "utf8"), saved);
    const status = () => agentInventory(store, project.id, script, database).find(item => item.client === name)!;
    assert.equal(status().configured, true);
    assert.equal(status().connectedAt, null);
    if (name === "claude") {
      const launch = JSON.parse(saved).mcpServers.sembrel;
      const transport = new StdioClientTransport({ ...launch, cwd: join(root, "packages"), stderr: "ignore" });
      const client = new Client({ name: "claude-code", version: "isolated-test" });
      await client.connect(transport);
      try {
        const { tools } = await client.listTools();
        assert.equal(client.getServerVersion()?.name, "sembrel");
        assert.ok(tools.some(tool => tool.name === "get_task_context"));
        assert.ok(!tools.some(tool => tool.name === "propose_entity"));
        assert.ok(status().connectedAt);
        assert.equal(status().contextAt, null);
        await client.callTool({ name: "get_task_context", arguments: { task: "Change the entry function" } });
        assert.ok(status().contextAt);
        apply("disconnect");
        const result = await client.callTool({ name: "get_product_overview" });
        assert.equal(result.isError, true);
        apply("rollback");
      } finally { await client.close(); }
      writeFileSync(plan.path, original);
      apply("repair");
    }
    apply("disconnect");
    assert.equal(status().configured, false);
    assert.throws(() => registeredAgent(store, root, name), /not active/);
    if (name !== "cursor") assert.match(readFileSync(plan.path, "utf8"), /other/);
    apply("rollback");
    assert.equal(status().configured, true);
    assert.throws(() => previewAgent(store, project.id, name, "rollback", true, script, database), /Rollback/);

    const permissions = (readOnly: boolean) => {
      const plan = previewAgent(store, project.id, name, "permissions", readOnly, script, database);
      assert.equal(plan.currentScope, readOnly ? "propose" : "read");
      assert.equal(plan.proposedScope, readOnly ? "read" : "propose");
      assert.equal(plan.fileChanged, false);
      applyAgent(store, project.id, name, "permissions", readOnly, script, database, plan.fingerprint);
      assert.equal(readFileSync(plan.path, "utf8"), saved);
      assert.equal(status().readOnly, readOnly);
    };
    const protocolClient = async (adapter = name) => {
      const { command, args } = agentLaunch(store, project.id, adapter, script, database);
      const client = new Client({ name: "scripted-permissions-test", version: "1" });
      await client.connect(new StdioClientTransport({ command, args, stderr: "ignore" }));
      return client;
    };
    const call = async (client: Client, tool: string, args: Record<string, unknown> = {}) => {
      const result = await client.callTool({ name: tool, arguments: args });
      assert.equal(result.isError, undefined, JSON.stringify(result));
      return JSON.parse((result.content as { text: string }[])[0].text);
    };
    const start = { change: { operation: "start", title: "Investigate entry", objective: "Document how the entry flag works" } };
    const reader = await protocolClient();
    try {
      const info = await call(reader, "get_server_info");
      assert.equal(info.scope, "read");
      assert.equal(info.workspace.id, project.id);
      assert.equal(info.capabilities.sessionCreation, false);
      assert.match(info.guidance, /Change permissions/);
      assert.equal((await call(reader, "get_product_overview")).workspace.id, project.id);
      assert.ok(!(await reader.listTools()).tools.some(tool => tool.name === "manage_session"));
      assert.equal((await reader.callTool({ name: "manage_session", arguments: start })).isError, true);
      permissions(false);
      assert.equal((await reader.callTool({ name: "get_server_info" })).isError, true);
    } finally { await reader.close(); }

    const contributor = await protocolClient();
    try {
      const info = await call(contributor, "get_server_info");
      assert.equal(info.scope, "propose");
      assert.equal(info.capabilities.handoffCreation, true);
      assert.equal(info.humanApprovalRequired, true);
      const { tools } = await contributor.listTools();
      assert.ok(tools.some(tool => tool.name === "manage_session"));
      assert.ok(!tools.some(tool => /approve|permission|credential/.test(tool.name)));
      if (name === "opencode") {
        const session = await call(contributor, "manage_session", start);
        const snapshot = store.workspace(project.id).snapshot;
        const event = await call(contributor, "manage_session", { change: { operation: "record", sessionId: session.id,
          kind: "discovery", content: "The entry module exports a true flag.", paths: ["entry.ts"], snapshot } });
        assert.equal(event.sourceRefs[0].path, "entry.ts");
        const proposal = await call(contributor, "propose_entity", { kind: "requirement", name: "Expose the entry flag",
          expected: "The entry module exposes a flag.", rationale: "Callers can rely on the entry module exposing its flag.", sources: [{ path: "entry.ts" }] });
        assert.ok(proposal.id);
        const handoff = await call(contributor, "manage_session", { change: { operation: "save-handoff", sessionId: session.id,
          paths: ["entry.ts"], snapshot, data: { progress: "Located the flag.", nextActions: ["Check its callers."] } } });
        const separateReader = await protocolClient("claude");
        try {
          assert.equal((await call(separateReader, "get_server_info")).scope, "read");
          assert.equal((await call(separateReader, "get_session_context", { handoffId: handoff.id })).handoff.id, handoff.id);
        } finally { await separateReader.close(); }
      }
      permissions(true);
      assert.equal((await contributor.callTool({ name: "manage_session", arguments: start })).isError, true);
      assert.equal((await contributor.callTool({ name: "get_server_info" })).isError, true);
      const downgraded = await protocolClient();
      try { assert.equal((await call(downgraded, "get_server_info")).scope, "read"); }
      finally { await downgraded.close(); }
      apply("rollback");
      assert.equal(status().readOnly, false);
      assert.equal((await contributor.callTool({ name: "manage_session", arguments: start })).isError, true);
      const restored = await protocolClient();
      try { assert.equal((await call(restored, "get_server_info")).scope, "propose"); }
      finally { await restored.close(); }
      permissions(true);
    } finally { await contributor.close(); }
  }
});

test("legacy managed Codex configuration still connects and changes name only after approval", async t => {
  const folder = mkdtempSync(join(tmpdir(), "sembrel agent migration "));
  const root = join(folder, "project");
  mkdirSync(join(root, ".codex"), { recursive: true });
  writeFileSync(join(root, "entry.ts"), "export const holds = true;");
  const database = join(folder, "sema.sqlite");
  const store = new Store(database);
  t.after(() => { store.close(); rmSync(folder, { recursive: true, force: true, maxRetries: 3 }); });
  const project = openLiveProject(store, { paths: [root] });
  const path = join(project.repo!, ".codex", "config.toml");
  const script = resolve("bin/sembrel.js");
  const args = [resolve("bin/sema.js"), "mcp", "--db", database, "--project", project.repo!, "--agent-client", "codex"];
  const entry = { command: process.execPath, args };
  const unrelated = "# The user's configuration\n[mcp_servers.other]\ncommand = 'other'\n";
  const legacy = `${unrelated}# >>> Sema MCP (managed)\n[mcp_servers.sema]\ncommand = ${JSON.stringify(entry.command)}\nargs = ${JSON.stringify(args)}\n# <<< Sema MCP (managed)\n`;
  writeFileSync(path, legacy);
  const status = () => agentInventory(store, project.id, script, database).find(item => item.client === "codex")!;
  assert.throws(() => previewAgent(store, project.id, "codex", "repair", false, script, database), /not managed/);
  store.run("INSERT INTO local_agents (workspace_id,client,config_path,entry,read_only) VALUES (?,?,?,?,?)",
    project.id, "codex", path, JSON.stringify(entry), 1);
  assert.equal(status().legacy, true);
  const client = new Client({ name: "codex-mcp-client", version: "isolated-test" });
  try {
    await client.connect(new StdioClientTransport({ ...entry, stderr: "ignore" }));
    assert.equal(client.getServerVersion()?.name, "sembrel");
    assert.match(JSON.stringify(await client.callTool({ name: "get_product_overview", arguments: {} })), /project/);
    assert.ok(status().connectedAt);
  } finally { await client.close(); }
  const migration = previewAgent(store, project.id, "codex", "repair", false, script, database);
  assert.match(migration.snippet, /Remove managed server sema/);
  assert.match(migration.snippet, /\[mcp_servers\.sembrel\]/);
  assert.equal(migration.readOnly, true);
  assert.equal(readFileSync(path, "utf8"), legacy);
  writeFileSync(path, legacy + "# changed since preview\n");
  assert.throws(() => applyAgent(store, project.id, "codex", "repair", false, script, database, migration.fingerprint), /changed since preview/);
  writeFileSync(path, legacy);
  applyAgent(store, project.id, "codex", "repair", false, script, database, migration.fingerprint);
  assert.ok(readFileSync(path, "utf8").startsWith(unrelated));
  assert.equal(status().configured, true);
  assert.equal(status().legacy, false);
  assert.equal(status().connectedAt, null);
  const rollback = previewAgent(store, project.id, "codex", "rollback", true, script, database);
  applyAgent(store, project.id, "codex", "rollback", true, script, database, rollback.fingerprint);
  assert.equal(readFileSync(path, "utf8"), legacy);
  assert.equal(status().legacy, true);
});
