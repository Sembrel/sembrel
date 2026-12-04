import { mkdtempSync, mkdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { liveSource, localSelection } from "../core/local-source.ts";
import { watchLocal } from "../core/local-watch.ts";
import { openLiveProject, syncRepo } from "../core/service.ts";
import { withStore } from "../core/store.ts";

const root = mkdtempSync(join(tmpdir(), "sembrel local perf "));
const project = join(root, "monorepo");
const database = join(root, "measure.sqlite");
const packages = 20, modules = 100;
const time = <T>(fn: () => T) => {
  const started = performance.now();
  const result = fn();
  return { result, ms: Math.round(performance.now() - started) };
};

try {
  for (let pkg = 0; pkg < packages; pkg++) {
    const directory = join(project, "packages", `package-${pkg}`);
    mkdirSync(directory, { recursive: true });
    writeFileSync(join(directory, "package.json"), JSON.stringify({ name: `package-${pkg}` }));
    for (let index = 0; index < modules; index++) {
      const statement = index ? `import { value${index - 1} } from "./module-${index - 1}";\n` : "";
      writeFileSync(join(directory, `module-${index}.ts`), `${statement}export const value${index} = ${index ? `value${index - 1} + 1` : "0"};\n`);
    }
  }
  const preview = time(() => liveSource(localSelection([project])).scope);
  const opened = time(() => withStore(store => openLiveProject(store, { paths: [project] }), database));
  const id = opened.result.id;
  const sync = () => withStore(store => syncRepo(store, id), database);
  const getSnapshot = () => withStore(store => store.workspace(id).snapshot, database);
  const noChange = time(sync);
  const file = join(project, "packages", "package-0", "module-0.ts");
  writeFileSync(file, "export const value0 = 8;\n");
  const oneChange = time(sync);
  const stop = watchLocal(database);
  let updateLatencyMs;
  try {
    const snapshot = getSnapshot();
    const started = performance.now();
    writeFileSync(`${file}.tmp`, "export const value0 = 9;\n");
    renameSync(`${file}.tmp`, file);
    while (getSnapshot() === snapshot && performance.now() - started < 15_000) await delay(100);
    if (getSnapshot() === snapshot) throw new Error("Watcher did not index the changed file.");
    updateLatencyMs = Math.round(performance.now() - started);
  } finally { stop(); }
  console.log(JSON.stringify({
    platform: process.platform, node: process.version, packages, files: preview.result.files, bytes: preview.result.bytes,
    previewMs: preview.ms, initialIndexMs: opened.ms, unchangedRescanMs: noChange.ms, oneFileSyncMs: oneChange.ms,
    updatedFiles: oneChange.result.changed, updateLatencyMs, peakRssMiB: Math.round(process.resourceUsage().maxRSS / 1024),
  }, null, 2));
} finally { rmSync(root, { recursive: true, force: true, maxRetries: 3 }); }
