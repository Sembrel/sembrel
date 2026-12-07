import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { cpSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer, type RequestListener } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { promisify } from "node:util";
import { ResearchModel } from "../eval/cognition-inference.ts";
import { revision } from "../eval/cognition-plan.ts";

const exec = promisify(execFile);
const digest = "d".repeat(64);
const tag = "test:q8";
const json = (content: object) => JSON.stringify({ message: { content: JSON.stringify(content) }, done: true }) + "\n";

async function server(handler: RequestListener) {
  const instance = createServer(handler);
  await new Promise<void>(resolve => instance.listen(0, "127.0.0.1", resolve));
  const address = instance.address();
  assert(address && typeof address === "object");
  return { origin: `http://127.0.0.1:${address.port}`, close: () => { instance.closeAllConnections(); instance.close(); } };
}

test("research transport cancels stalled headers, inactive streams and continuously active streams", async () => {
  for (const scenario of ["headers", "idle", "deadline"]) {
    let resolveClose = () => {};
    const closed = new Promise<void>(resolve => { resolveClose = resolve; });
    const runtime = await server((_, response) => {
      let drip: ReturnType<typeof setInterval> | undefined;
      response.on("close", () => { clearInterval(drip); resolveClose(); });
      if (scenario === "headers") return;
      response.write('{"message":{}}\n');
      if (scenario === "deadline") drip = setInterval(() => response.write('{"message":{}}\n'), 15);
    });
    try {
      const model = new ResearchModel({ model: tag, origin: runtime.origin, timeoutMs: 550 },
        { inactivityMs: 200, retries: 1, threads: 2 });
      const started = Date.now();
      const reply = await model.structured("system", "user", {});
      assert.equal(reply.error, scenario === "deadline" ? "timeout" : "inactive");
      await Promise.race([closed, new Promise((_, reject) => {
        const timer = setTimeout(() => reject(new Error("Inference connection remained open")), 1_000);
        timer.unref();
      })]);
      assert(Date.now() - started < 1_600);
      const cancelled = await model.structured("system", "user", {}, AbortSignal.abort());
      assert.equal(cancelled.error, "cancelled");
    } finally { runtime.close(); }
  }
});

test("transport distinguishes malformed, truncated and retried replies", async () => {
  let count = 0;
  const runtime = await server((request, response) => {
    count++;
    if (count === 1) request.socket.destroy();
    else if (count === 2) response.end(json({ answer: "yes" }));
    else if (count === 3) response.end('{"message":{"content":"{}"}}\n');
    else if (count === 4) response.end('{"message":{"content":"{}"},"done":true,"done_reason":"length"}\n');
    else response.end(json({ answer: 7 }));
  });
  try {
    const model = new ResearchModel({ model: tag, origin: runtime.origin, timeoutMs: 2_000 },
      { inactivityMs: 1_000, retries: 1, threads: 2 });
    assert.equal((await model.structured<{ answer: string }>("s", "u", {})).value?.answer, "yes");
    assert.deepEqual(model.attempts, ["connection", "answered"]);
    assert.equal((await model.structured("s", "u", {})).error, "malformed");
    assert.equal((await model.structured("s", "u", {})).error, "token-limit");
    assert.equal((await model.structured("s", "u", { type: "object", required: ["answer"], properties: {
      answer: { type: "string", enum: ["yes", "no"] },
    } })).error, "malformed");
    assert.equal(count, 5);
  } finally { runtime.close(); }
});

test("two independent jobs resume, aggregate and report missing combinations", async () => {
  let requests = 0;
  const runtime = await server((request, response) => {
    if (request.url === "/api/version") { response.end(JSON.stringify({ version: "0.40.21" })); return; }
    if (request.url === "/api/tags") {
      response.end(JSON.stringify({ models: [{ name: tag, digest, details: { family: "test", parameter_size: "1", quantization_level: "Q8_0" } }] }));
      return;
    }
    let body = "";
    request.setEncoding("utf8").on("data", chunk => { body += chunk; }).on("end", () => {
      requests++;
      const prompt = JSON.parse(body).messages[1].content;
      response.end(json(prompt === "Set ready to true." ? { ready: true } :
        { trace: "", holds: prompt.includes("RangeError") ? "true" : "false", evidence: ["L5"], concepts: [] }));
    });
  });
  const dir = mkdtempSync(join(tmpdir(), "sembrel-shards-"));
  const plan = join(dir, "plan.json"), output = join(dir, "shards"), report = join(dir, "report");
  const node = (file: string, args: string[]) => exec(process.execPath, [file, ...args], { timeout: 25_000 });
  const run = (job: string, out = output) => node("eval/cognition-shard.ts", ["run", "--plan", plan, "--job", job,
    "--out", out, "--origin", runtime.origin, "--smoke"]);
  const aggregate = () => node("eval/cognition-aggregate.ts", ["--plan", plan, "--input", output, "--out", report]);
  const summary = () => JSON.parse(readFileSync(join(report, "report.json"), "utf8"));
  try {
    await node("eval/cognition-shard.ts", ["plan", "--models", `${tag}@${digest}@Q8_0`, "--conditions", "B",
      "--tasks", "d3,d1", "--shards", "2", "--revision", revision(), "--plan", plan]);
    await run("0");
    await assert.rejects(aggregate(), { code: 2 });
    assert.deepEqual(summary().missing.map((item: { task: string }) => item.task), ["d3"]);
    await Promise.all([run("0"), run("1")]);
    assert.equal(requests, 4); // One preflight and one completion per job. The resumed job makes neither.
    await aggregate();
    assert.equal(summary().observed, 2);
    assert.deepEqual(summary().missing, []);
    cpSync(output, join(dir, "downloaded-copy"), { recursive: true });
    await node("eval/cognition-shard.ts", ["run", "--plan", plan, "--job", "1", "--out", join(dir, "new-runner"),
      "--resume-from", join(dir, "downloaded-copy"), "--origin", runtime.origin, "--smoke"]);
    assert.equal(requests, 4);
    cpSync(join(dir, "downloaded-copy"), join(output, "different-artifact"), { recursive: true });
    await aggregate();
    assert.equal(summary().duplicates, 2);
  } finally {
    runtime.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
