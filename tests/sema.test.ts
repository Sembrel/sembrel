import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { watchLocal } from "../core/local-watch.ts";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { addEntity, contextForPath, editEntity, editProposal, impact, importRepo, openLiveProject, propose, readEvidence, review, scheduleProposal, seedDemo, setLink,
  syncRepo, verifyEntity } from "../core/service.ts";
import { createSession, localOperatorId } from "../core/accounts.ts";
import { Store, withStore } from "../core/store.ts";
import { possibleDiscrepancy } from "../core/model.ts";
import { migrations } from "../core/migrations.ts";

const cli = resolve("bin/sema.js");

test("opening a phase-one database preserves existing workspaces, intent, and queued proposals", t => {
  const folder = mkdtempSync(join(tmpdir(), "sema-migration-"));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  const file = join(folder, "legacy.sqlite");
  const legacy = new DatabaseSync(file);
  legacy.exec(migrations[0]);
  legacy.exec(`
    PRAGMA user_version=1;
    INSERT INTO workspaces (id,name,demo) VALUES ('original','Original workspace',0);
    INSERT INTO entities VALUES ('original','drafts',NULL,'requirement','Drafts','','Keep drafts private.','','[]',
      'verified',NULL,3,'2026-01-01T00:00:00.000Z');
    INSERT INTO proposals VALUES ('original','first-proposal','drafts','agent','pending','Clarify scope',
      '{"expected":"Drafts are private until publication."}',3,'2026-01-01T00:00:00.000Z');
  `);
  legacy.close();
  withStore(store => {
    assert.equal(store.workspace("original").name, "Original workspace");
    const original = store.entity("original", "drafts");
    assert.equal(original.expected, "Keep drafts private.");
    assert.equal(original.version, 3);
    assert.equal(original.verification, "verified");
    const proposal = store.proposal("original", "first-proposal");
    assert.equal(proposal.editVersion, 0);
    assert.equal(proposal.deferredUntil, null);
    assert.equal(proposal.patch.expected, "Drafts are private until publication.");
  }, file);
});

function repository(root: string) {
  mkdirSync(root);
  const git = (...args: string[]) => execFileSync("git", args, { cwd: root, stdio: "pipe" });
  git("init", "-q");
  git("config", "core.hooksPath", join(root, ".git", "no-hooks"));
  git("config", "user.name", "Sema Test");
  git("config", "user.email", "test@example.invalid");
  const write = (path: string, text: string | Buffer) => {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
  };
  const commit = (message: string) => {
    git("add", "-A");
    git("commit", "-qm", message);
  };
  const route = (status: number) => `import { create } from "../../../lib/notes";
export function POST() { return Response.json(create(), { status: ${status} }); }`;
  write("README.md", "# Notes test\n");
  write("package.json", '{"name":"notes-test","dependencies":{"next":"16"}}');
  write("app/api/notes/route.ts", route(201));
  write("lib/notes.ts", "export const create = () => ({ draft: true });");
  write("lib/secrets.ts", "export const placeholder = 41;");
  write("lib/generated.ts", "// @generated\nexport const generated = 1;");
  write("lib/binary.ts", Buffer.from([65, 0, 66]));
  write(".gitignore", "ignored.ts\n");
  write("ignored.ts", "export const ignored = 44;");
  commit("Initial committed fixture");
  return { root, commit, write, route };
}

test("import, evidence, incremental sync, review, deletion and persistence", t => {
  const directory = mkdtempSync(join(tmpdir(), "sema-integration-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const repo = repository(join(directory, "repo"));
  const db = join(directory, "sema.sqlite");

  const workspaceId = withStore(store => {
    const workspace = importRepo(store, { path: repo.root });
    assert.match(workspace.commit!, /^[a-f0-9]{40,64}$/);
    assert.equal(importRepo(store, { path: join(repo.root, "app") }).id, workspace.id);
    const initial = store.data(workspace.id);
    assert.equal(initial.entities.length, 4);
    const route = initial.entities.find(entity => entity.name === "POST /api/notes")!;
    const notesModule = initial.entities.find(entity => entity.name === "notes")!;
    assert.match(route.observed, /201/);
    assert.equal(route.sources[0].line, 2);
    assert.equal(route.sources[0].commit, workspace.commit);
    assert.equal(route.verification, "inferred");
    assert.deepEqual(impact(store, workspace.id, [notesModule.id]).map(item => [item.entity.id, item.distance]), [[notesModule.id, 0], [route.id, 1]]);
    assert.match(readEvidence(store, workspace.id, route.id, 0).lines.join("\n"), /status: 201/);

    const edited = editEntity(store, workspace.id, route.id, { name: route.name, description: "Create a draft.",
      expected: "Respond HTTP 201 after creating a draft.", parentId: null, version: route.version });
    const verified = verifyEntity(store, workspace.id, route.id, edited.version);
    repo.write("app/api/notes/route.ts", `${repo.route(201)}\n\n`);
    repo.commit("Formatting only");
    assert.equal(syncRepo(store, workspace.id).changed, 1);
    const refreshed = store.entity(workspace.id, route.id);
    assert.equal(refreshed.verification, verified.verification);
    assert.equal(store.proposals(workspace.id).length, 0);
    assert.notEqual(refreshed.sources[0].blob, route.sources[0].blob);
    repo.write("app/api/notes/route.ts", repo.route(202));
    assert.equal(syncRepo(store, workspace.id).changed, 0, "uncommitted writes do not move the index");
    repo.commit("Change response status");
    assert.equal(syncRepo(store, workspace.id).changed, 1);
    assert.equal(syncRepo(store, workspace.id).changed, 0);
    const proposal = store.proposals(workspace.id).find(item => item.status === "pending")!;
    assert.match(proposal.patch.observed!, /202/);
    assert.equal(proposal.patch.expected, undefined);
    assert.match(possibleDiscrepancy(proposal, verified)!, /HTTP 201/);
    assert.equal(store.entity(workspace.id, route.id).version, refreshed.version);
    assert.match(readEvidence(store, workspace.id, route.id, 0).lines.join("\n"), /status: 201/);
    assert.match(readEvidence(store, workspace.id, route.id, 0, proposal.id).lines.join("\n"), /status: 202/);
    assert.throws(() => readEvidence(store, workspace.id, notesModule.id, 0, proposal.id), /not found/);

    repo.write("README.md", "# Notes test\n\nA new paragraph.");
    repo.commit("Edit documentation separately");
    assert.equal(syncRepo(store, workspace.id).changed, 1);
    assert.equal(store.proposal(workspace.id, proposal.id).status, "pending");
    review(store, workspace.id, proposal.id, "accepted");
    const updated = store.entity(workspace.id, route.id);
    assert.equal(updated.expected, edited.expected);
    assert.equal(updated.verification, "unverified");
    assert.match(updated.observed, /202/);
    assert.match(readEvidence(store, workspace.id, route.id, 0).lines.join("\n"), /status: 202/);
    assert.equal(store.data(workspace.id, route.id).revisions.length, 5);

    rmSync(join(repo.root, "app", "api", "notes", "route.ts"));
    repo.commit("Remove the handler");
    assert.equal(syncRepo(store, workspace.id).changed, 1);
    const removed = store.proposals(workspace.id).find(item => item.entityId === route.id && item.status === "pending")!;
    assert.deepEqual(removed.patch.sources, []);
    review(store, workspace.id, removed.id, "accepted");
    assert.equal(store.entity(workspace.id, route.id).expected, edited.expected);
    assert.deepEqual(store.entity(workspace.id, route.id).sources, []);
    assert.match(store.entity(workspace.id, route.id).observed, /no longer present/);
    return workspace.id;
  }, db);

  const output = execFileSync(process.execPath, [cli, "status", "--workspace", workspaceId, "--db", db, "--json"], { encoding: "utf8" });
  assert.equal(JSON.parse(output).workspace.id, workspaceId);
});

test("workspace isolation, version checks, links and proposal review", t => {
  const directory = mkdtempSync(join(tmpdir(), "sema-model-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const repo = repository(join(directory, "repo"));
  const store = new Store(":memory:");
  t.after(() => store.close());
  const demo = seedDemo(store);
  assert.equal(seedDemo(store).id, demo.id);
  const other = importRepo(store, { path: repo.root });
  const requirement = store.entities(demo.id).find(entity => entity.kind === "requirement")!;
  assert.throws(() => store.entity(other.id, requirement.id), /not found/);
  assert.throws(() => propose(store, other.id, requirement.id, "Invalid", { expected: "Cannot write across workspaces" }), /not found/);
  const child = addEntity(store, demo.id, { kind: "requirement", name: "Child", description: "", expected: "", parentId: requirement.id });
  assert.throws(() => editEntity(store, demo.id, requirement.id, { ...requirement, parentId: child.id }), /cycle/);
  assert.throws(() => setLink(store, other.id, requirement.id, child.id, "depends on", false), /not found/);
  setLink(store, demo.id, child.id, requirement.id, "depends on", false);
  assert.equal(store.relationships(demo.id).find(item => item.from === child.id)?.to, requirement.id);
  setLink(store, demo.id, child.id, requirement.id, "depends on", true);
  assert.equal(store.relationships(demo.id).find(item => item.from === child.id), undefined);
  const queued = propose(store, demo.id, requirement.id, "Clarify", { expected: "New intent" });
  assert.equal(propose(store, demo.id, requirement.id, "Clarify", { expected: "New intent" }).id, queued.id);
  assert.equal(store.entity(demo.id, requirement.id).expected, requirement.expected);
  editEntity(store, demo.id, requirement.id, { ...requirement, description: "Changed while the proposal was open." });
  assert.throws(() => review(store, demo.id, queued.id, "accepted"), /older revision/);
  assert.throws(() => editEntity(store, demo.id, requirement.id, requirement), /entity changed/);
  assert.equal(review(store, demo.id, queued.id, "dismissed").status, "dismissed");
  const fresh = propose(store, demo.id, requirement.id, "Clarify", { expected: "New intent" });
  assert.ok(scheduleProposal(store, demo.id, fresh.id, true).deferredUntil! > Date.now());
  const refined = editProposal(store, demo.id, fresh.id, fresh.editVersion, { expected: "Reviewed human wording" });
  assert.throws(() => review(store, demo.id, fresh.id, "accepted", fresh.editVersion), /was edited/);
  assert.equal(scheduleProposal(store, demo.id, refined.id, false).deferredUntil, null);
  review(store, demo.id, refined.id, "accepted", refined.editVersion);
  assert.equal(store.entity(demo.id, requirement.id).expected, "Reviewed human wording");
});

test("a stdio MCP client can query relationships and queue an update without mutating intent", async t => {
  const directory = mkdtempSync(join(tmpdir(), "sema-mcp-"));
  const db = join(directory, "sema.sqlite");
  const { workspace, requirement } = withStore(store => {
    const workspace = seedDemo(store);
    return { workspace, requirement: store.entities(workspace.id).find(entity => entity.kind === "requirement")! };
  }, db);
  const client = new Client({ name: "sema-test-client", version: "1.0.0" });
  t.after(async () => {
    await client.close();
    rmSync(directory, { recursive: true, force: true });
  });
  await client.connect(new StdioClientTransport({
    command: process.execPath, args: [cli, "mcp", "--workspace", workspace.id, "--db", db], stderr: "pipe",
  }));
  const { tools } = await client.listTools();
  for (const name of ["get_project_briefing", "get_session_context", "manage_session"]) assert.ok(tools.some(tool => tool.name === name));
  async function call(name: string, args: Record<string, unknown> = {}) {
    const result = await client.callTool({ name, arguments: args });
    assert.ok(!result.isError, JSON.stringify(result));
    const content = result.content as { type: string; text: string }[];
    return JSON.parse(content[0].text);
  }
  assert.equal((await call("get_product_overview")).workspace.id, workspace.id);
  assert.ok((await call("search_knowledge", { query: "drafts" })).some((item: { id: string }) => item.id === requirement.id));
  assert.equal((await call("get_feature", { entity: "POST /api/notes" })).entity.kind, "feature");
  assert.equal((await call("get_system", { entity: "notes" })).entity.kind, "system");
  assert.equal((await call("get_requirements"))[0].id, requirement.id);
  assert.equal((await call("get_decisions"))[0].name, "Private by default");
  assert.equal((await call("get_dependencies", { entity: requirement.id })).length, 2);
  assert.equal((await call("get_related_files", { entity: requirement.id }))[0].path, "lib/notes.ts");
  assert.ok((await call("get_change_impact", { type: "path", value: "lib/storage.ts" })).some((row: { distance: number }) => row.distance === 2));
  const context = await call("get_task_context", { task: "Keep new notes as private drafts", budget: 600 });
  assert.equal(context.requirements[0].id, requirement.id);
  assert.equal(context.requirements[0].basis, "approved");
  assert.equal(context.requirements[0].coverage.status, "evidence");
  assert.ok(context.decisions.some((item: { name: string }) => item.name === "Private by default"));
  assert.ok(context.budget.used <= 600);
  const tight = await call("get_task_context", { task: "notes route storage drafts publish listing", budget: 300 });
  assert.equal(tight.budget.complete, false);
  assert.ok(tight.omitted.length > 0);
  const expanded = await call("expand_context", { references: [tight.omitted[0].id] });
  assert.equal(expanded.entities.length, 1);
  assert.equal((await call("get_task_context", { task: "rotate a telemetry lateralizer" })).entities.length, 0);
  assert.equal((await call("get_coverage")).summary.total, 1);
  const interpretation = await call("propose_interpretation", { entity: requirement.id, category: "business rule", confidence: "medium",
    claim: "New notes begin unpublished.", path: requirement.sources[0].path, blob: requirement.sources[0].blob });
  assert.equal(interpretation.state, "pending");
  assert.equal(interpretation.origin, "agent");
  assert.match(interpretation.actor, /sema-test-client/);
  assert.equal((await call("propose_knowledge_update", { entity: requirement.id, summary: "Clarify draft intent", expected: "Always create a draft." })).status, "pending");
  const decision = await call("record_decision", { title: "Drafts are listed only to their author", decision: "Unpublished notes never appear in shared lists.",
    rationale: "Discovered while reading the listing query." , relatesTo: [requirement.id] });
  assert.equal(decision.status, "pending");
  assert.equal(decision.payload.links[0].target, requirement.id);
  const rule = await call("propose_entity", { kind: "requirement", name: "Published notes appear in listings", expected: "Listing returns only published notes.",
    rationale: "listNotes filters on published: true." });
  assert.equal(rule.type, "entity");
  const link = await call("propose_link", { from: requirement.id, to: "POST /api/notes", label: "enforced by", rationale: "The create handler calls createNote." });
  assert.equal(link.type, "link");
  const report = await call("report_discrepancy", { entity: requirement.id, observation: "Fixture: a hypothetical handler publishes immediately.",
    path: requirement.sources[0].path });
  assert.equal(report.state, "pending");
  assert.equal((await call("record_work", { summary: "Added publish button to note page", reason: "Authors asked to share finished notes.",
    entities: [requirement.id], paths: ["app/notes/[id]/page.tsx"] })).recorded, true);
  withStore(store => {
    assert.equal(store.entity(workspace.id, requirement.id).expected, requirement.expected, "agents cannot rewrite approved intent");
    assert.equal(store.entity(workspace.id, requirement.id).verification, "verified");
    assert.equal(store.proposals(workspace.id).length, 1);
    assert.equal(store.all("SELECT * FROM capture_proposals WHERE workspace_id=?", workspace.id).length, 3);
    assert.equal(store.all("SELECT * FROM work_records WHERE workspace_id=?", workspace.id).length, 1);
    assert.equal(store.entities(workspace.id).some(item => item.name === "Published notes appear in listings"), false);
  }, db);
});

test("independent MCP clients transfer live findings, approved knowledge and a stale handoff across restarts", { timeout: 60_000 }, async t => {
  const folder = mkdtempSync(join(tmpdir(), "sembrel-workflow-"));
  const root = join(folder, "project"), db = join(folder, "scratch.sqlite");
  mkdirSync(root);
  const implementation = join(root, "draft.mjs"), testPath = join(root, "draft.test.mjs");
  writeFileSync(implementation, "export const draft = () => ({ published: false, version: 1 });\n");
  writeFileSync(testPath, 'import assert from "node:assert/strict";\nimport { draft } from "./draft.mjs";\nassert.equal(draft().published, false);\n');
  const { workspace, requirement } = withStore(store => {
    const workspace = openLiveProject(store, { paths: [root] });
    const requirement = addEntity(store, workspace.id, { kind: "requirement", name: "Drafts start unpublished",
      description: "", expected: "Creating a draft sets published to false.", parentId: null });
    setLink(store, workspace.id, requirement.id, contextForPath(store, workspace.id, "draft.mjs")[0].id, "implemented by", false);
    verifyEntity(store, workspace.id, requirement.id, store.entity(workspace.id, requirement.id).version);
    return { workspace, requirement };
  }, db);
  const stop = watchLocal(db);
  const clients: Client[] = [];
  t.after(async () => {
    stop();
    await Promise.all(clients.map(client => client.close()));
    rmSync(folder, { recursive: true, force: true, maxRetries: 3 });
  });
  async function connect(name: string) {
    const client = new Client({ name, version: "1" });
    clients.push(client);
    await client.connect(new StdioClientTransport({ command: process.execPath, args: [cli, "mcp", "--workspace", workspace.id, "--db", db] }));
    return client;
  }
  let client = await connect("first-scripted-client");
  const call = async (name: string, args: Record<string, unknown> = {}) => {
    const result = await client.callTool({ name, arguments: args });
    assert.equal(Boolean(result.isError), false, JSON.stringify(result));
    return JSON.parse((result.content as { text: string }[])[0].text);
  };
  async function waitForSnapshot(previous: string) {
    const end = Date.now() + 10_000;
    while (Date.now() < end) {
      const { workspace: current } = await call("get_product_overview");
      if (current.snapshot !== previous) return current.snapshot as string;
      await delay(150);
    }
    assert.fail("Live watcher did not publish a new snapshot");
  }
  const task = "Change the draft version while keeping it unpublished";
  const briefing = await call("get_project_briefing");
  assert.equal(briefing.budget.target, 500);
  assert.ok(briefing.budget.estimatedTokens <= 500);
  const initial = await call("get_task_context", { task, retrieval: "structural" });
  assert.ok(initial.requirements.some((item: { id: string; basis: string }) => item.id === requirement.id && item.basis === "approved"));
  const session = await call("manage_session", { change: { operation: "start", title: "Draft version", objective: task } });
  assert.equal(session.startingSnapshot, workspace.snapshot);
  await call("manage_session", { change: { operation: "record", sessionId: session.id, kind: "discovery",
    content: "The draft constructor keeps its publication flag false.", paths: ["draft.mjs"], snapshot: workspace.snapshot } });
  writeFileSync(implementation, "export const draft = () => ({ published: false, version: 2 });\n");
  execFileSync(process.execPath, [testPath], { cwd: root });
  const revision = await waitForSnapshot(workspace.snapshot!);
  await call("manage_session", { change: { operation: "record", sessionId: session.id, kind: "verification",
    content: "Ran draft.test.mjs with Node; passed.", paths: ["draft.test.mjs"], snapshot: revision } });
  const results = [{ path: "draft.test.mjs", outcome: "passed", requirement: requirement.id }];
  assert.equal((await client.callTool({ name: "report_test_results", arguments: { results } })).isError, true);
  await call("report_test_results", { snapshot: revision, results });
  let traced = await call("get_change_impact", { value: "draft.mjs", type: "path", detail: true });
  assert.ok(traced.mapped.some((row: { distance: number }) => row.distance > 0));
  assert.match(JSON.stringify(traced.requirements), /Drafts start unpublished/);
  const proposed = await call("record_decision", { title: "Store the draft version beside its publication state",
    decision: "A draft carries a version separately from its publication flag.", rationale: "The draft constructor returns both fields.",
    sources: [{ path: "draft.mjs" }], relatesTo: [requirement.id] });
  assert.equal(proposed.status, "pending");
  const reviewer = withStore(store => {
    assert.ok(!store.entities(workspace.id).some(item => item.name === proposed.payload.name));
    return createSession(store, localOperatorId);
  }, db);
  const previousDatabase = process.env.SEMBREL_DB;
  process.env.SEMBREL_DB = db;
  try {
    const { POST } = await import("../app/api/workspace/route.ts");
    const review = (body: object) => POST(new Request("http://127.0.0.1:3000/api/workspace", {
      method: "POST", headers: { host: "127.0.0.1:3000", origin: "http://127.0.0.1:3000",
        "content-type": "application/json", cookie: `sema_session=${reviewer}` },
      body: JSON.stringify({ workspace: workspace.id, ...body }),
    }));
    const response = await review({ action: "review-capture", id: proposed.id, accept: true });
    assert.equal(response.status, 200, await response.clone().text());
    const { result } = await response.json();
    const decision = withStore(store => store.entity(workspace.id, result.resultId), db);
    const verify = await review({ action: "verify", id: decision.id, version: decision.version });
    assert.equal(verify.status, 200, await verify.text());
    assert.equal(withStore(store => store.entity(workspace.id, requirement.id).expected, db), requirement.expected);
  } finally {
    if (previousDatabase === undefined) delete process.env.SEMBREL_DB;
    else process.env.SEMBREL_DB = previousDatabase;
  }
  const handoff = await call("manage_session", { change: { operation: "save-handoff", sessionId: session.id,
    paths: ["draft.mjs"], snapshot: revision, data: { progress: "Changed the version; review the remaining callers.",
      tests: ["draft.test.mjs passed"], remaining: ["Check the latest source."], nextActions: ["Verify publication remains false."] } } });
  await client.close();
  writeFileSync(implementation, "export const draft = () => ({ published: false, version: 3 });\n");
  client = await connect("second-scripted-client");
  await waitForSnapshot(revision);
  const recent = await call("get_session_context", { handoffStatus: "open" });
  assert.equal(recent.handoffs[0].id, handoff.id);
  const resumed = await call("get_session_context", { handoffId: handoff.id });
  assert.match(resumed.basis, /unverified/);
  assert.equal(resumed.handoff.freshness.snapshotChanged, true);
  assert.equal(resumed.handoff.freshness.staleRefs[0].path, "draft.mjs");
  const lifecycle = (status: string, expectedVersion: number) => call("manage_session", { change: {
    operation: "update-handoff", handoffId: handoff.id, status, expectedVersion } });
  const inProgress = await lifecycle("resumed", resumed.handoff.version);
  execFileSync(process.execPath, [testPath], { cwd: root });
  await lifecycle("completed", inProgress.version);
  await client.close();
  client = await connect("restart-scripted-client");
  assert.equal((await call("get_session_context", { handoffId: handoff.id })).handoff.status, "completed");
  const inspect = (command: string, ...args: string[]) => JSON.parse(execFileSync(process.execPath,
    [cli, command, ...args, "--workspace", workspace.id, "--db", db, "--json"], { encoding: "utf8" }));
  assert.equal(inspect("handoff", handoff.id).handoff.status, "completed");
  assert.equal(inspect("sessions", session.id).events[0].kind, "verification");
  assert.equal(inspect("briefing", "--budget", "standard").budget.target, 1500);
  const later = await call("get_task_context", { task, budget: 4_000 });
  assert.ok(later.decisions.some((item: { name: string; basis: string }) => item.name === proposed.payload.name && item.basis === "approved"));
  assert.equal((await call("get_verification", { requirement: requirement.id })).records[0].snapshot, revision);
  await call("report_discrepancy", { entity: requirement.id, observation: "Investigate whether the flag is overwritten downstream.", path: "draft.mjs" });
  traced = await call("get_change_impact", { value: "draft.mjs", type: "path", detail: true });
  assert.ok(traced.requirements.some((row: { id: string; signal: string }) => row.id === requirement.id && row.signal === "potential-drift"));
});

test("an extractor upgrade re-extracts unchanged commits without flooding review", t => {
  const directory = mkdtempSync(join(tmpdir(), "sema-upgrade-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const repo = repository(join(directory, "repo"));
  withStore(store => {
    const workspace = importRepo(store, { path: repo.root });
    assert.equal(syncRepo(store, workspace.id).changed, 0);
    const readme = store.entities(workspace.id).find(item => item.sources[0]?.path === "README.md")!;
    // Simulate an index written by an older extractor that stored a different observation.
    store.run("UPDATE file_index SET data=json_set(data, '$.extractor', 1) WHERE workspace_id=?", workspace.id);
    store.run("UPDATE entities SET observed='A README documents this part of the repository.' WHERE workspace_id=? AND id=?", workspace.id, readme.id);
    const result = syncRepo(store, workspace.id);
    assert.ok(result.changed > 0, "outdated files are re-extracted without a new commit");
    assert.equal(store.proposals(workspace.id).filter(item => item.status === "pending").length, 0, "identical code needs no review");
    const refreshed = store.entity(workspace.id, readme.id);
    assert.match(refreshed.observed, /^README/);
    assert.equal(store.data(workspace.id, readme.id).revisions[0].reason, "Observation refreshed by an extractor upgrade; source unchanged");
    assert.equal(syncRepo(store, workspace.id).changed, 0);
  }, join(directory, "sema.sqlite"));
});

test("read-only stdio exposes no mutation tools", async t => {
  const directory = mkdtempSync(join(tmpdir(), "sema-mcp-ro-"));
  const db = join(directory, "sema.sqlite");
  const workspace = withStore(store => seedDemo(store), db);
  const client = new Client({ name: "sema-read-only", version: "1.0.0" });
  t.after(async () => { await client.close(); rmSync(directory, { recursive: true, force: true }); });
  await client.connect(new StdioClientTransport({ command: process.execPath, args: [cli, "mcp", "--workspace", workspace.id, "--db", db, "--read-only"], stderr: "pipe" }));
  const { tools } = await client.listTools();
  for (const name of ["get_project_briefing", "get_session_context"]) assert.ok(tools.some(tool => tool.name === name));
  assert.ok(!tools.some(tool => tool.name === "manage_session"));
  assert.ok(tools.every(tool => tool.annotations?.readOnlyHint));
});
