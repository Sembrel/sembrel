import assert from "node:assert/strict";
import { createHash, createHmac, generateKeyPairSync, randomUUID, verify } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import test from "node:test";
import { GitHub } from "../core/github/client.ts";
import { beginOAuth, completeOAuth, githubIdentity, sealIdentity } from "../core/github/oauth.ts";
import { runNextJob } from "../core/github/jobs.ts";
import { configureGitHubIndex, connectRepository, connection, githubEvidence, jobHistory, manageConnection } from "../core/github/repositories.ts";
import { handleDelivery, verifyDelivery } from "../core/github/webhook.ts";
import { Store, withStore } from "../core/store.ts";
import { defaultIndexSettings, indexJob } from "../core/index-jobs.ts";
import { analyzePublicObservation, proposeInterpretation, reviewInterpretation, semanticStatus } from "../core/semantic.ts";

process.env.SEMA_LOG_LEVEL ??= "error";

const fixtures = {
  installation: 3112,
  repository: { id: 8123, full_name: "ops/fieldnotes", default_branch: "main", private: true },
  featurePath: "app/api/notes/route.ts", systemPath: "lib/notes.ts",
  commit: ["a".repeat(40), "b".repeat(40), "c".repeat(40)],
  tree: "d".repeat(40),
};
const signing = generateKeyPairSync("rsa", { modulusLength: 2048 });

function githubFixture(repository = fixtures.repository) {
  const events: string[] = [];
  const contents = new Map<string, string>();
  let revision = 0;
  let failure = false;
  let extra = 0, truncated = false, remainingReads = Infinity;
  function entry(path: string, text: string) {
    const size = Buffer.byteLength(text);
    const sha = createHash("sha1").update(`blob ${size}\0`).update(text).digest("hex");
    contents.set(sha, text);
    return { path, size, sha, type: "blob", mode: "100644" };
  }
  const client = new GitHub({
    slug: "sema-fixture", clientId: "Iv-example", clientSecret: "oauth-fixture-secret",
    privateKey: signing.privateKey.export({ type: "pkcs8", format: "pem" }).toString(),
    callback: "http://127.0.0.1:3000/api/github/callback",
  }, async (request, init) => {
    const url = new URL(String(request));
    const path = url.pathname;
    const auth = new Headers(init?.headers).get("Authorization");
    events.push(path);
    assert.equal(init?.redirect, "error");
    if (url.host === "github.com" && path === "/login/oauth/access_token") {
      assert.equal(JSON.parse(String(init?.body)).code_verifier, "proof");
      return Response.json({ access_token: "user-fixture", expires_in: 8 * 3600 });
    }
    assert.equal(url.host, "api.github.com");
    if (path === "/user") return Response.json({ id: 86, login: "sam-dev" });
    if (path === "/user/installations") return Response.json({ total_count: 1,
      installations: [{ id: fixtures.installation, account: { login: "ops", type: "Organization" }, suspended_at: null }] });
    if (path === `/user/installations/${fixtures.installation}/repositories`) {
      assert.equal(auth, "Bearer user-fixture");
      return Response.json({ total_count: 1, repositories: [repository] });
    }
    if (path === `/app/installations/${fixtures.installation}/access_tokens`) {
      assert.deepEqual(JSON.parse(String(init?.body)), { repository_ids: [fixtures.repository.id], permissions: { contents: "read" } });
      const [header, payload, signature] = auth!.slice(7).split(".");
      assert.equal(JSON.parse(Buffer.from(payload, "base64url").toString()).iss, "Iv-example");
      assert.ok(verify("RSA-SHA256", Buffer.from(`${header}.${payload}`), signing.publicKey, Buffer.from(signature, "base64url")));
      return Response.json({ token: "installation-fixture" });
    }
    assert.equal(auth, "Bearer installation-fixture");
    if (path === "/installation/repositories") return Response.json({ repositories: [repository] });
    if (path.endsWith("/branches/main")) {
      return failure ? new Response(null, { status: 503 }) : Response.json({ commit: { sha: fixtures.commit[revision] } });
    }
    if (path.includes("/git/commits/")) return Response.json({ tree: { sha: fixtures.tree } });
    if (path.includes("/git/trees/")) {
      const tree = [entry(fixtures.featurePath, `import { createNote } from "../../../lib/notes";
export const POST = () => Response.json(createNote(), { status: ${201 + revision} });`),
        entry(fixtures.systemPath, "export const createNote = () => ({visible: false});"),
        entry("lib/credentials.ts", "export const token = 'not real';"),
        { ...entry("symlink.ts", "lib/notes.ts"), mode: "120000" },
        ...Array.from({ length: extra }, (_, i) => entry(`lib/worker-${i}.ts`, `export const work = ${i};`))];
      if (!truncated) return Response.json({ truncated: false, tree });
      if (url.searchParams.has("recursive")) return Response.json({ truncated: true, tree: tree.slice(0, 1) });
      const directories = new Map<string, string>([[fixtures.tree, ""]]);
      for (const file of tree) for (let slash = file.path.indexOf("/"); slash >= 0; slash = file.path.indexOf("/", slash + 1)) {
        const directory = file.path.slice(0, slash + 1);
        directories.set(createHash("sha1").update(directory).digest("hex"), directory);
      }
      const prefix = directories.get(path.split("/").at(-1)!)!;
      const children = [...directories].flatMap(([sha, directory]) => {
        const child = directory.slice(prefix.length, -1);
        return directory.startsWith(prefix) && child && !child.includes("/") ? [{ path: child, type: "tree", mode: "040000", sha }] : [];
      });
      return Response.json({ truncated: false, tree: [...children, ...tree.filter(file =>
        file.path.startsWith(prefix) && !file.path.slice(prefix.length).includes("/")).map(file => ({ ...file, path: file.path.slice(prefix.length) }))] });
    }
    if (path.includes("/git/blobs/")) {
      if (remainingReads-- <= 0) return new Response(null, { status: 429, headers: { "retry-after": "90" } });
      const sha = path.split("/").at(-1)!;
      const text = contents.get(sha)!;
      return Response.json({ sha, size: Buffer.byteLength(text), encoding: "base64", content: Buffer.from(text).toString("base64") });
    }
    throw new Error(`Unexpected fixture path: ${path}`);
  });
  return { client, events, setRevision(value: number) { revision = value; }, setFailure(value: boolean) { failure = value; },
    setLargeTree() { truncated = true; extra = 36; }, limitReads(value: number) { remainingReads = value; } };
}

test("OAuth uses PKCE, encrypted cookies bound to the browser session and single-use state", async t => {
  const fixture = githubFixture();
  const path = mkdtempSync(join(tmpdir(), "sema-oauth-"));
  t.after(() => rmSync(path, { recursive: true, force: true }));
  const oldKey = process.env.SEMA_LOCAL_KEY;
  t.after(() => { if (oldKey === undefined) delete process.env.SEMA_LOCAL_KEY; else process.env.SEMA_LOCAL_KEY = oldKey; });
  process.env.SEMA_LOCAL_KEY = "not-a-real-key-oauth-fixture-2026";
  const store = new Store(":memory:");
  t.after(() => store.close());
  const flow = beginOAuth(store, "browser-a");
  const url = fixture.client.authorizationUrl(flow.state, flow.verifier);
  assert.equal(url.origin, "https://github.com");
  assert.equal(url.searchParams.get("code_challenge"), createHash("sha256").update(flow.verifier).digest("base64url"));
  assert.equal(completeOAuth(store, flow.cookie, flow.state, "browser-b"), null);
  assert.equal(completeOAuth(store, `${flow.cookie}x`, flow.state, "browser-a"), null);
  const verified = completeOAuth(store, flow.cookie, flow.state, "browser-a")!;
  assert.equal(verified.verifier, flow.verifier);
  assert.equal(completeOAuth(store, flow.cookie, flow.state, "browser-a"), null);
  const { access_token, expires_in } = await fixture.client.authorize("test-code", "proof");
  const user = await fixture.client.user(access_token);
  const identity = sealIdentity(access_token, user.login, verified.session, expires_in);
  assert.equal(identity.lifetime, 3600);
  assert.ok(!identity.cookie.includes(access_token));
  assert.equal(githubIdentity(identity.cookie, "browser-a")?.login, "sam-dev");
  assert.equal(githubIdentity(identity.cookie, "browser-b"), null);
});

test("organization repo selection, initial analysis, durable webhook sync, evidence and deletion", async t => {
  const fixture = githubFixture();
  const directory = mkdtempSync(join(tmpdir(), "sema-github-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const db = join(directory, "sema.sqlite");
  const use = <T>(fn: (store: Store) => T) => withStore(fn, db);
  const listing = await fixture.client.installations("user-fixture", 1);
  assert.equal(listing.installations[0].account?.type, "Organization");
  await assert.rejects(fixture.client.select("user-fixture", fixtures.installation, 300), /not found/);
  const repo = await fixture.client.select("user-fixture", fixtures.installation, fixtures.repository.id);
  const workspace = use(store => connectRepository(store, repo, fixtures.installation, repo.default_branch, "sam-dev"));
  assert.equal(use(store => jobHistory(store, workspace.id))[0].status, "queued");
  assert.equal(await runNextJob(fixture.client, db), true);
  assert.equal(await runNextJob(fixture.client, db), false);
  const initial = use(store => store.data(workspace.id));
  assert.equal(initial.workspace.commit, fixtures.commit[0]);
  assert.equal(initial.entities.length, 2);
  assert.equal(initial.syncs[0].indexed, 2);
  const route = initial.entities.find(item => item.kind === "feature")!;
  fixture.setRevision(1);
  function send(event: string, payload: object, delivery = randomUUID()) {
    const body = Buffer.from(JSON.stringify(payload));
    const secret = "fixture-webhook-secret-only";
    const signature = `sha256=${createHmac("sha256", secret).update(body).digest("hex")}`;
    assert.ok(verifyDelivery(body, signature, secret));
    assert.ok(!verifyDelivery(Buffer.concat([body, Buffer.from(" ")]), signature, secret));
    return withStore(store => handleDelivery(store, delivery, event, body), db);
  }
  const install = { id: fixtures.installation };
  assert.equal(send("push", { installation: install, repository: repo, ref: "refs/heads/other" }).queued, 0);
  const push = { installation: install, repository: repo, ref: "refs/heads/main", after: fixtures.commit[1] };
  assert.equal(send("ping", push).queued, 0);
  assert.equal(send("push", push).queued, 1);
  assert.equal(send("push", push).duplicate, true, "replay under a different delivery ID");
  assert.equal(send("pull_request", { action: "closed", installation: install, repository: repo, number: 12,
    pull_request: { merged: true, base: { ref: "main" } } }).queued, 1);
  const requests = fixture.events.length;
  await runNextJob(fixture.client, db);
  assert.equal(fixture.events.slice(requests).filter(path => path.includes("/git/blobs/")).length, 1);
  const indexed = use(store => store.data(workspace.id));
  assert.equal(indexed.syncs[0].changed, 1);
  assert.equal(use(store => jobHistory(store, workspace.id))[0].pull, 12);
  assert.match(indexed.entities.find(item => item.id === route.id)!.observed, /201/);
  const proposal = indexed.proposals.find(item => item.entityId === route.id)!;
  assert.match(proposal.patch.observed!, /202/);
  const read = new Store(db);
  try {
    assert.match((await githubEvidence(fixture.client, read, workspace.id, route.id, 0, proposal.id)).lines.join("\n"), /202/);
  } finally { read.close(); }
  use(store => manageConnection(store, workspace.id, "sync"));
  fixture.setFailure(true);
  const attempt = Date.now() + 100;
  await runNextJob(fixture.client, db, () => attempt);
  assert.equal(use(store => jobHistory(store, workspace.id))[0].stage, "Waiting to retry");
  fixture.setFailure(false);
  await runNextJob(fixture.client, db, () => attempt + 60_000);
  assert.equal(use(store => jobHistory(store, workspace.id))[0].status, "succeeded");
  use(store => {
    manageConnection(store, workspace.id, "sync");
    store.run(`UPDATE github_jobs SET status='running', lease='interrupted-worker', expires_at=?, attempts=1
      WHERE workspace_id=? AND status='queued'`, attempt - 1, workspace.id);
  });
  assert.equal(await runNextJob(fixture.client, db, () => attempt + 120_000), true);
  assert.equal(use(store => jobHistory(store, workspace.id))[0].status, "succeeded", "a replacement worker reclaims an interrupted job");
  assert.equal(use(store => jobHistory(store, workspace.id))[0].attempts, 2);
  use(store => manageConnection(store, workspace.id, "disconnect"));
  assert.equal(use(store => connection(store, workspace.id))?.state, "revoked");
  assert.equal(use(store => store.workspace(workspace.id)).commit, fixtures.commit[1], "disconnect preserves indexed knowledge");
  use(store => connectRepository(store, repo, fixtures.installation, "main", "sam-dev"));
  assert.equal(use(store => connection(store, workspace.id))?.state, "active", "an authorized reconnect restores the same model");
  send("installation", { action: "suspend", installation: install });
  assert.equal(use(store => connection(store, workspace.id))?.state, "revoked");
  assert.throws(() => use(store => manageConnection(store, workspace.id, "sync")), /removed/);
  assert.throws(() => use(store => manageConnection(store, workspace.id, "delete", "incorrect")), /confirm/);
  use(store => manageConnection(store, workspace.id, "delete", repo.full_name));
  assert.equal(use(store => connection(store, workspace.id)), undefined);
  assert.equal(use(store => jobHistory(store, workspace.id)).length, 0);
  assert.throws(() => use(store => store.workspace(workspace.id)), /not found/);
});

test("a truncated GitHub tree is walked and a rate-limited sync resumes private checkpoints", async t => {
  const fixture = githubFixture();
  fixture.setLargeTree();
  fixture.limitReads(32);
  const directory = mkdtempSync(join(tmpdir(), "sema-github-checkpoint-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const db = join(directory, "sema.sqlite");
  const use = <T>(fn: (store: Store) => T) => withStore(fn, db);
  const workspace = use(store => connectRepository(store, fixtures.repository, fixtures.installation, "main", "sam-dev"));
  const now = Date.now() + 100;
  await runNextJob(fixture.client, db, () => now);
  use(store => {
    const [sync] = jobHistory(store, workspace.id);
    assert.equal(sync.stage, "Waiting to retry");
    assert.equal(sync.availableAt, now + 90_000);
    const staged = store.get("SELECT id,processed FROM index_jobs WHERE github_job_id=?", sync.id)!;
    assert.equal(staged.processed, 32);
    assert.throws(() => indexJob(store, String(staged.id)), /not found/);
    assert.equal(store.workspace(workspace.id).commit, null);
    assert.equal(store.graphData(workspace.id).graphOverview?.concepts, 0);
  });
  fixture.limitReads(Infinity);
  const before = fixture.events.length;
  await runNextJob(fixture.client, db, () => now + 90_000);
  assert.equal(fixture.events.slice(before).filter(path => path.includes("/git/blobs/")).length, 6);
  use(store => {
    assert.equal(store.workspace(workspace.id).commit, fixtures.commit[0]);
    assert.equal(store.data(workspace.id).syncs[0].indexed, 38);
    assert.equal(store.get("SELECT count(*) AS count FROM index_jobs")?.count, 0);
    configureGitHubIndex(store, workspace.id, { ...defaultIndexSettings(), include: ["lib"] });
  });
  await runNextJob(fixture.client, db, () => now + 180_000);
  use(store => {
    assert.equal(jobHistory(store, workspace.id)[0].status, "succeeded");
    assert.equal(store.data(workspace.id).syncs[0].indexed, 37);
    assert.equal(store.workspace(workspace.id).commit, fixtures.commit[0]);
  });
});

test("provider enrichment checks evidence, charges once per revision, blocks private repositories and preserves intent", async t => {
  const repo = { ...fixtures.repository, private: false };
  const fixture = githubFixture(repo);
  const directory = mkdtempSync(join(tmpdir(), "sema-semantic-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const db = join(directory, "sema.sqlite");
  const workspace = withStore(store => connectRepository(store, repo, fixtures.installation, "main", "sam-dev"), db);
  await runNextJob(fixture.client, db);
  const store = new Store(db);
  try {
    const route = store.entities(workspace.id).find(item => item.kind === "feature")!;
    let sent = 0;
    const model = { provider: "openai" as const, model: "fixture-model", key: "not-a-real-provider-key",
      daily: 100_000, inputRate: 1, outputRate: 3 };
    const transport: typeof fetch = async (url, args) => {
      sent++;
      assert.equal(String(url), "https://api.openai.com/v1/responses");
      const body = JSON.parse(String(args?.body));
      assert.equal(body.store, false);
      assert.equal(body.input, route.observed);
      assert.ok(!String(args?.body).includes(route.sources[0].path));
      return Response.json({ usage: { input_tokens: 100, output_tokens: 50 }, output: [
        { content: [{ type: "output_text", text: JSON.stringify({ claims: [
          { category: "API contract", claim: "This operation explicitly returns a creation status.", confidence: "high", evidence: "201" },
        ] }) }] },
      ] });
    };
    await assert.rejects(analyzePublicObservation(store, workspace.id, route.id, transport, { ...model, daily: 1 }, fixture.client), /budget/);
    assert.equal(sent, 0);
    const result = await analyzePublicObservation(store, workspace.id, route.id, transport, model, fixture.client);
    assert.equal(result.cached, false);
    assert.equal(result.claims[0].state, "pending");
    assert.equal(result.claims[0].source.blob, route.sources[0].blob);
    assert.equal(result.claims[0].evidence, "201");
    assert.equal((await analyzePublicObservation(store, workspace.id, route.id, transport, model, fixture.client)).cached, true);
    assert.equal(sent, 1);
    assert.equal(semanticStatus(store, workspace.id).spentMicros, 250);
    const inference = reviewInterpretation(store, workspace.id, route.id, result.claims[0].id, "accepted");
    assert.equal(inference.state, "accepted");
    assert.equal(store.entity(workspace.id, route.id).expected, route.expected);
    assert.throws(() => proposeInterpretation(store, workspace.id, route.id, {
      category: "invariant", confidence: "medium", claim: "Evidence must exist.", path: route.sources[0].path, blob: "0".repeat(40),
    }), /current index/);
    const invalid: typeof fetch = async () => Response.json({ usage: { input_tokens: 100, output_tokens: 50 },
      content: [{ type: "text", text: '{"claims":[{"category":"API contract","claim":"There is no support for this claim.","confidence":"low","evidence":"missing"}]}' }] });
    await assert.rejects(analyzePublicObservation(store, workspace.id, route.id, invalid,
      { ...model, provider: "anthropic" }, fixture.client), /not present/);
    const privateGit = githubFixture();
    await assert.rejects(analyzePublicObservation(store, workspace.id, route.id, transport, model, privateGit.client), /no longer public/);
    manageConnection(store, workspace.id, "delete", repo.full_name);
    assert.ok(semanticStatus(store, workspace.id).spentMicros >= 250, "purging a workspace cannot reset installation spend");
  } finally { store.close(); }
});
