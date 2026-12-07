import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

// Frozen before Analyzer 5 implementation. Source authorship is independent. The rubric is authored here.
const corpus = [
  { repo: "flru", revision: "35d9a9aa9d29a6c6a2fb7948be04c1f6dddc3baf", path: "src/index.js", symbol: "default", questions: [
    ["property", "Does set replace a present key in the current generation?", "curr[key] = value", true],
    ["calls", "Can a lookup promote a key from the previous generation?", "keep", true],
    ["mechanism", "Do all tracked mutations require one caller input to be truthy?", "", false],
    ["throws", "Does this cache factory explicitly throw?", "", false],
  ] },
  { repo: "p-memoize", revision: "2822ff68ddecfef0abbddb8b52295f6d2f012fa4", path: "index.ts", symbol: "pMemoizeClear", questions: [
    ["throws", "Can clearing throw explicitly?", "throw new TypeError", true],
    ["property", "Can clearing mutate the shared generation?", "shared.generation++", true],
    ["calls", "Does clearing delegate to cache.clear?", "cache.clear", true],
    ["mechanism", "Can the analyzer establish a truthiness guard over the external cache implementation?", "", false],
  ] },
] as const;

const directory = process.argv[2];
if (!directory) throw new Error("Supply a directory containing the two upstream bare Git repositories.");
for (const engine of process.argv.slice(3).length ? process.argv.slice(3) : [process.cwd()]) {
  const { coldWorkspace } = await import(pathToFileURL(resolve(engine, "eval/cold-start.ts")).href) as typeof import("./cold-start.ts");
  const rows = [];
  for (const item of corpus) {
    const bytes = execFileSync("git", ["--git-dir", join(directory, item.repo + ".git"), "show", `${item.revision}:${item.path}`]);
    const hash = createHash("sha256").update(bytes).digest("hex"), lines = bytes.toString("utf8").split(/\r?\n/);
    const workspace = coldWorkspace({ [item.path]: bytes.toString("utf8") });
    try {
      const version = workspace.store.get("SELECT analyzer FROM intel_files WHERE workspace_id=? AND path=?", workspace.workspace, item.path)?.analyzer;
      const from = `${item.path}#${item.symbol}`;
      const exists = workspace.store.get("SELECT 1 FROM intel_symbols WHERE workspace_id=? AND path=? AND name=?", workspace.workspace, item.path, item.symbol);
      const query = (input: object) => exists ? workspace.ask(input as Parameters<typeof workspace.ask>[0]) : {};
      const detail = query({ operation: "symbol", id: from });
      const report = Number(version) >= 4 ? query({ operation: "effects", from }) : {};
      type Citation = { path: string; line: number; blob: string };
      type Entry = { source: Citation; type?: string; kind?: string; detail?: string };
      const usable = (source: Citation, needle: string) => source?.path === item.path && source.blob === hash && !!needle && !!lines[source.line - 1]?.includes(needle);
      for (const [kind, question, needle, expected] of item.questions) {
        const facts = (detail.behaviour ?? []) as Entry[];
        const edges = [...((detail.callees ?? []) as Entry[]), ...((detail.unresolved ?? []) as Entry[])];
        const effects = ((report.effects ?? []) as Entry[]);
        const claims = kind === "throws" ? facts.filter(f => f.type === "throw" || /\bthrow|throws\b/.test(f.detail ?? "")) :
          kind === "calls" ? edges.filter(e => e.detail?.includes(needle)) :
          kind === "property" ? effects.filter(e => e.kind === "property-write" && lines[e.source.line - 1]?.includes(needle)) : [];
        const claim = claims.length > 0 || (kind === "mechanism" && Boolean((report.mechanism as { recognized?: boolean } | undefined)?.recognized));
        const cited = claims.some(c => usable(c.source, needle));
        rows.push({ analyzer: version, repo: item.repo, question, result: claim ? expected && cited ? "correct" : "unsupported" : expected ? "missed" : "appropriate abstention", cited, symbolFound: Boolean(exists) });
      }
    } finally { workspace.dispose(); }
  }
  console.log(JSON.stringify({ engine, rows }));
}
