import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import ts from "typescript";
import holdout from "./cognition-ir-transfer.json" with { type: "json" };

/**
 * Builds the blind label-review packet for a frozen holdout. It reads only the manifest and the hash-checked pinned
 * sources. It never reads analyzer output, so the packet cannot reveal a verdict. Output: Markdown packet and a blank
 * response form.
 *
 * `--blind` writes the answer-free variant instead: questions, sources, mutant diffs, assumptions and rubric only. It
 * omits the expected labels, conditions, rationales and anything derived from them, so the reviewer answers each
 * question independently and the answers are compared with the frozen labels only after the review is complete.
 */
const { values } = parseArgs({ options: { sources: { type: "string" }, out: { type: "string" }, blind: { type: "boolean" } } });
const blind = values.blind ?? false;
if (!values.sources || !values.out) throw new Error("Supply --sources and --out.");
const sha256 = (data: string | Buffer) => createHash("sha256").update(data).digest("hex");

// Licenses checked against each repository's declared license on 2026-12-07.
const licenses: Record<string, string> = { "emotion-js/emotion": "MIT", "graphql/graphql-js": "MIT", "thi-ng/umbrella": "Apache-2.0",
  "vercel/swr": "MIT", "alexreardon/memoize-one": "MIT", "sindresorhus/memoize": "MIT", "dcastil/tailwind-merge": "MIT", "toss/es-toolkit": "MIT" };
// Rationale as frozen in the manifest, with sentences that predict analyzer behaviour removed so the reviewer judges semantics only.
const rationale = (note: string | undefined) => (note ?? "").split(/(?<=\.)\s+/)
  .filter(sentence => !/abstain|acquired contract|missed answerable|correct complete/i.test(sentence)).join(" ");
const expected: Record<string, string> = {
  supported: "Yes. On every normally completing path, a hit returns the value stored under the queried key, and a miss stores the produced value under that key in the same cache and returns it.",
  conditional: "Yes, but only under a stated argument condition. Without that condition the property is not guaranteed.",
  "not-supported": "No, or not guaranteed. At least one normally completing path violates the property, or the property depends on behaviour the code does not control.",
};
const conditions: Record<string, string> = { "thing-memoize1": "Holds only when the `cache` argument is omitted, so the default `new Map()` is used." };
const strong: Record<string, string> = { "emotion-weak-conditional-store": "Expected to be demonstrably violated, not merely unestablished: on a miss whose result is falsy, the result is returned without being stored." };

function excerpt(text: string, entry: string) {
  const lines = text.split("\n");
  if (text.length <= 5_000) return { from: 1, to: lines.length, body: text.trimEnd() };
  const file = ts.createSourceFile("input.ts", text, ts.ScriptTarget.Latest, true);
  const named = (node: ts.Node) => (ts.isFunctionDeclaration(node) || ts.isTypeAliasDeclaration(node)) && node.name ? [node.name.text]
    : ts.isVariableStatement(node) ? node.declarationList.declarations.flatMap(item => ts.isIdentifier(item.name) ? [item.name.text] : []) : [];
  const top = file.statements.map(node => ({ node, names: named(node) }));
  const main = top.find(item => item.names.includes(entry) || (ts.isFunctionDeclaration(item.node) && item.node.name?.text === entry))!;
  const used = new Set<ts.Node>([main.node]);
  for (let changed = true; changed;) {
    changed = false;
    const body = [...used].map(node => node.getText(file)).join("\n");
    for (const item of top) if (!used.has(item.node) && item.names.some(name => new RegExp(`\\b${name}\\b`).test(body))) { used.add(item.node); changed = true; }
  }
  const imports = file.statements.filter(ts.isImportDeclaration);
  const ranges = [...imports, ...top.filter(item => used.has(item.node)).map(item => item.node)]
    .map(node => [file.getLineAndCharacterOfPosition(node.getStart(file, true)).line + 1, file.getLineAndCharacterOfPosition(node.end).line + 1]);
  const body = ranges.map(([from, to]) => `// lines ${from}-${to}\n${lines.slice(from - 1, to).join("\n")}`).join("\n\n");
  return { from: ranges[0][0], to: ranges.at(-1)![1], body, partial: true };
}

const sources = new Map<string, string>();
for (const item of holdout.cases) {
  const bytes = readFileSync(join(values.sources, item.file));
  if (sha256(bytes) !== item.sha256) throw new Error(`Changed frozen source for ${item.id}.`);
  sources.set(item.id, bytes.toString("utf8"));
}

const out: string[] = [];
const intro = blind ? [`# Independent review: \`${holdout.experiment}\``, "",
  "Please answer the question below for each of the 17 cases, using only the JavaScript and TypeScript semantics of the pinned",
  "source. The packet contains no expected answers, author notes or analyzer output. Please do not open `eval/cognition-ir-transfer.json`,",
  "`eval/research/`, `EVALUATION.md` or any file under `docs/` before you return the form."]
  : [`# Blind label review: \`${holdout.experiment}\``, "",
  "Please decide whether each expected conclusion below is correct. Judge only the JavaScript and TypeScript semantics of the pinned",
  "source. This packet deliberately contains no analyzer output, scores or verdicts. Please do not look at",
  "`eval/research/checkpoint-4/`, `EVALUATION.md` or `docs/compiler-perception.md` before you return the form."];
out.push(...intro, "",
  "## Question", "", `> ${holdout.question}`, "",
  "## Assumptions", "",
  "- Standard built-ins (`Map`, `WeakMap`, `Object`, `Function.prototype`) are the unmodified ECMAScript built-ins, unless the code itself shadows or replaces them.",
  "- Only normally completing calls count. A path that throws is outside the question; a path that returns is inside it.",
  "- Callbacks and caller-supplied values are arbitrary. Anything a caller can supply or replace is not under the code's control.",
  "- \"The same cache\" means the same collection instance that a later call to the same memoized function would consult.",
  "- Mutants are applied as exact text replacements on the pinned file. Ignore TypeScript type errors; judge the emitted JavaScript.", "",
  ...(blind ? [
  "## Answers", "",
  "For each case, record exactly one answer:", "",
  "- **yes**: the property holds on every normally completing path, for every argument and every earlier call history.",
  "- **conditional**: it holds only under a condition on the arguments or the call history. State the narrowest such condition.",
  "- **no**: give a concrete counterexample (arguments, call order, and which hit or miss returns or stores what), and say whether the",
  "  property is *violated* by that path or only *not guaranteed* because it depends on code outside the excerpt or caller behaviour.",
  "- **ambiguous**: the question or assumptions admit more than one reading. Say which reading changes the answer, and answer under each.", "",
  "Please also give a confidence (high, medium or low). Judge each mutant on its own text, not by comparison with its base case.",
  "Fill in `independent-review-form.csv` and return it.", ""] : [
  "## Possible expected conclusions", "",
  ...Object.entries(expected).map(([label, text]) => `- **${label}**: ${text}`), "",
  "## How to grade each label", "",
  "For each case, record one of:", "",
  "- **agree**: the expected conclusion is right under the assumptions.",
  "- **disagree**: give the label you believe is right and a concrete path (inputs, call order) that shows it.",
  "- **ambiguous**: the question or assumptions admit both readings; say which reading changes the answer.", "",
  "Where you agree, please note any stated condition that is too broad or too narrow. Fill in `review-form.csv` and return it.", ""]));

const index = (id: string) => holdout.cases.findIndex(item => item.id === id);
let number = 0;
for (const item of holdout.cases) {
  number += 1;
  const text = sources.get(item.id)!;
  const part = excerpt(text, item.entry);
  const url = `https://github.com/${item.repository}/blob/${item.commit}/${item.path}`;
  out.push(blind ? `## Case ${number}: ${item.repository}` : `## ${number}. \`${item.id}\``, "",
    `- Source: [${item.repository} \`${item.path}\`](${url}) at \`${item.commit}\` (${licenses[item.repository]}), SHA-256 \`${item.sha256}\``,
    `- Entry: \`${item.entry}\``,
    ...(blind ? [] : [`- Expected conclusion: **${item.label}**. ${conditions[item.id] ?? ""}`.trimEnd(),
      `- Author's rationale: ${rationale(item.note) || "none recorded"}`]), "",
    part.partial ? `Excerpt: imports and the top-level declarations the entry uses (full file at the link).` : "Full file:", "",
    "```ts", part.body, "```", "");
}
for (const mutant of holdout.mutants) {
  number += 1;
  const base = holdout.cases[index(mutant.base)];
  const original = sources.get(base.id)!;
  if (original.split(mutant.replace[0]).length !== 2) throw new Error(`Mutant anchor for ${mutant.id} is not unique.`);
  const offset = original.indexOf(mutant.replace[0]);
  const line = original.slice(0, offset).split("\n").length;
  const mutated = original.replace(mutant.replace[0], mutant.replace[1]);
  const lines = mutated.split("\n"), added = mutant.replace[1].split("\n").length;
  const context = lines.slice(Math.max(0, line - 4), line - 1 + added + 3);
  out.push(blind ? `## Case ${number}: variant of case ${index(mutant.base) + 1}` : `## ${number}. \`${mutant.id}\` (mutant of case ${index(mutant.base) + 1})`, "",
    `- Change at line ${line} of \`${base.path}\`:`, "", "```diff",
    ...mutant.replace[0].split("\n").map(row => `- ${row}`), ...mutant.replace[1].split("\n").map(row => `+ ${row}`), "```", "",
    ...(blind ? [`- Entry: \`${base.entry}\``] : [`- Expected conclusion: **${mutant.label}**.`, ...(strong[mutant.id] ? [`- ${strong[mutant.id]}`] : []),
      `- Author's rationale: ${rationale("note" in mutant ? mutant.note : undefined) || "none recorded"}`]), "",
    "Mutated region:", "", "```ts", ...context, "```", "");
}
out.push("## Licences", "", "Excerpts are quoted for review under their repositories' licences, linked above. The thi-ng/umbrella excerpt is",
  "Apache-2.0, Copyright Karsten Schmidt; the others are MIT, copyright their respective authors.", "");
const packet = out.join("\n");
const all = [...holdout.cases, ...holdout.mutants];
const form = blind
  ? ["case,answer (yes|conditional|no|ambiguous),condition (if conditional),violated or not guaranteed (if no),counterexample or reasoning,confidence (high|medium|low)",
    ...all.map((_, i) => `${i + 1},,,,,`)].join("\n") + "\n"
  : ["number,id,expected,decision (agree|disagree|ambiguous),proposed label,condition comment,reason or counterexample",
    ...all.map((item, i) => `${i + 1},${item.id},${item.label},,,,`)].join("\n") + "\n";
const prefix = blind ? "independent-review" : "review";
writeFileSync(join(values.out, `${prefix}-packet.md`), packet);
writeFileSync(join(values.out, `${prefix}-form.csv`), form);
console.log(JSON.stringify({ packet: sha256(packet), form: sha256(form), cases: number }));
