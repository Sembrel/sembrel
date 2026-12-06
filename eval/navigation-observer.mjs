// Optional production-server preload. Logs aggregate timings, never URLs, query text, bound values or source.
import { Server } from "node:http";
import { monitorEventLoopDelay, performance } from "node:perf_hooks";
import { DatabaseSync, StatementSync } from "node:sqlite";
import { threadId } from "node:worker_threads";

const loop = monitorEventLoopDelay({ resolution: 10 });
const values = new Map();
let cpu = process.cpuUsage(), utilization = performance.eventLoopUtilization();
function record(key, ms) {
  const value = values.get(key) ?? { count: 0, total: 0, max: 0 };
  value.count++;
  value.total += ms;
  value.max = Math.max(value.max, ms);
  values.set(key, value);
}
function measure(key, run) {
  const start = performance.now();
  try { return run(); }
  catch (error) {
    if ([5, 6].includes((error.errcode ?? 0) & 255)) record("sqlite-busy", 0);
    throw error;
  } finally { record(key, performance.now() - start); }
}
for (const name of ["all", "get", "run"]) {
  const call = StatementSync.prototype[name];
  StatementSync.prototype[name] = function (...args) {
    const sql = this.sourceSQL;
    const table = /\b(?:FROM|INTO|UPDATE)\s+(entities|relationships|proposals|file_index|intel_\w+|sessions|index_jobs)\b/i.exec(sql)?.[1] ?? "other";
    return measure(`sqlite-${name}-${table.startsWith("intel_") ? "intelligence" : table}`, () => call.apply(this, args));
  };
}
const exec = DatabaseSync.prototype.exec;
DatabaseSync.prototype.exec = function (sql) {
  const transaction = /^(BEGIN IMMEDIATE|BEGIN|COMMIT|ROLLBACK)$/i.exec(sql)?.[0] ?? "other";
  return measure(`sqlite-exec-${transaction}`, () => exec.call(this, sql));
};
const emit = Server.prototype.emit;
Server.prototype.emit = function (event, ...args) {
  if (event === "request") {
    const [req, res] = args;
    const start = performance.now();
    const kind = req.method === "GET" && req.headers.rsc === "1" ? "rsc" : req.method === "POST" ? "post" : "get";
    const writeHead = res.writeHead;
    res.writeHead = function (...headers) {
      record(`server-headers-${kind}`, performance.now() - start);
      return writeHead.apply(this, headers);
    };
    res.once("finish", () => record(`server-finish-${kind}`, performance.now() - start));
  }
  return emit.call(this, event, ...args);
};
loop.enable();
setInterval(() => {
  const delta = process.cpuUsage(cpu), elu = performance.eventLoopUtilization(utilization);
  cpu = process.cpuUsage(); utilization = performance.eventLoopUtilization();
  const ms = n => Math.round(n);
  console.log(JSON.stringify({ navigationProfile: true, threadId, cpuMs: ms((delta.user + delta.system) / 1000),
    loopP95Ms: ms(loop.percentile(95) / 1e6), loopMaxMs: ms(loop.max / 1e6), utilization: Number(elu.utilization.toFixed(3)),
    rssMiB: ms(process.memoryUsage.rss() / 1048576),
    timings: Object.fromEntries([...values].map(([key, value]) => [key, { count: value.count, totalMs: ms(value.total), maxMs: ms(value.max) }])) }));
  loop.reset(); values.clear();
}, 5000).unref();
