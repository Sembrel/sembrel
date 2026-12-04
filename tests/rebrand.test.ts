import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import test from "node:test";
import { installationKey } from "../core/auth.ts";
import { configProblems, mode, publicOrigin } from "../core/config.ts";
import { indexLimits } from "../core/git.ts";
import { modelDirectory, saveSemanticSettings, semanticSettings } from "../core/embeddings.ts";
import { backup } from "../core/portable.ts";
import { editEntity, openLiveProject, readEvidence, seedDemo, verifyEntity } from "../core/service.ts";
import { databasePath, withStore } from "../core/store.ts";

function scratch(t: test.TestContext) {
  const folder = mkdtempSync(join(tmpdir(), "sembrel migration "));
  t.after(() => rmSync(folder, { recursive: true, force: true, maxRetries: 3 }));
  return folder;
}

test("default storage discovers and reopens a populated legacy installation without moving it", t => {
  const folder = scratch(t);
  const overrides = ["SEMBREL_DB", "SEMA_DB", "SEMBREL_LOCAL_KEY", "SEMA_LOCAL_KEY", "SEMBREL_MODEL_DIR", "SEMA_MODEL_DIR"];
  const original = overrides.map(name => process.env[name]);
  for (const name of overrides) delete process.env[name];
  t.after(() => overrides.forEach((name, index) => {
    if (original[index] === undefined) delete process.env[name];
    else process.env[name] = original[index];
  }));
  t.mock.method(process, "cwd", () => folder);
  const current = join(folder, ".sembrel", "sembrel.sqlite"), legacy = join(folder, ".sema", "sema.sqlite");
  assert.equal(databasePath(), current);
  const project = join(folder, "project");
  mkdirSync(project);
  writeFileSync(join(project, "receipt.ts"), "export function receipt() { return 1; }\n");
  writeFileSync(join(project, "index.ts"), 'export { receipt } from "./receipt";\n');
  const key = "legacy-local-key-for-this-fixture";
  const restored = withStore(store => {
    const workspace = openLiveProject(store, { paths: [project] });
    const sample = seedDemo(store);
    const item = store.entities(workspace.id).find(entity => entity.sources[0]?.path === "receipt.ts")!;
    const edited = editEntity(store, workspace.id, item.id, { ...item, expected: "Keep the receipt stable." });
    verifyEntity(store, workspace.id, item.id, edited.version);
    saveSemanticSettings(store, { enabled: false, device: "cpu" });
    const evidence = readEvidence(store, workspace.id, item.id, 0);
    backup(store, join(folder, "recovery.sqlite"));
    return { workspace, sample, item, evidence, links: store.relationships(workspace.id) };
  }, legacy);
  assert.ok(restored.links.length);
  writeFileSync(`${legacy}.key`, key);
  mkdirSync(join(dirname(legacy), "models"));
  writeFileSync(join(project, "receipt.ts"), "export const replacement = true;\n");

  for (let attempt = 0; attempt < 2; attempt++) {
    assert.equal(databasePath(), legacy);
    assert.equal(installationKey(), key);
    assert.equal(modelDirectory(), join(dirname(legacy), "models"));
    withStore(store => {
      assert.equal(store.workspace(restored.workspace.id).snapshot, restored.workspace.snapshot);
      assert.equal(store.workspace(restored.sample.id).name, restored.sample.name);
      assert.deepEqual(store.relationships(restored.workspace.id), restored.links);
      assert.deepEqual(readEvidence(store, restored.workspace.id, restored.item.id, 0), restored.evidence);
      const requirement = store.entity(restored.workspace.id, restored.item.id);
      assert.equal(requirement.expected, "Keep the receipt stable.");
      assert.equal(requirement.verification, "verified");
      assert.equal(semanticSettings(store).device, "cpu");
    });
  }
  assert.equal(existsSync(current), false);
  assert.equal(existsSync(join(folder, "recovery.sqlite")), true);
  mkdirSync(dirname(current));
  writeFileSync(current, "");
  assert.throws(() => databasePath(), /Both default databases exist/);
});

test("legacy SQLite recovery files prevent creation of a replacement database", t => {
  const folder = scratch(t);
  const legacy = join(folder, ".sema", "sema.sqlite");
  mkdirSync(dirname(legacy));
  writeFileSync(`${legacy}-wal`, "fixture");
  assert.throws(() => databasePath(folder), /recovery files exist without their database/);
  assert.equal(existsSync(join(folder, ".sembrel")), false);
});

test("new and previous CLI entry points share data and preserve JSON output", t => {
  const folder = scratch(t);
  const legacy = join(folder, "sema.sqlite"), current = join(folder, "sembrel.sqlite");
  const project = withStore(store => seedDemo(store), legacy);
  const run = (command: string, args: string[], env: Record<string, string> = {}) =>
    execFileSync(process.execPath, [resolve(`bin/${command}.js`), ...args], {
      cwd: folder, env: { ...process.env, SEMA_DB: legacy, ...env }, encoding: "utf8",
    });
  const previous = JSON.parse(run("sema", ["workspaces", "--json"]));
  assert.equal(previous[0].id, project.id);
  assert.deepEqual(JSON.parse(run("sembrel", ["workspaces", "--json"])), previous);
  assert.deepEqual(JSON.parse(run("sembrel", ["workspaces", "--json"], { SEMBREL_DB: current })), []);
  assert.deepEqual(JSON.parse(run("sembrel", ["workspaces", "--db", legacy, "--json"], { SEMBREL_DB: current })), previous);
  for (const command of ["sema", "sembrel"]) {
    assert.match(run(command, ["--help"]), /^sembrel /);
    assert.doesNotMatch(run(command, ["--help"]), /^  serve\s/m);
  }
});

test("environment precedence applies to hosted config, analysis budgets, and validation", () => {
  const env = process.env;
  process.env = {
    NODE_ENV: "test", SEMA_MODE: "hosted", SEMA_PUBLIC_URL: "https://old.example.test", SEMA_INDEX_MAX_FILES: "120",
    SEMA_LIMIT_ANALYSIS_FILES: "invalid", SEMBREL_LIMIT_ANALYSIS_FILES: "12",
  };
  try {
    assert.equal(mode(), "hosted");
    assert.equal(publicOrigin(), "https://old.example.test");
    assert.equal(indexLimits().files, 120);
    assert.ok(!configProblems().some(problem => problem.includes("LIMIT_ANALYSIS_FILES")));
    process.env.SEMBREL_MODE = "local";
    process.env.SEMBREL_PUBLIC_URL = "";
    process.env.SEMBREL_INDEX_MAX_FILES = "40";
    assert.equal(mode(), "local");
    assert.equal(publicOrigin(), null);
    assert.equal(indexLimits().files, 40);
    delete process.env.SEMBREL_LIMIT_ANALYSIS_FILES;
    assert.ok(configProblems().some(problem => problem.includes("SEMBREL_LIMIT_ANALYSIS_FILES")));
  } finally { process.env = env; }
});
