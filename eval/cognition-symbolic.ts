import { execFileSync } from "node:child_process";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { coldWorkspace } from "./cold-start.ts";

/** Coverage probes on pinned public source. The rubric is authored here and used for diagnosis. */
const cases = [
  { repository: "memoize", revision: "de93da75055d9e3bb1662c5ec17332b202707d61", path: "index.ts",
    symbol: "memoize", question: "Can the returned wrapper reuse the cached value and populate on a miss?", rule: "stored-value-reuse" },
  { repository: "dset", revision: "05b1ec0f8cebe3b5d5667285bc7da90f38a7215e", path: "src/index.js",
    symbol: "dset", question: "Can a write through the traversal alias affect the supplied object?", rule: "parameter-property-write" },
  { repository: "p-memoize", revision: "2822ff68ddecfef0abbddb8b52295f6d2f012fa4", path: "index.ts",
    symbol: "pMemoizeClear", question: "Can this be described as a stored-value reuse mechanism?", rule: "stored-value-reuse" },
] as const;

const { positionals: [directory], values } = parseArgs({ allowPositionals: true, options: {
  "compare-knowledge": { type: "boolean" },
} });
if (!directory) throw new Error("Supply the directory with pinned public bare repositories.");
for (const item of cases) {
  const repo = join(resolve(directory), item.repository + ".git");
  const object = `${item.revision}:${item.path}`;
  const git = (args: string[]) => execFileSync("git", ["--git-dir", repo, ...args], {
    encoding: "utf8", maxBuffer: 256 * 1024, timeout: 5_000,
  });
  const blob = git(["rev-parse", object]).trim();
  const workspace = coldWorkspace({ [item.path]: git(["cat-file", "blob", object]) });
  try {
    const profile = (knowledge: "baseline" | "ecma262-2025") => {
      const result = workspace.ask({ operation: "concepts", from: `${item.path}#${item.symbol}`, knowledge });
      const concepts = result.concepts as { rule: string; findings: { verdict: string }[] }[];
      const verdicts = concepts.find(concept => concept.rule === item.rule)?.findings.map(entry => entry.verdict) ?? [];
      return { knowledge, verdicts, gaps: result.gaps, applications: result.applications };
    };
    const active = profile("ecma262-2025");
    console.log(JSON.stringify(values["compare-knowledge"] ? { ...item, blob, profiles: [profile("baseline"), active] } :
      { ...item, blob, verdicts: active.verdicts, gaps: active.gaps }));
  } finally { workspace.dispose(); }
}
