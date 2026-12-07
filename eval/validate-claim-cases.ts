import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import ts from "typescript";
import type { IrFunction, IrProgram } from "../core/semantic-ir.ts";
import { hermesFrontend } from "./frontends/hermes-ir.ts";

/**
 * Structural validation of a claims manifest, independent of the analyzer under evaluation.
 * Nothing is executed: TypeScript parses each file and the pinned Hermes compiler only compiles it.
 *
 * Checks per case:
 *   syntax       TypeScript reports no syntax diagnostics, and Hermes compiles the file.
 *   entry/target The entry function exists; the target closure or method is created by it.
 *   applicable   Reuse claims: the target performs a keyed lookup (has/get) and calls something that is not a
 *                method of the cache (a producer). Binding claims: the binding exists in a scope the target can reach.
 *   completion   Whether a return terminator is reachable in the target's CFG, ignoring branch conditions. This is
 *                necessary, not sufficient, for normal completion. It must be absent exactly for vacuous labels.
 *   distinct     No two case sources are identical after whitespace normalization.
 */
const { values } = parseArgs({ options: { hermes: { type: "string" }, manifest: { type: "string" } } });
if (!values.hermes) throw new Error("Supply --hermes.");
const manifestPath = values.manifest ?? new URL("./cognition-claims-1.json", import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1");
const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
const root = join(manifestPath, "..", "..", manifest.directory);
const sha256 = (data: string) => createHash("sha256").update(data.replaceAll("\r\n", "\n")).digest("hex");

function reachableReturn(fn: IrFunction) {
  const blocks = new Map(fn.blocks.map(block => [block.id, block]));
  const seen = new Set<string>(), work = [fn.blocks[0].id];
  while (work.length) {
    const id = work.pop()!;
    if (seen.has(id)) continue;
    seen.add(id);
    const end = blocks.get(id)!.end.terminator;
    if (end.op === "return") return true;
    if (end.op === "jump") work.push(end.to);
    if (end.op === "branch") work.push(end.then, end.else);
  }
  return false;
}
const created = (program: IrProgram, parent: IrFunction) => parent.blocks.flatMap(block => block.body.flatMap(item =>
  item.operation.op === "closure" ? [program.functions.find(fn => fn.id === (item.operation as { fn: string }).fn)!] : []));

const rows = [];
const normalized = new Map<string, string>();
for (const item of manifest.cases) {
  const file = join(root, `${item.id}.js`);
  const text = readFileSync(file, "utf8");
  const problems: string[] = [];
  const parsed = ts.transpileModule(text, { reportDiagnostics: true, fileName: "case.js", compilerOptions: { allowJs: true } });
  if (parsed.diagnostics?.length) problems.push(`syntax: ${parsed.diagnostics.map(d => ts.flattenDiagnosticMessageText(d.messageText, " ")).join("; ")}`);
  const key = text.replace(/\s+/g, " ").trim();
  if (normalized.has(key)) problems.push(`identical to ${normalized.get(key)}`);
  normalized.set(key, item.id);
  let program: IrProgram | undefined;
  try { program = hermesFrontend(text, "case.js", values.hermes).program; } catch (error) { problems.push(`compile: ${(error as Error).message.slice(0, 200)}`); }
  let completion: boolean | undefined;
  if (program) {
    const entry = program.functions.find(fn => fn.name === item.entry);
    if (!entry) problems.push("entry not found");
    const [kind, member] = String(item.target).split(".");
    const target = !entry ? undefined : kind === "entry" ? entry : member
      ? created(program, entry).find(fn => fn.name === member) : created(program, entry).find(fn => fn.name !== "");
    if (entry && !target) problems.push(`target ${item.target} not created by the entry`);
    if (target) {
      completion = reachableReturn(target);
      const vacuous = item.label === "vacuous";
      if (vacuous === completion) problems.push(vacuous ? "label is vacuous but a return is reachable" : "no reachable return for a non-vacuous label");
      const calls = target.blocks.flatMap(block => block.body).filter(entry => entry.operation.op === "call");
      const methods = new Set(target.blocks.flatMap(block => block.body).flatMap(entry =>
        entry.operation.op === "get" && entry.operation.key.kind === "literal" && entry.id ? [[entry.id, String(entry.operation.key.value)] as const] : []).map(([id, name]) => `${id}:${name}`));
      const names = [...methods].map(value => value.split(":").slice(1).join(":"));
      if (item.family === "stored-value-reuse") {
        if (!names.some(name => name === "has" || name === "get")) problems.push("no keyed lookup in the target");
        const methodIds = new Set([...methods].map(value => value.split(":")[0]));
        // A spread call lowers to HermesBuiltin.apply, which the adapter keeps as an unsupported operation.
        const applied = target.blocks.flatMap(block => block.body).some(entry => entry.operation.op === "unsupported" && entry.native.includes("HermesBuiltin.apply"));
        if (!applied && !calls.some(call => call.operation.op === "call" && (call.operation.callee.kind !== "ref" || !methodIds.has(call.operation.callee.id)) && !call.operation.construct))
          problems.push("no producer call in the target");
      }
      if (item.family === "binding-postcondition" && !Object.values(program.scopes).some(names => names.includes(item.binding)))
        problems.push(`binding ${item.binding} not declared`);
    }
  }
  rows.push({ id: item.id, sha256: sha256(text), compiled: Boolean(program), reachableReturn: completion, problems });
}
const report = { kind: "case-validation", manifestSha256: sha256(readFileSync(manifestPath, "utf8")), cases: rows,
  valid: rows.every(row => !row.problems.length) };
console.log(JSON.stringify(report, null, 2));
if (!report.valid) process.exitCode = 1;
