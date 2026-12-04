import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { createServer } from "node:net";
import { resolve } from "node:path";
import { parseArgs } from "node:util";
import { mode } from "../core/config.ts";
import { withStore } from "../core/store.ts";

const { values } = parseArgs({ options: { production: { type: "boolean" }, port: { type: "string", short: "p" } } });
const next = resolve("node_modules/next/dist/bin/next");
const port = Number(values.port ?? process.env.PORT ?? 3000);
try {
  if (mode() !== "local") throw new Error("Use the hosted launch command for a hosted installation.");
  if (!existsSync(next)) throw new Error("Install dependencies with npm ci first.");
  if (values.production && !existsSync(resolve(".next/BUILD_ID"))) throw new Error("Build Sembrel with npm run build first.");
  if (!Number.isInteger(port) || port < 1 || port > 65_535) throw new Error("Choose a port from 1 to 65535.");
  await new Promise<void>((resolve, reject) => {
    const probe = createServer();
    probe.once("error", (error: NodeJS.ErrnoException) => reject(new Error(
      error.code === "EADDRINUSE" ? `Port ${port} is already in use. Choose another with --port.` : error.message)));
    probe.listen(port, "127.0.0.1", () => probe.close(error => error ? reject(error) : resolve()));
  });
  try { withStore(store => store.get("PRAGMA user_version")); }
  catch (error) { throw new Error(`Could not open Sembrel's database. Check SEMBREL_DB, location permissions, and available space. ${(error as Error).message}`); }
} catch (error) {
  console.error((error as Error).message);
  process.exit(1);
}
const children = [
  spawn(process.execPath, [next, values.production ? "start" : "dev",
    "--hostname", "127.0.0.1", "--port", String(port)], { stdio: "inherit" }),
  spawn(process.execPath, [resolve("bin/local-watch.ts")], { stdio: "inherit" }),
  spawn(process.execPath, [resolve("bin/index-jobs.ts")], { stdio: "inherit" }),
];
let stopping = false;
function stop(code: number) {
  if (stopping) return;
  stopping = true;
  process.exitCode = code;
  for (const child of children) if (child.exitCode === null) child.kill();
}
for (const child of children) {
  child.once("error", () => stop(1));
  child.once("exit", code => stop(code ?? 0));
}
process.once("SIGINT", () => stop(0));
process.once("SIGTERM", () => stop(0));
