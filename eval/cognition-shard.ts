import { execFileSync } from "node:child_process";
import { existsSync, linkSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { arch, cpus, platform, release, totalmem } from "node:os";
import { join, resolve } from "node:path";
import { randomUUID } from "node:crypto";
import { parseArgs } from "node:util";
import { ResearchModel } from "./cognition-inference.ts";
import { boundedInteger, combination, experiment, fileHashes, fixture, hash, makePlan, publicRepos, recordId, revision,
  runIdentity, runtime, settings, taskById, type Plan } from "./cognition-plan.ts";
import { readRecords } from "./cognition-records.ts";
import type { Task } from "./hybrid-tasks.ts";

const { positionals, values } = parseArgs({ allowPositionals: true, options: {
  models: { type: "string" }, conditions: { type: "string", default: "B" }, tasks: { type: "string", default: "d1,d3" },
  shards: { type: "string", default: "2" }, repeat: { type: "string", default: "1" }, job: { type: "string" },
  out: { type: "string" }, plan: { type: "string" }, revision: { type: "string" }, origin: { type: "string" },
  corpus: { type: "string" }, "fetch-public": { type: "boolean" }, smoke: { type: "boolean" }, "resume-from": { type: "string" },
} });

function immutableJson(file: string, value: unknown) {
  const serialized = JSON.stringify(value) + "\n";
  if (existsSync(file)) {
    if (readFileSync(file, "utf8") !== serialized) throw new Error("A different result already exists for this identity.");
    return;
  }
  const temp = file + "." + randomUUID() + ".tmp";
  writeFileSync(temp, serialized, { flag: "wx", flush: true });
  try {
    linkSync(temp, file);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST" || readFileSync(file, "utf8") !== serialized) throw error;
  } finally {
    unlinkSync(temp);
  }
}

function publicSource(task: Task, corpus?: string) {
  const provided = fixture(task);
  if (provided !== undefined) return { text: provided, blob: null };
  const source = task.source;
  if ("generated" in source || !corpus || !Object.hasOwn(publicRepos, source.repo) || !/^[0-9a-f]{40}$/.test(source.revision))
    throw new Error("This task requires a pinned public corpus.");
  const repo = join(resolve(corpus), source.repo + ".git");
  const git = (args: string[], encoding: BufferEncoding = "utf8") => execFileSync("git",
    ["-c", "credential.helper=", "--git-dir", repo, ...args], {
      encoding, timeout: 90_000, maxBuffer: 2 * 1024 * 1024,
      env: { ...process.env, GIT_TERMINAL_PROMPT: "0" }, stdio: ["ignore", "pipe", "pipe"],
    });
  if (values["fetch-public"] && !existsSync(repo)) {
    mkdirSync(repo, { recursive: true });
    git(["init", "--bare"]);
  }
  if (values["fetch-public"]) {
    try { git(["cat-file", "-e", source.revision + "^{commit}"]); }
    catch { git(["fetch", "--no-tags", "--depth=1", "https://github.com/" + publicRepos[source.repo] + ".git", source.revision]); }
  }
  const object = source.revision + ":" + source.path;
  return { text: git(["cat-file", "blob", object]), blob: git(["rev-parse", object]).trim() };
}

if (positionals[0] === "plan") {
  if (!values.models || !values.plan || !values.revision || !/^[0-9a-f]{40}$/.test(values.revision) || values.revision !== revision())
    throw new Error("Planning requires --models, --plan and the full checked-out --revision.");
  const plan = makePlan(values.models, values.conditions, values.tasks, boundedInteger(values.shards, 1, 20),
    boundedInteger(values.repeat, 1, 5), values.revision);
  immutableJson(values.plan, plan);
  console.log(JSON.stringify({ include: plan.jobs.map(job => ({ job: job.index, tag: job.model.tag, quantization: job.model.quantization,
    condition: job.condition, shard: job.shard })) }));
} else if (positionals[0] === "run") {
  if (!values.plan || values.job === undefined || !values.out) throw new Error("Running a shard requires --plan, --job and --out.");
  const plan = JSON.parse(readFileSync(values.plan, "utf8")) as Plan;
  if (plan.experiment !== experiment || plan.runtime !== runtime || plan.revision !== revision() ||
      JSON.stringify(plan.settings) !== JSON.stringify(settings) || JSON.stringify(plan.hashes) !== JSON.stringify(fileHashes()))
    throw new Error("Plan revision or file hashes differ from the checked-out source.");
  const job = plan.jobs[boundedInteger(values.job, 0, plan.jobs.length - 1)];
  const model = new ResearchModel({ ...plan.settings, model: job.model.tag, origin: values.origin }, plan.settings);
  const identity = await model.identity();
  if (identity.model !== job.model.tag || identity.digest !== job.model.digest ||
      identity.quantization !== job.model.quantization || identity.runtime !== plan.runtime)
    throw new Error("Installed model digest, quantization, or runtime differs from the plan.");
  const cpu = cpus();
  const environment = {
    platform: platform(), release: release(), arch: arch(), node: process.version, cpu: cpu[0]?.model ?? "unknown",
    logicalProcessors: cpu.length, totalMemoryBytes: totalmem(), runtime: identity.runtime,
    execution: process.env.GITHUB_ACTIONS === "true" ? "github-hosted" : "local",
    image: process.env.ImageVersion ?? null,
  };
  const fingerprint = hash(JSON.stringify(environment));
  const resumed = values["resume-from"] ? readRecords(plan, values["resume-from"]).complete : new Set<string>();
  const dir = join(resolve(values.out), runIdentity(plan), `job-${job.index}-${fingerprint}`);
  const results = join(dir, "results");
  mkdirSync(results, { recursive: true });
  immutableJson(join(dir, "environment.json"), environment);
  const pending = job.cases.filter(item => {
    const id = recordId(plan, item, fingerprint);
    const file = join(results, id + ".json");
    if (!existsSync(file) && !resumed.has(combination(item))) return true;
    console.log(`${item.task} ${item.condition} repeat ${item.round} skipped`);
    return false;
  });
  // Validate the full set of local records before trusting an on-disk result for resume.
  readRecords(plan, dir);
  let stopping = false;
  const cancellation = new AbortController();
  const stop = () => { stopping = true; cancellation.abort(); };
  process.on("SIGINT", stop);
  process.on("SIGTERM", stop);
  if (values.smoke && pending.length) {
    const smoke = await model.structured<{ ready: boolean }>("Return JSON matching the schema.", "Set ready to true.",
      { type: "object", properties: { ready: { type: "boolean" } }, required: ["ready"] }, cancellation.signal);
    if (!smoke.ok || smoke.value?.ready !== true) throw new Error(`Inference smoke test failed (${smoke.error ?? "invalid answer"}).`);
  }
  const { evaluateCondition } = await import("./cognition-condition.ts");
  for (const item of pending) {
    if (stopping) break;
    const task = taskById.get(item.task)!;
    const source = publicSource(task, values.corpus);
    const id = recordId(plan, item, fingerprint);
    model.attempts.length = 0;
    model.promptHashes.length = 0;
    model.caseSignal = AbortSignal.any([cancellation.signal, AbortSignal.timeout(plan.settings.caseMs)]);
    const start = Date.now();
    const result = await evaluateCondition(model, identity, task, source.text, item.condition, plan.settings.inquiryRounds);
    if (stopping) break; // The interrupted case is deliberately pending on resume.
    const status = model.caseSignal.aborted ? "case-timeout" : result.status;
    immutableJson(join(results, id + ".json"), { id, experiment, ...item, environment: fingerprint, source: task.source,
      sourceHash: hash(source.text), blob: source.blob, ...result, status, attempts: model.attempts,
      promptHashes: model.promptHashes, latencyMs: Math.max(0, Date.now() - start) });
    console.log(`${item.task} ${item.condition} repeat ${item.round} ${status}`);
  }
  process.exitCode = stopping ? 130 : 0;
} else {
  throw new Error("Use plan or run.");
}
