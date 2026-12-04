import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import test from "node:test";
import { authorizeRepository, localOperatorId } from "../core/accounts.ts";
import { gitExecutable } from "../core/git.ts";
import { runNextIndex } from "../core/index-engine.ts";
import { claimIndex, controlIndex, defaultIndexSettings, enqueueIndex, enqueueRefresh, indexJob } from "../core/index-jobs.ts";
import { editEntity, readEvidence, verifyEntity } from "../core/service.ts";
import { withStore } from "../core/store.ts";

const operator = { id: localOperatorId, login: "local", name: null, githubId: null };
function setup(t: test.TestContext) {
  const root = mkdtempSync(join(tmpdir(), "sema indexing "));
  const database = join(root, "sema.sqlite");
  const project = join(root, "demo project");
  mkdirSync(project);
  t.after(() => rmSync(root, { recursive: true, force: true, maxRetries: 3 }));
  const inStore = <T>(callback: Parameters<typeof withStore<T>>[0]) => withStore(callback, database);
  return { database, project, inStore, job: (id: string) => inStore(store => indexJob(store, id)) };
}

test("staged initial index and scoped refresh publish complete evidence, links and review proposals", async t => {
  const { database, project, inStore, job } = setup(t);
  const a = join(project, "a.ts"), b = join(project, "b.ts");
  writeFileSync(a, "export const a = 1;");
  writeFileSync(b, "import { a } from './a'; export const b = a;");
  const id = inStore(store => enqueueIndex(store, operator, { paths: [project], team: "local" })).job!;
  assert.equal(inStore(store => store.workspaces().length), 0);
  await runNextIndex(database);
  const finished = job(id);
  assert.equal(finished.status, "complete", finished.error ?? undefined);
  assert.equal(finished.indexed, 2);
  assert.equal(finished.relationships, 1);
  const selected = inStore(store => store.entities(id).find(entity => entity.name === "a")!);
  inStore(store => {
    const updated = editEntity(store, id, selected.id, { ...selected, expected: "Keep this intent." });
    verifyEntity(store, id, selected.id, updated.version);
  });
  writeFileSync(a, "export const changed = 2;");
  const sync = inStore(store => enqueueRefresh(store, id, undefined, ["a.ts"]));
  await runNextIndex(database);
  assert.equal(job(sync.job).status, "complete", job(sync.job).error ?? undefined);
  inStore(store => {
    assert.equal(store.workspace(id).commit, null);
    const observation = store.entity(id, selected.id);
    assert.equal(observation.expected, "Keep this intent.");
    assert.equal(observation.verification, "verified");
    assert.equal(store.relationships(id).length, 1);
    assert.equal(store.data(id).syncs[0].changed, 1);
    const proposal = store.proposals(id)[0];
    assert.equal(proposal.entityId, selected.id);
    assert.equal(readEvidence(store, id, selected.id, 0).lines[0], "export const a = 1;");
    assert.equal(readEvidence(store, id, selected.id, 0, proposal.id).lines[0], "export const changed = 2;");
  });
  rmSync(b);
  const deletion = inStore(store => enqueueRefresh(store, id));
  await runNextIndex(database);
  assert.equal(job(deletion.job).status, "complete", job(deletion.job).error ?? undefined);
  assert.equal(inStore(store => store.relationships(id).length), 0);
});

test("budget failure, retry, lease recovery and cancellation never publish partial indexes", async t => {
  const { database, project, inStore, job } = setup(t);
  mkdirSync(join(project, "keep"));
  writeFileSync(join(project, "keep", "main.ts"), "export const main = 1;");
  writeFileSync(join(project, "b.ts"), "export const b = 2;");
  const settings = { ...defaultIndexSettings(), files: 1, workers: 1 };
  const input = { paths: [project], team: "local", settings };
  const id = inStore(store => enqueueIndex(store, operator, input)).job!;
  await runNextIndex(database);
  assert.equal(job(id).status, "failed");
  assert.match(job(id).error!, /Scope exceeds/);
  assert.equal(inStore(store => store.workspaces().length), 0);
  inStore(store => controlIndex(store, job(id), "resume", { ...settings, include: ["keep"] }));
  inStore(store => claimIndex(store, Date.now() - 120_000)); // A worker exited before its next checkpoint.
  await runNextIndex(database);
  assert.equal(job(id).status, "complete", job(id).error ?? undefined);
  assert.equal(job(id).indexed, 1);
  const refresh = inStore(store => enqueueRefresh(store, id));
  inStore(store => controlIndex(store, job(refresh.job), "pause"));
  assert.equal(await runNextIndex(database), false);
  inStore(store => controlIndex(store, job(refresh.job), "cancel"));
  assert.equal(job(refresh.job).status, "cancelled");
  assert.equal(inStore(store => store.data(id).syncs.length), 1);
});

test("a running pause keeps the job unpublished and can be resumed", async t => {
  const { database, project, inStore, job } = setup(t);
  for (let i = 0; i < 260; i++) writeFileSync(join(project, `module-${i}.ts`), `export const value = ${i};`);
  const id = inStore(store => enqueueIndex(store, operator, { paths: [project], team: "local" })).job!;
  const running = runNextIndex(database);
  assert.equal(job(id).status, "running");
  inStore(store => controlIndex(store, job(id), "pause"));
  await running;
  assert.equal(job(id).status, "paused");
  assert.equal(inStore(store => store.workspaces().length), 0);
  inStore(store => store.run("INSERT INTO index_job_imports VALUES (?,?,?)", id, "no-longer-indexed.ts", "module-0.ts"));
  inStore(store => controlIndex(store, job(id), "resume"));
  await wait(1);
  await runNextIndex(database);
  assert.equal(job(id).status, "complete", job(id).error ?? undefined);
  assert.equal(job(id).processed, 260);
  assert.equal(inStore(store => store.get("SELECT count(*) AS total FROM index_imports WHERE workspace_id=?", id)?.total), 0);
});

test("targeted refreshes update relationships exactly as a full rebuild would", async t => {
  const { database, project, inStore, job } = setup(t);
  const write = (name: string, text: string) => writeFileSync(join(project, name), text);
  write("tsconfig.json", '{ "compilerOptions": { "baseUrl": ".", "paths": { "@/*": ["*"] } } }');
  write("a.ts", "export const a = 1;");
  write("b.ts", "import { a } from './a'; export const b = a;");
  write("c.ts", "import { b } from '@/b'; export const c = b;");
  write("d.ts", "export const d = 4;");
  const id = inStore(store => enqueueIndex(store, operator, { paths: [project], team: "local" })).job!;
  await runNextIndex(database);
  assert.equal(job(id).status, "complete", job(id).error ?? undefined);
  const edges = () => inStore(store => store.relationships(id).filter(edge => edge.origin === "observed")
    .map(edge => `${edge.from}>${edge.to}:${edge.label}`).sort());
  const refresh = async (paths?: string[]) => {
    const queued = inStore(store => enqueueRefresh(store, id, undefined, paths));
    await runNextIndex(database);
    assert.equal(job(queued.job).status, "complete", job(queued.job).error ?? undefined);
  };
  // Change imports on one side, rename an export on the other (new finding keys), and add an unrelated import.
  write("b.ts", "import { d } from './d'; export const b = d;");
  write("a.ts", "export const renamed = 1;");
  write("c.ts", "import { b } from '@/b'; import { renamed } from './a'; export const c = b + renamed;");
  await refresh(["a.ts", "b.ts", "c.ts"]);
  const incremental = edges();
  assert.equal(incremental.length, 3);
  // Rebuild the same files from scratch in a second database and compare.
  const clone = join(project, "..", "clone.sqlite");
  const other = withStore(store => enqueueIndex(store, operator, { paths: [project], team: "local" }).job!, clone);
  await runNextIndex(clone);
  const rebuilt = withStore(store => store.relationships(other).filter(edge => edge.origin === "observed")
    .map(edge => `${edge.from}>${edge.to}:${edge.label}`).sort(), clone);
  // Entity IDs derive from the repository ID, so compare by extractor keys instead.
  const keys = (database: string, workspace: string, list: string[]) => withStore(store => {
    const names = new Map(store.all("SELECT id, extractor_key FROM entities WHERE workspace_id=?", workspace).map(row => [String(row.id), String(row.extractor_key)]));
    return list.map(edge => edge.replace(/^(\w+)>(\w+)/, (_, from, to) => `${names.get(from)}>${names.get(to)}`)).sort();
  }, database);
  assert.deepEqual(keys(database, id, incremental), keys(clone, other, rebuilt));
  // A deleted file falls back to a full graph from cached projections.
  rmSync(join(project, "d.ts"));
  await refresh(["d.ts"]);
  assert.equal(edges().length, 2);
  assert.equal(inStore(store => store.get("SELECT count(*) AS total FROM file_index WHERE workspace_id=?", id)?.total), 4);
});

test("queued refreshes absorb new events and a failed refresh cannot block later updates", async t => {
  const { database, project, inStore, job } = setup(t);
  writeFileSync(join(project, "a.ts"), "export const a = 1;");
  writeFileSync(join(project, "b.ts"), "export const b = 1;");
  const id = inStore(store => enqueueIndex(store, operator, { paths: [project], team: "local" })).job!;
  await runNextIndex(database);
  const first = inStore(store => enqueueRefresh(store, id, undefined, ["a.ts"]));
  const second = inStore(store => enqueueRefresh(store, id, undefined, ["b.ts"]));
  assert.equal(second.job, first.job);
  assert.equal(second.waiting, false);
  assert.deepEqual(inStore(store => JSON.parse(String(store.get("SELECT changed_paths FROM index_jobs WHERE id=?", first.job)!.changed_paths))), ["a.ts", "b.ts"]);
  inStore(store => store.run("UPDATE index_jobs SET status='failed', error='disk', updated_at=? WHERE id=?", Date.now(), first.job));
  assert.equal(inStore(store => enqueueRefresh(store, id, undefined, ["a.ts"])).waiting, true, "a recent failure is retried after a delay");
  inStore(store => store.run("UPDATE index_jobs SET updated_at=? WHERE id=?", Date.now() - 120_000, first.job));
  const replacement = inStore(store => enqueueRefresh(store, id, undefined, ["a.ts"]));
  assert.notEqual(replacement.job, first.job);
  assert.equal(job(first.job).status, "cancelled");
  assert.equal(inStore(store => store.get("SELECT changed_paths FROM index_jobs WHERE id=?", replacement.job)!.changed_paths), null,
    "the replacement reconciles everything the failed job was asked to cover");
  await runNextIndex(database);
  assert.equal(job(replacement.job).status, "complete", job(replacement.job).error ?? undefined);
});

test("targeted creations and deletions match a full rebuild and respect ignore rules", async t => {
  const { database, project, inStore, job } = setup(t);
  const write = (name: string, text: string) => {
    mkdirSync(join(project, name, ".."), { recursive: true });
    writeFileSync(join(project, name), text);
  };
  write("tsconfig.json", '{ "compilerOptions": { "baseUrl": ".", "paths": { "#config": ["src/settings.ts"], "@/*": ["src/*"] } } }');
  write(".gitignore", "generated/\n");
  write("src/x/index.ts", "export const fromIndex = 1;");
  write("src/use.ts", "import { fromIndex } from './x'; import { later } from './later'; export const use = fromIndex + later;");
  write("src/cfg.ts", "import { settings } from '#config'; import { gen } from '../generated/gen'; export const cfg = settings + gen;");
  write("src/alias.ts", "import { use } from '@/use'; export const alias = use;");
  const id = inStore(store => enqueueIndex(store, operator, { paths: [project], team: "local" })).job!;
  await runNextIndex(database);
  assert.equal(job(id).status, "complete", job(id).error ?? undefined);
  const byKeys = (file: string, workspace: string) => withStore(store => {
    const names = new Map(store.all("SELECT id, extractor_key FROM entities WHERE workspace_id=?", workspace).map(row => [String(row.id), String(row.extractor_key)]));
    return store.relationships(workspace).filter(edge => edge.origin === "observed")
      .map(edge => `${names.get(edge.from)}>${names.get(edge.to)}:${edge.label}`).sort();
  }, file);
  let step = 0;
  const refresh = async (paths: string[]) => {
    const queued = inStore(store => enqueueRefresh(store, id, undefined, paths));
    await runNextIndex(database);
    const done = job(queued.job);
    assert.equal(done.status, "complete", done.error ?? undefined);
    assert.ok(done.discovered + done.excluded <= paths.length, `a targeted job lists only the requested paths (${done.discovered}+${done.excluded})`);
    const clone = join(project, "..", `clone-${step++}.sqlite`);
    const other = withStore(store => enqueueIndex(store, operator, { paths: [project], team: "local" }).job!, clone);
    await runNextIndex(clone);
    assert.deepEqual(byKeys(database, id), byKeys(clone, other), `step ${step}: ${paths.join(", ")}`);
    assert.deepEqual(inStore(store => store.all("SELECT path FROM file_index WHERE workspace_id=? ORDER BY path", id)),
      withStore(store => store.all("SELECT path FROM file_index WHERE workspace_id=? ORDER BY path", other), clone));
  };
  write("src/later.ts", "export const later = 2;"); // A previously unresolved import now resolves.
  await refresh(["src/later.ts"]);
  write("src/x.ts", "export const fromFile = 3;"); // './x' now prefers x.ts over x/index.ts.
  await refresh(["src/x.ts"]);
  write("src/settings.ts", "export const settings = 4;"); // An exact alias target appears.
  await refresh(["src/settings.ts"]);
  write("generated/gen.ts", "export const gen = 5;"); // Ignored: never indexed, even when named directly.
  await refresh(["generated/gen.ts"]);
  rmSync(join(project, "src/x.ts")); // Resolution falls back to x/index.ts.
  await refresh(["src/x.ts"]);
  rmSync(join(project, "src/later.ts"));
  write("src/use.ts", "import { fromIndex } from './x'; export const used = fromIndex;");
  await refresh(["src/later.ts", "src/use.ts"]);
  assert.ok(byKeys(database, id).length >= 3);
});

test("events during a running refresh persist as one follow-up job that waits for it", async t => {
  const { database, project, inStore, job } = setup(t);
  writeFileSync(join(project, "a.ts"), "export const a = 1;");
  writeFileSync(join(project, "b.ts"), "export const b = 1;");
  const id = inStore(store => enqueueIndex(store, operator, { paths: [project], team: "local" })).job!;
  await runNextIndex(database);
  writeFileSync(join(project, "a.ts"), "export const a = 2;");
  const first = inStore(store => enqueueRefresh(store, id, undefined, ["a.ts"]));
  const running = runNextIndex(database, 2);
  assert.equal(job(first.job).status, "running");
  writeFileSync(join(project, "b.ts"), "export const b = 2;");
  const follow = inStore(store => enqueueRefresh(store, id, undefined, ["b.ts"]));
  assert.notEqual(follow.job, first.job);
  assert.equal(follow.waiting, false, "the event is persisted rather than held by the watcher");
  assert.equal(inStore(store => enqueueRefresh(store, id, undefined, ["c.ts"])).job, follow.job, "later events fold into the follow-up");
  assert.equal(inStore(store => claimIndex(store, Date.now(), 2)), null, "a project never runs two jobs at once");
  await running;
  assert.equal(job(first.job).status, "complete", job(first.job).error ?? undefined);
  await runNextIndex(database, 2);
  assert.equal(job(follow.job).status, "complete", job(follow.job).error ?? undefined);
  assert.match(String(inStore(store => store.get(`SELECT s.content FROM file_index f JOIN source_blobs s ON s.workspace_id=f.workspace_id
    AND s.blob=f.blob WHERE f.workspace_id=? AND f.path='b.ts'`, id)?.content)), /b = 2/);
});

test("a new project's staged rows are invisible until revealed and are purged on cancellation", async t => {
  const { project, inStore, job } = setup(t);
  writeFileSync(join(project, "a.ts"), "export const a = 1;");
  const id = inStore(store => enqueueIndex(store, operator, { paths: [project], team: "local" })).job!;
  inStore(store => {
    store.run("INSERT INTO workspaces(id,name,team_id,staging) VALUES (?,?,?,1)", id, "staged", "local");
    store.run("INSERT INTO file_index VALUES (?,?,?,?)", id, "a.ts", "blob", "{}");
    assert.equal(store.workspaces().length, 0);
    assert.equal(store.teamWorkspaces("local").length, 0);
    assert.throws(() => authorizeRepository(store, operator, id, "viewer"), /not found/);
  });
  inStore(store => controlIndex(store, job(id), "cancel"));
  assert.equal(inStore(store => store.get("SELECT count(*) AS total FROM workspaces")?.total), 0);
  assert.equal(inStore(store => store.get("SELECT count(*) AS total FROM file_index")?.total), 0);
});

test("committed revisions and ZIP archives index through the staged engine with immutable evidence", async t => {
  const { database, project, inStore, job } = setup(t);
  const git = (...args: string[]) => execFileSync(gitExecutable(), ["-C", project, "-c", "user.name=Sema Test", "-c", "user.email=sema@example.test",
    "-c", "commit.gpgsign=false", ...args], { stdio: "pipe" }).toString().trim();
  git("init", "-q", "-b", "main");
  writeFileSync(join(project, "a.ts"), "export const a = 1;");
  writeFileSync(join(project, "b.ts"), "import { a } from './a'; export const b = a;");
  writeFileSync(join(project, "untracked.ts"), "export const untracked = 1;");
  git("add", "a.ts", "b.ts"); git("commit", "-q", "-m", "first");
  const first = git("rev-parse", "HEAD");
  git("checkout", "-q", "-b", "feature");
  writeFileSync(join(project, "c.ts"), "import { b } from './b'; export const c = b;");
  git("add", "c.ts"); git("commit", "-q", "-m", "feature");
  git("checkout", "-q", "main");

  const id = inStore(store => enqueueIndex(store, operator, { paths: [project], team: "local", source: "committed" })).job!;
  await runNextIndex(database);
  assert.equal(job(id).status, "complete", job(id).error ?? undefined);
  inStore(store => {
    const workspace = store.workspace(id);
    assert.equal(workspace.sourceMode, "committed");
    assert.equal(workspace.commit, first);
    assert.equal(store.get("SELECT count(*) AS n FROM file_index WHERE workspace_id=?", id)?.n, 2, "untracked files are not committed source");
    assert.equal(store.get("SELECT count(*) AS n FROM source_blobs WHERE workspace_id=?", id)?.n, 0, "evidence stays in Git objects");
    assert.equal(store.relationships(id).length, 1);
    const a = store.entities(id).find(entity => entity.name === "a")!;
    assert.equal(a.sources[0].commit, first);
    assert.equal(readEvidence(store, id, a.id, 0).lines[0], "export const a = 1;");
    editEntity(store, id, a.id, { ...a, expected: "Keep this intent." });
  });

  // A branch of the same repository, indexed into a separate database, cites that branch's commit.
  const clone = join(project, "..", "branch.sqlite");
  const branch = withStore(store => enqueueIndex(store, operator, { paths: [project], team: "local", source: "committed", ref: "feature" }).job!, clone);
  await runNextIndex(clone);
  withStore(store => {
    assert.equal(store.workspace(branch).commit, git("rev-parse", "feature"));
    assert.equal(store.relationships(branch).length, 2);
  }, clone);

  writeFileSync(join(project, "a.ts"), "export const renamedA = 2;");
  git("commit", "-q", "-am", "second");
  const refresh = inStore(store => enqueueRefresh(store, id));
  await runNextIndex(database);
  assert.equal(job(refresh.job).status, "complete", job(refresh.job).error ?? undefined);
  assert.equal(job(refresh.job).processed, 2, "the unchanged blob reuses its cached extraction");
  inStore(store => {
    assert.equal(store.workspace(id).commit, git("rev-parse", "HEAD"));
    const a = store.entities(id).find(entity => entity.name === "a")!;
    assert.equal(a.expected, "Keep this intent.");
    assert.equal(readEvidence(store, id, a.id, 0).lines[0], "export const a = 1;", "the earlier commit remains readable");
    assert.equal(store.data(id).syncs[0].commit, git("rev-parse", "HEAD"));
  });

  const archive = join(project, "..", "snapshot.zip");
  git("archive", "--format=zip", "-o", archive, "feature");
  const zipped = inStore(store => enqueueIndex(store, operator, { paths: [archive], team: "local", source: "archive" })).job!;
  await runNextIndex(database);
  assert.equal(job(zipped).status, "complete", job(zipped).error ?? undefined);
  inStore(store => {
    assert.equal(store.workspace(zipped).sourceMode, "archive");
    assert.match(store.workspace(zipped).snapshot ?? "", /^sha256:/);
    assert.equal(store.relationships(zipped).length, 2);
    const c = store.entities(zipped).find(entity => entity.name === "c")!;
    assert.equal(readEvidence(store, zipped, c.id, 0).lines[0], "import { b } from './b'; export const c = b;");
    assert.throws(() => enqueueRefresh(store, zipped), /immutable/);
  });
});
