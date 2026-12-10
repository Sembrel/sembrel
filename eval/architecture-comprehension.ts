import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { inspectIntelligence } from "../core/intelligence-synthesis.ts";
import { openLiveProject } from "../core/service.ts";
import { Store } from "../core/store.ts";
import { finishIntelligence, writeProject } from "./cold-start.ts";

const { values } = parseArgs({ options: { scratch: { type: "string" }, express: { type: "string" }, vscode: { type: "string" },
  prepare: { type: "boolean" }, "baseline-origin": { type: "string" }, "baseline-module": { type: "string" } } });
if (!values.scratch || !values.express || !values.vscode)
  throw new Error("Supply --scratch DIR --express PINNED_CHECKOUT --vscode PINNED_CHECKOUT [--prepare | --baseline-origin LOOPBACK_URL].");
const root = resolve(values.scratch), database = join(root, "architecture-holdout.sqlite");
const protocol = JSON.parse(readFileSync(new URL("./architecture-holdout.json", import.meta.url), "utf8")) as {
  protocol: string; repositories: Record<string, { revision: string; paths: string[] }>;
  cases: { repo: string; query: string; mustCite?: string[]; mustShow?: string[]; mustAbstain?: boolean }[];
};
const corpora = new Map<string, Record<string, string>>();
for (const [name, { revision, paths }] of Object.entries(protocol.repositories)) {
  const repo = name === "express-source" ? values.express : values.vscode;
  corpora.set(name, Object.fromEntries(paths.map(path => [
    path, execFileSync("git", ["-C", repo, "show", `${revision}:${path}`], { encoding: "utf8", maxBuffer: 256_000 }),
  ])));
}
const indexIds = join(root, "architecture-holdout-workspaces.json");
if (values.prepare) {
  const store = new Store(database);
  try {
    for (const [name, files] of corpora) {
      const folder = join(root, `holdout-${name}`);
      writeProject(folder, files);
      const project = openLiveProject(store, { paths: [folder], name });
      finishIntelligence(store, project.id);
    }
    writeFileSync(indexIds, JSON.stringify(Object.fromEntries(store.all("SELECT name,id FROM workspaces").map(row => [row.name, row.id]))));
  } finally { store.close(); }
} else {
  const ids = JSON.parse(readFileSync(indexIds, "utf8")) as Record<string, string>;
  const store = values["baseline-origin"] ? undefined : new Store(database);
  const origin = values["baseline-origin"] ? new URL(values["baseline-origin"]) : undefined;
  const compare = values["baseline-module"] ? (await import(new URL(`./${values["baseline-module"].replaceAll("\\", "/")}`, `file:///${root.replaceAll("\\", "/")}/`).href)).inspectIntelligence as typeof inspectIntelligence
    : inspectIntelligence;
  if (origin && (origin.protocol !== "http:" || origin.hostname !== "127.0.0.1")) throw new Error("Use a loopback baseline.");
  async function request(body: object, cookie?: string) {
    const response = await fetch(new URL("/api/workspace", origin || undefined), { method: "POST",
      headers: { "content-type": "application/json", origin: origin!.origin, ...(cookie ? { cookie } : {}) },
      body: JSON.stringify(body), signal: AbortSignal.timeout(20_000) });
    if (!response.ok) throw new Error(`Baseline request failed (${response.status}).`);
    return response;
  }
  try {
    const cookie = origin ? (await request({ action: "login", key: readFileSync(`${database}.key`, "utf8").trim() })).headers.get("set-cookie")?.split(";")[0] : undefined;
    const output = [];
    for (const item of protocol.cases) {
      const start = performance.now();
      const query = { operation: "investigate", query: item.query } as const;
      const response = store ? compare(store, ids[item.repo], query) :
        (await (await request({ action: "code-intelligence", workspace: ids[item.repo], query }, cookie)).json()).result as object;
      const inquiryMs = performance.now() - start;
      const text = JSON.stringify(response), evidence = new Set<string>();
      const collect = (value: unknown) => {
        if (Array.isArray(value)) for (const field of value) collect(field);
        else if (value && typeof value === "object") {
          const object = value as Record<string, unknown>;
          if (typeof object.path === "string" && typeof object.line === "number" && typeof object.blob === "string") evidence.add(object.path);
          for (const field of Object.values(object)) collect(field);
        }
      };
      collect(response);
      const abstained = text.includes('"status":"insufficient"') || text.includes('"noEvidence":');
      const words = item.query.toLowerCase().match(/[a-z][a-z0-9/-]{2,}/g) ?? [];
      const searchStart = performance.now();
      const lexical = Object.entries(corpora.get(item.repo)!).flatMap(([path, body]) => body.split("\n").map(line => ({
        path, line, score: words.reduce((sum, word) => sum + Number(line.toLowerCase().includes(word)), 0),
      }))).filter(line => line.score > 0).sort((a, b) => b.score - a.score).slice(0, 12);
      output.push({ ...item, inquiryMs, estimatedTokens: Math.ceil(text.length / 4),
        matchedCitations: item.mustCite?.filter(path => evidence.has(path)), matchedAnswer: item.mustShow?.filter(needle => text.includes(needle)), abstained,
        lexical: { ms: performance.now() - searchStart, estimatedTokens: Math.ceil(JSON.stringify(lexical).length / 4),
          matchedCitations: item.mustCite?.filter(path => lexical.some(line => line.path === path)),
          matchedAnswer: item.mustShow?.filter(needle => lexical.some(line => line.line.includes(needle))) } });
    }
    console.log(JSON.stringify({ protocol: protocol.protocol, mode: values["baseline-module"] ? "archived-source-baseline" : store ? "candidate" : "http-baseline", output }, null, 2));
  } finally { store?.close(); }
}
