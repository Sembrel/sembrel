// Prints the explained ranking for one task against a committed copy of Sembrel (scratch store). Usage: node eval/debug-task.ts "task"
import { cpSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { Store } from "../core/store.ts";
import { rank, taskContext } from "../core/task-context.ts";
import { selfIntent } from "./fixtures.ts";
import { gitRepository, prepare } from "./harness.ts";
const folder = mkdtempSync(join(tmpdir(), "sembrel-debug-"));
const store = new Store(":memory:");
try {
  const self = join(folder, "sembrel");
  for (const path of ["app", "core", "bin", "eval", "tests", "README.md", "ARCHITECTURE.md", "AGENTS.md", "package.json"]) {
    cpSync(resolve(path), join(self, path), { recursive: true, filter: source => !/[\/]eval[\/](?:fixtures|holdout)\.ts$/.test(source) });
  }
  gitRepository(self, {});
  const workspace = prepare(store, self, selfIntent, "Sembrel (this repository)");
  const task = process.argv[2];
  const entities = store.entities(workspace.id), byId = new Map(entities.map(entity => [entity.id, entity]));
  for (const hit of rank(task, entities, "sembrel").slice(0, 12)) console.log(hit.score.toFixed(1), byId.get(hit.id)!.sources[0]?.path, byId.get(hit.id)!.name, hit.why.join(","));
  const context = taskContext(store, workspace.id, task, { explain: true });
  console.log("files:", context.files.map(file => file.path).join(" "), "\nentities:", context.entities.map(entry => entry.sources[0]).join(" "));
} finally { store.close(); rmSync(folder, { recursive: true, force: true }); }
