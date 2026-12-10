import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { acceptInvitation, authorizeRepository, createSession, createTeam, deleteAccount, invite, removeMember, setRole,
  signInWithGitHub, teamsFor } from "../core/accounts.ts";
import { proposeEntity, reportDiscrepancy, reviewCapture } from "../core/capture.ts";
import { requirementCoverage } from "../core/coverage.ts";
import { handleDelivery } from "../core/github/webhook.ts";
import { connectRepository, connection } from "../core/github/repositories.ts";
import { authenticateMcp, issueCredential } from "../core/mcp-access.ts";
import { migrations } from "../core/migrations.ts";
import { exportAccount, exportTeam, importBundle } from "../core/portable.ts";
import { resetLimits } from "../core/rate-limit.ts";
import { createWorkspace, openLiveProject, purgeWorkspace, seedDemo } from "../core/service.ts";
import { Store, withStore } from "../core/store.ts";
import { ensureQuota, record } from "../core/usage.ts";
import { finishIntelligence } from "../eval/cold-start.ts";

process.env.SEMA_LOG_LEVEL ??= "error";
const origin = "http://127.0.0.1:4400";

function hosted(t: test.TestContext) {
  const folder = mkdtempSync(join(tmpdir(), "sema-accounts-"));
  const saved = { ...process.env };
  Object.assign(process.env, { SEMA_MODE: "hosted", SEMA_PUBLIC_URL: origin, SEMA_SECRET: "x".repeat(40), SEMA_DB: join(folder, "sema.sqlite") });
  t.after(() => {
    for (const key of ["SEMA_MODE", "SEMA_PUBLIC_URL", "SEMA_SECRET", "SEMA_DB", "SEMA_LIMIT_REPOSITORIES"]) {
      if (saved[key] === undefined) delete process.env[key]; else process.env[key] = saved[key];
    }
    rmSync(folder, { recursive: true, force: true });
  });
  resetLimits();
  return process.env.SEMA_DB!;
}

async function call(route: (request: Request) => Promise<Response>, token: string | null, body: object, headers: Record<string, string> = {}) {
  const response = await route(new Request(`${origin}/api/workspace`, { method: "POST", body: JSON.stringify(body), headers: {
    host: "127.0.0.1:4400", origin, "content-type": "application/json", ...(token ? { cookie: `sema_session=${token}` } : {}), ...headers,
  } }));
  return { status: response.status, body: await response.json() };
}

test("summary disclosure is shared by viewers and owners and cannot outlive their repository access", async t => {
  const db = hosted(t);
  const { POST } = await import("../app/api/workspace/route.ts");
  const { createMcp } = await import("../core/mcp.ts");
  const { Client } = await import("@modelcontextprotocol/sdk/client/index.js");
  const { InMemoryTransport } = await import("@modelcontextprotocol/sdk/inMemory.js");
  const secret = "AK" + "IA" + "2".repeat(16);
  const folder = join(dirname(db), "source");
  mkdirSync(folder);
  const path = join(folder, "literal.ts");
  writeFileSync(path, `export function literal() { return "${secret}"; }`);
  const setup = withStore(store => {
    const owner = signInWithGitHub(store, { id: 601, login: "fixture-owner" });
    const viewer = signInWithGitHub(store, { id: 602, login: "fixture-viewer" });
    const team = createTeam(store, owner, "Disclosure fixture");
    acceptInvitation(store, viewer, invite(store, owner, team.id, "viewer").token);
    const workspace = openLiveProject(store, { paths: [path], team: team.id }).id;
    finishIntelligence(store, workspace);
    const credential = issueCredential(store, workspace, "test", 1, "read", viewer.id);
    return { workspace, owner, viewer, team, credential, ownerSession: createSession(store, owner.id), viewerSession: createSession(store, viewer.id) };
  }, db);
  const { workspace, ownerSession, viewerSession } = setup;
  const query = { operation: "summary", from: "literal.ts#literal" };
  const plain = { action: "code-intelligence", workspace, query };
  const experimental = { ...plain, query: { ...query, knowledge: "ecma262-2025" } };
  const responses = await Promise.all([call(POST, ownerSession, plain), call(POST, viewerSession, experimental),
    call(POST, viewerSession, plain)]);
  for (const response of responses) {
    assert.equal(response.status, 200);
    assert.ok(!JSON.stringify(response.body).includes(secret));
    assert.equal(response.body.result.paths[0].exit.value.kind, "opaque-literal");
  }
  const cached = await call(POST, viewerSession, plain);
  assert.equal(cached.body.result.persistence.status, "reused");
  const server = createMcp(workspace, db, { scope: "read", actor: "fixture-viewer", transport: "stdio" });
  const client = new Client({ name: "disclosure-test", version: "1" });
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  try {
    await Promise.all([server.connect(serverSide), client.connect(clientSide)]);
    for (const ask of [query, experimental.query]) {
      const result = await client.callTool({ name: "inspect_intelligence", arguments: { query: ask } });
      assert.ok(!result.isError && !JSON.stringify(result).includes(secret));
      assert.match(JSON.stringify(result), /opaque-literal/);
    }
  } finally { await client.close(); await server.close(); }
  withStore(store => {
    assert.ok(!String(store.get("SELECT payload FROM intel_behavior_summaries WHERE workspace_id=?", workspace)?.payload).includes(secret));
    removeMember(store, setup.owner, setup.team.id, setup.viewer.id);
    assert.equal(authenticateMcp(store, `Bearer ${setup.credential.token}`), null);
  }, db);
  for (const request of [plain, experimental]) assert.equal((await call(POST, viewerSession, request)).status, 404);
  assert.equal((await call(POST, ownerSession, plain)).body.result.persistence.status, "reused");
});

test("hosted roles, tenant isolation, invitations, scoped credentials and account deletion", async t => {
  const db = hosted(t);
  const { POST } = await import("../app/api/workspace/route.ts");
  const { POST: GITHUB } = await import("../app/api/github/route.ts");
  const setup = withStore(store => {
    const alice = signInWithGitHub(store, { id: 101, login: "alice" });
    const bob = signInWithGitHub(store, { id: 102, login: "bob" });
    const mallory = signInWithGitHub(store, { id: 103, login: "mallory" });
    const acme = createTeam(store, alice, "Acme");
    const repo = seedDemo(store, acme.id);
    const personal = seedDemo(store, teamsFor(store, alice.id).find(team => team.personal)!.id);
    const entity = store.entities(repo.id).find(item => item.kind === "feature")!;
    return { alice, bob, mallory, acme, repo, personal, entity,
      tokens: { alice: createSession(store, alice.id), bob: createSession(store, bob.id), mallory: createSession(store, mallory.id) } };
  }, db);
  const { tokens, repo, acme, entity } = setup;

  for (const action of [{ action: "knowledge-coverage" }, { action: "project-briefing" }, { action: "session-context", query: {} },
    { action: "session-delete", id: "unknown" }, { action: "handoff-delete", id: "unknown" }, { action: "handoff-status", id: "unknown", status: "resumed", version: 1 }]) {
    assert.equal((await call(POST, tokens.mallory, { ...action, workspace: repo.id })).status, 404);
  }
  assert.equal((await call(POST, null, { action: "task", workspace: repo.id, task: "notes drafts" })).status, 401);
  assert.equal((await call(POST, tokens.alice, { action: "task", workspace: repo.id, task: "notes" }, { origin: "https://evil.example" })).status, 403);
  assert.equal((await call(POST, tokens.alice, { action: "login", key: "anything-at-all-long-enough" })).status, 400, "no key login when hosted");
  assert.equal((await call(POST, tokens.mallory, { action: "task", workspace: repo.id, task: "notes drafts" })).status, 404, "outsiders see not found");
  assert.equal((await call(POST, tokens.mallory, { action: "code-intelligence", workspace: repo.id, query: { operation: "status" } })).status, 404, "outsiders cannot read code analysis");
  assert.equal((await call(POST, tokens.mallory, { action: "code-intelligence", workspace: repo.id, query: { operation: "investigate", query: "List all routes" } })).status, 404, "outsiders cannot investigate repository registrations");
  assert.equal((await call(POST, tokens.mallory, { action: "code-intelligence", workspace: repo.id, query: { operation: "outcomes", from: "index.ts#save" } })).status, 404, "outsiders cannot read conditional outcomes");
  assert.equal((await call(POST, tokens.mallory, { action: "code-intelligence", workspace: repo.id, query: { operation: "effects", from: "index.ts#save" } })).status, 404, "outsiders cannot read composed effects or inquiries");
  for (const knowledge of [undefined, "ecma262-2025"]) {
    assert.equal((await call(POST, tokens.mallory, { action: "code-intelligence", workspace: repo.id,
      query: { operation: "summary", from: "index.ts#save", knowledge } })).status, 404, "outsiders cannot read behavioral summaries");
  }
  assert.equal((await call(POST, tokens.mallory, { action: "code-intelligence", workspace: repo.id, query: { operation: "concepts", from: "index.ts#save" } })).status, 404, "outsiders cannot read symbolic findings");
  assert.equal((await call(POST, tokens.mallory, { action: "code-intelligence-control", workspace: repo.id, operation: "cancel" })).status, 404, "outsiders cannot control intelligence jobs");
  assert.equal((await call(POST, tokens.mallory, { action: "code-intelligence-source", workspace: repo.id, query: { operation: "ranges", ranges: [{ path: "index.ts", start: 1, lines: 8 }] } })).status, 404, "outsiders cannot read intelligence evidence");
  assert.equal((await call(POST, tokens.mallory, { action: "evidence", workspace: repo.id, id: entity.id, index: 0 })).status, 404);
  const appearance = { action: "project-appearance", workspace: repo.id, iconMode: "image", displayName: "Draft notes",
    image: Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="32" height="32"><circle cx="16" cy="16" r="15" fill="red"/></svg>').toString("base64") };
  const { GET: icon } = await import("../app/api/workspace/icon/route.ts");
  const getIcon = (token: string) => icon(new Request(`${origin}/api/workspace/icon?workspace=${repo.id}`, {
    headers: { host: "127.0.0.1:4400", cookie: `sema_session=${token}` },
  }));
  assert.equal((await call(POST, tokens.mallory, appearance)).status, 404);
  assert.equal((await call(POST, tokens.mallory, { action: "project-icons", workspace: repo.id })).status, 404);
  assert.equal((await call(POST, tokens.mallory, { action: "rescan-project-icons", workspace: repo.id })).status, 404);
  const { normalizeProjectIcon } = await import("../core/project-icon-image.ts");
  const candidate = { id: "a".repeat(64), path: "resources/icon.png", reason: "Application icon convention",
    png: (await normalizeProjectIcon(Buffer.from(appearance.image, "base64"))).toString("base64") };
  withStore(store => store.run("INSERT INTO project_appearance(workspace_id,candidates,auto_revision,checked_at) VALUES (?,?,?,?)",
    repo.id, JSON.stringify([candidate]), store.workspace(repo.id).snapshot ?? store.workspace(repo.id).commit ?? "", Date.now()), db);
  assert.equal((await call(POST, tokens.alice, { ...appearance, image: undefined, candidate: "b".repeat(64) })).status, 400);
  assert.equal((await call(POST, tokens.alice, { ...appearance, image: undefined, candidate: candidate.id })).status, 200);
  withStore(store => assert.equal(store.get("SELECT selected_source FROM project_appearance WHERE workspace_id=?", repo.id)?.selected_source, candidate.path), db);
  withStore(store => store.run("UPDATE project_appearance SET candidates=NULL WHERE workspace_id=?", repo.id), db);
  assert.equal((await call(POST, tokens.alice, appearance)).status, 200);
  assert.equal((await getIcon(tokens.mallory)).status, 404);
  const authorizedImage = await getIcon(tokens.alice);
  assert.equal(authorizedImage.status, 200);
  assert.equal(authorizedImage.headers.get("content-type"), "image/png");
  withStore(store => {
    assert.equal(store.workspace(repo.id).name, repo.name);
    assert.equal(store.workspace(repo.id).displayName, "Draft notes");
  }, db);
  assert.equal((await call(POST, tokens.alice, { ...appearance, iconMode: "automatic", image: undefined })).status, 200);
  assert.equal((await getIcon(tokens.alice)).status, 404);
  const changeImpact = { action: "change-impact", workspace: repo.id, type: "entity", value: entity.id };
  assert.equal((await call(POST, tokens.mallory, changeImpact)).status, 404);
  const graphVersion = withStore(store => store.graphData(repo.id).graphOverview!.version, db);
  const graphRead = { action: "graph-read", workspace: repo.id, version: graphVersion,
    query: { kind: "concept", id: entity.id, filters: { kind: "all", label: null, origin: "all" } } };
  assert.equal((await call(POST, tokens.mallory, graphRead)).status, 404);
  const graphOverview = { action: "graph-read", workspace: repo.id, query: { kind: "overview" } };
  assert.equal((await call(POST, tokens.mallory, graphOverview)).status, 404);
  assert.equal((await call(POST, tokens.alice, graphOverview)).status, 200);
  assert.equal((await call(POST, tokens.alice, graphRead)).status, 200);
  const filters = { kind: "all", label: null, origin: "all" };
  for (const query of [{ kind: "scope", id: "", page: 0, filters }, { kind: "scope", id: "", page: 0, filters, reveal: entity.id },
    { kind: "between", from: "", to: entity.id, filters, offset: 0 }, { kind: "dependencies", id: entity.id, hops: 2, direction: "both", filters },
    { kind: "path", from: entity.id, to: entity.id, filters }]) {
    const scoped = { action: "graph-read", workspace: repo.id, version: graphVersion, query };
    assert.equal((await call(POST, tokens.mallory, scoped)).status, 404, `outsiders cannot read ${query.kind}`);
    assert.equal((await call(POST, tokens.alice, scoped)).status, 200, `members read ${query.kind}`);
  }
  assert.equal((await call(POST, tokens.alice, { ...graphRead, query: { kind: "scope", id: "../etc", page: 0, filters } })).status, 400, "scope ids are validated");
  for (const view of ["coverage", "maintenance"]) {
    const details = { action: "view-details", workspace: repo.id, view };
    assert.equal((await call(POST, tokens.mallory, details)).status, 404);
    assert.equal((await call(POST, tokens.alice, details)).status, 200);
  }
  assert.equal((await call(POST, tokens.mallory, { action: "demo", team: acme.id })).status, 404);
  assert.equal((await call(POST, tokens.alice, { action: "import", team: acme.id, path: process.cwd() })).status, 403, "hosted cannot read server paths");
  assert.equal((await call(POST, tokens.mallory, { action: "enable-live", workspace: repo.id })).status, 404);
  assert.equal((await call(POST, tokens.mallory, { action: "local-status", workspace: repo.id })).status, 404);
  assert.equal((await call(POST, tokens.mallory, { action: "pause-local", workspace: repo.id, paused: true })).status, 404);
  assert.equal((await call(POST, tokens.alice, { action: "pick-local", team: acme.id, kind: "folder" })).status, 403);
  assert.equal((await call(POST, tokens.alice, { action: "queue-index", team: acme.id, paths: [process.cwd()] })).status, 403);
  assert.equal((await call(POST, tokens.mallory, { action: "index-preferences", workspace: repo.id,
    settings: { files: 5000, mib: 64, workers: 1, include: [], exclude: [] } })).status, 404);
  assert.equal((await call(POST, tokens.alice, { action: "preview-selection", team: acme.id, paths: [process.cwd()], source: "live" })).status, 403);
  assert.equal((await call(POST, tokens.mallory, { action: "agent-preview", workspace: repo.id, client: "codex", operation: "connect", readOnly: true })).status, 404);
  const permissions = { workspace: repo.id, client: "opencode", operation: "permissions", readOnly: false };
  assert.equal((await call(POST, tokens.mallory, { action: "agent-preview", ...permissions })).status, 404);
  assert.equal((await call(POST, tokens.mallory, { action: "agent-apply", ...permissions, fingerprint: "a".repeat(64) })).status, 404);
  const reviewDraft = { action: "curate-proposal", workspace: repo.id,
    fields: { kind: "capture", id: "agent-proposal", version: 0, operation: "save", values: { name: "Human title" } } };
  assert.equal((await call(POST, tokens.mallory, reviewDraft)).status, 404);
  assert.equal((await call(POST, tokens.mallory, { action: "delegated-history", workspace: repo.id })).status, 404);
  assert.equal((await call(POST, tokens.mallory, { action: "agent-preview", ...permissions, fullAccess: { durationMinutes: 60 } })).status, 404);
  const contributor = withStore(store => issueCredential(store, repo.id, "Review authorization test", 1, "propose", setup.alice.id), db);
  assert.equal((await call(POST, null, reviewDraft, { authorization: `Bearer ${contributor.token}` })).status, 401);
  assert.equal((await call(POST, null, { ...reviewDraft, fields: { ...reviewDraft.fields, operation: "accept" } },
    { authorization: `Bearer ${contributor.token}` })).status, 401);
  assert.equal((await call(POST, tokens.mallory, { action: "reveal-project", workspace: repo.id })).status, 404);
  assert.equal((await call(POST, tokens.mallory, { action: "intelligence-status", workspace: repo.id })).status, 404, "semantic progress follows repository roles");
  assert.equal((await call(POST, tokens.mallory, { action: "intelligence-retry", workspace: repo.id })).status, 404);
  assert.notEqual((await call(POST, tokens.mallory, { action: "intelligence-download", model: "bge-small-en-v1.5", consent: true })).status, 200,
    "only a local operator can download models");
  assert.equal((await call(POST, tokens.mallory, { action: "local-source", workspace: repo.id, id: entity.id, index: 0, operation: "compare" })).status, 404);

  const invitation = withStore(store => invite(store, setup.alice, acme.id, "viewer"), db);
  assert.throws(() => withStore(store => invite(store, setup.bob, acme.id, "member"), db), /not found/);
  withStore(store => acceptInvitation(store, setup.bob, invitation.token), db);
  assert.equal((await call(POST, tokens.bob, reviewDraft)).status, 403);
  assert.equal((await call(POST, tokens.bob, { action: "protect-concept", workspace: repo.id, id: entity.id, enabled: true })).status, 403);
  assert.throws(() => withStore(store => acceptInvitation(store, setup.mallory, invitation.token), db), /expired, been used/);

  const task = await call(POST, tokens.bob, { action: "task", workspace: repo.id, task: "notes drafts" });
  assert.equal(task.status, 200);
  assert.ok(task.body.result.requirements.length > 0);
  assert.equal((await call(POST, tokens.bob, changeImpact)).body.result.mapped[0].id, entity.id);
  assert.equal((await call(POST, tokens.bob, graphRead)).body.result.data.entity.id, entity.id);
  const edit = { action: "edit", workspace: repo.id, id: entity.id, fields: { name: entity.name, description: "Viewer edit", expected: "", parentId: null, version: entity.version } };
  assert.equal((await call(POST, tokens.bob, edit)).status, 403, "viewers cannot edit");
  assert.equal((await call(POST, tokens.bob, { action: "record-verification", workspace: repo.id,
    fields: { requirement: entity.id, outcome: "passed", note: "Checked the sample by hand." } })).status, 403);
  assert.equal((await call(POST, tokens.bob, { action: "linear-projects", team: acme.id })).status, 403);
  assert.equal((await call(GITHUB, tokens.bob, { action: "manage", workspace: repo.id, operation: "disconnect" })).status, 403);
  assert.equal((await call(POST, tokens.bob, { action: "task", workspace: repo.id, task: "notes", sibling: setup.personal.id })).status, 404);
  assert.equal((await call(POST, tokens.bob, { action: "issue-mcp-credential", workspace: repo.id, name: "bob agent", days: 7, scope: "propose" })).status, 403);
  assert.equal((await call(POST, tokens.bob, { action: "delete-repository", workspace: repo.id, confirmation: repo.name })).status, 403);
  const credential = await call(POST, tokens.bob, { action: "issue-mcp-credential", workspace: repo.id, name: "bob agent", days: 7, scope: "read" });
  assert.equal(credential.status, 200);
  assert.deepEqual(withStore(store => authenticateMcp(store, `Bearer ${credential.body.result.token}`), db)?.scope, "read");

  withStore(store => setRole(store, setup.alice, acme.id, setup.bob.id, "member"), db);
  assert.equal((await call(POST, tokens.bob, edit)).status, 200, "members can edit");
  assert.deepEqual((await call(POST, tokens.bob, graphRead)).body.result, { stale: true }, "slices never cross graph versions");
  const currentGraph = withStore(store => store.graphData(repo.id).graphOverview!, db);
  assert.notEqual(currentGraph.version, graphVersion);
  assert.equal((await call(POST, tokens.bob, { ...graphRead, version: currentGraph.version })).body.result.data.entity.observed, "Viewer edit");
  assert.throws(() => withStore(store => setRole(store, setup.bob, acme.id, setup.alice.id, "viewer"), db), /admin role/);
  assert.throws(() => withStore(store => removeMember(store, setup.alice, acme.id, setup.alice.id), db), /last owner/);

  withStore(store => setRole(store, setup.alice, acme.id, setup.bob.id, "admin"), db);
  const stale = withStore(store => invite(store, setup.bob, acme.id, "viewer"), db);
  withStore(store => setRole(store, setup.alice, acme.id, setup.bob.id, "member"), db);
  assert.throws(() => withStore(store => acceptInvitation(store, setup.mallory, stale.token), db), /revoked|no longer/,
    "invitations die when their creator loses admin rights");
  assert.throws(() => withStore(store => authorizeRepository(store, setup.mallory, repo.id, "viewer"), db), /not found/i);

  withStore(store => removeMember(store, setup.alice, acme.id, setup.bob.id), db);
  assert.equal(withStore(store => authenticateMcp(store, `Bearer ${credential.body.result.token}`), db), null, "credentials die with membership");
  assert.equal((await call(POST, tokens.bob, { action: "task", workspace: repo.id, task: "notes" })).status, 404);

  const bundle = withStore(store => exportTeam(store, acme.id), db);
  assert.equal(JSON.stringify(bundle).includes("digest"), false, "exports never include credential digests");
  assert.throws(() => withStore(store => deleteAccount(store, setup.alice, "wrong", purgeWorkspace), db), /confirm/);
  withStore(store => deleteAccount(store, setup.alice, "alice", purgeWorkspace), db);
  withStore(store => {
    assert.equal(store.get("SELECT 1 FROM workspaces WHERE id=?", repo.id), undefined, "sole-owner workspaces are deleted");
    assert.equal(store.get("SELECT 1 FROM workspaces WHERE id=?", setup.personal.id), undefined);
    assert.equal(store.get("SELECT 1 FROM sessions WHERE user_id=?", setup.alice.id), undefined);
    const bobsTeam = teamsFor(store, setup.bob.id).find(team => team.personal)!.id;
    const result = importBundle(store, bobsTeam, bundle);
    assert.deepEqual(result.imported, [repo.id]);
    assert.equal(store.entity(repo.id, entity.id).description, "Viewer edit", "import preserves IDs and revisions");
    assert.equal(store.data(repo.id, entity.id).revisions.length, 2);
    assert.throws(() => importBundle(store, bobsTeam, bundle), /already exists/);
    assert.ok(authorizeRepository(store, setup.bob, repo.id, "owner"));
  }, db);
  assert.equal((await call(POST, tokens.alice, { action: "task", workspace: repo.id, task: "notes" })).status, 401, "deleted accounts lose sessions");
});

test("quotas, coverage signals, captured knowledge and GitHub repository lifecycle events", t => {
  const db = hosted(t);
  process.env.SEMA_LIMIT_REPOSITORIES = "1";
  withStore(store => {
    const owner = signInWithGitHub(store, { id: 201, login: "owner" });
    const team = teamsFor(store, owner.id)[0].id;
    const repository = { id: 9001, full_name: "acme/app", default_branch: "main", private: true };
    const connected = connectRepository(store, repository, 77, "main", "owner", team);
    assert.throws(() => connectRepository(store, { ...repository, id: 9002, full_name: "acme/other" }, 77, "main", "owner", team), /Repositories limit/);
    record(store, team, "agent.requests", 5_000);
    assert.throws(() => ensureQuota(store, team, "agent.requests"), /Agent requests limit/);

    const delivery = (event: string, payload: object) => handleDelivery(store, randomUUID(), event, Buffer.from(JSON.stringify(payload)));
    delivery("repository", { action: "renamed", installation: { id: 77 }, repository: { id: 9001, full_name: "acme/renamed" } });
    assert.equal(connection(store, connected.id)?.fullName, "acme/renamed");
    delivery("installation", { action: "suspend", installation: { id: 77 } });
    assert.equal(connection(store, connected.id)?.state, "revoked");
    delivery("installation", { action: "unsuspend", installation: { id: 77 } });
    assert.equal(connection(store, connected.id)?.state, "paused", "restored installations wait for an explicit resume");
    delivery("repository", { action: "deleted", installation: { id: 77 }, repository: { id: 9001, full_name: "acme/renamed" } });
    assert.match(connection(store, connected.id)?.reason ?? "", /deleted on GitHub/);

    const sample = seedDemo(store, team);
    const requirement = store.entities(sample.id).find(item => item.kind === "requirement")!;
    assert.equal(requirementCoverage(store, sample.id).requirements[0].status, "evidence");
    reportDiscrepancy(store, sample.id, "Agent via test", { entity: requirement.id, observation: "The handler publishes new notes immediately.", path: "lib/notes.ts" });
    const coverage = requirementCoverage(store, sample.id);
    assert.equal(coverage.requirements[0].status, "discrepancy");
    assert.equal(coverage.summary.discrepancies, 1);
    const proposal = proposeEntity(store, sample.id, "Agent via test", { kind: "decision", name: "Use Prisma", expected: "Persist notes with Prisma.",
      rationale: "The schema and client are Prisma-based." });
    assert.equal(store.entities(sample.id).some(item => item.name === "Use Prisma"), false);
    const accepted = reviewCapture(store, sample.id, "owner", proposal.id, true);
    const created = store.entity(sample.id, accepted.resultId!);
    assert.equal(created.verification, "unverified", "accepted agent knowledge still needs verification");
    assert.match(store.data(sample.id, created.id).revisions[0].reason, /Agent via test/);
    assert.throws(() => reviewCapture(store, sample.id, "owner", proposal.id, false), /no longer pending/);
    const token = issueCredential(store, sample.id, "service", 1, "propose", null);
    assert.equal(authenticateMcp(store, `Bearer ${token.token}`)?.scope, "propose");
  }, db);
});

test("staged repositories stay private through team exports, account exports and MCP", async t => {
  const db = hosted(t);
  const { POST } = await import("../app/api/workspace/route.ts");
  const { createMcp } = await import("../core/mcp.ts");
  const { Client } = await import("@modelcontextprotocol/sdk/client/index.js");
  const { InMemoryTransport } = await import("@modelcontextprotocol/sdk/inMemory.js");
  const setup = withStore(store => {
    const owner = signInWithGitHub(store, { id: 701, login: "publication-owner" });
    const outsider = signInWithGitHub(store, { id: 702, login: "publication-outsider" });
    const team = teamsFor(store, owner.id)[0].id;
    const otherTeam = teamsFor(store, outsider.id)[0].id;
    const published = seedDemo(store, team);
    const staged = createWorkspace(store, "Unpublished repository", null, false, team);
    const foreign = createWorkspace(store, "Other tenant repository", null, false, otherTeam);
    const credential = issueCredential(store, staged.id, "publication-test", 1, "read", owner.id);
    store.run("INSERT INTO file_index VALUES (?,?,?,?)", staged.id, "private.ts", "private-blob", "{}");
    return { owner, team, published, staged, foreign, credential, session: createSession(store, owner.id),
      outsiderSession: createSession(store, outsider.id) };
  }, db);
  const server = createMcp(setup.staged.id, db, { scope: "read", actor: "publication-test", transport: "stdio" });
  const client = new Client({ name: "publication-test", version: "1" });
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  try {
    await Promise.all([server.connect(serverSide), client.connect(clientSide)]);
    withStore(store => {
      store.run("UPDATE workspaces SET staging=1 WHERE id=?", setup.staged.id);
      assert.deepEqual(exportTeam(store, setup.team).repositories.map(repo => repo.workspace.id), [setup.published.id]);
      assert.ok(!JSON.stringify(exportAccount(store, setup.owner)).includes("private-blob"));
      assert.throws(() => exportTeam(store, setup.team, setup.staged.id), /not found/);
      assert.throws(() => exportTeam(store, setup.team, setup.foreign.id), /not found/,
        "an explicit repository selector must still belong to the exported tenant");
      assert.equal(authenticateMcp(store, `Bearer ${setup.credential.token}`), null);
      assert.throws(() => issueCredential(store, setup.staged.id, "late", 1, "read", setup.owner.id), /not found/);
    }, db);
    assert.throws(() => createMcp(setup.staged.id, db), /not found/);
    for (const args of [["status"], ["search", "private"], ["intelligence", "overview"]]) {
      const cli = spawnSync(process.execPath, [resolve("bin/sembrel.js"), ...args, "--workspace", setup.staged.id, "--db", db, "--json"],
        { encoding: "utf8", windowsHide: true });
      assert.notEqual(cli.status, 0, "an explicit CLI selector cannot reveal unpublished knowledge");
      assert.match(cli.stderr, /Repository not found/);
      assert.ok(!cli.stdout.includes("private-blob"));
    }
    const response = await client.callTool({ name: "get_product_overview", arguments: {} });
    assert.equal(response.isError, true, "an existing MCP session must recheck publication before reading");
    assert.ok(!JSON.stringify(response).includes("private-blob"));
    for (const token of [setup.session, setup.outsiderSession]) {
      assert.equal((await call(POST, token, { action: "code-intelligence", workspace: setup.staged.id,
        query: { operation: "status" } })).status, 404);
    }
    withStore(store => {
      store.run("UPDATE workspaces SET staging=0 WHERE id=?", setup.staged.id);
      assert.ok(exportTeam(store, setup.team).repositories.some(repo => repo.workspace.id === setup.staged.id));
      assert.equal(authenticateMcp(store, `Bearer ${setup.credential.token}`)?.workspace, setup.staged.id);
    }, db);
    assert.equal((await client.callTool({ name: "get_product_overview", arguments: {} })).isError, undefined);
  } finally { await client.close(); await server.close(); }
});

test("the account migration rebuilds GitHub connections without losing jobs or knowledge", t => {
  const folder = mkdtempSync(join(tmpdir(), "sema-migrate-"));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  const file = join(folder, "phase-two.sqlite");
  const legacy = new DatabaseSync(file);
  for (const migration of migrations.slice(0, 5)) legacy.exec(migration);
  legacy.exec(`PRAGMA user_version=5;
    INSERT INTO workspaces (id,name,demo) VALUES ('w1','acme/app',0);
    INSERT INTO entities VALUES ('w1','e1',NULL,'feature','Login','','Users sign in.','','[]','verified',NULL,2,'2026-01-01T00:00:00Z');
    INSERT INTO github_repositories VALUES ('w1',7,9,'acme/app','main',1,'active','someone');
    INSERT INTO github_jobs (workspace_id,trigger,status,available_at,created_at) VALUES ('w1','push','succeeded',1,1);`);
  legacy.close();
  const store = new Store(file);
  try {
    assert.equal(Number(store.get("PRAGMA user_version")?.user_version), migrations.length);
    assert.equal(store.workspace("w1").team, "local");
    assert.equal(connection(store, "w1")?.fullName, "acme/app");
    assert.equal(store.all("SELECT * FROM github_jobs WHERE workspace_id='w1'").length, 1);
    assert.equal(store.entity("w1", "e1").verification, "verified");
    assert.equal(store.all("PRAGMA foreign_key_check").length, 0);
    assert.equal(teamsFor(store, "local-operator")[0].role, "owner");
  } finally { store.close(); }
});
