import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { SourceMap } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import ts from "typescript";
import type { Block, Instruction, IrFunction, IrProgram, Operand, Operation, Site, Terminator } from "../../core/semantic-ir.ts";

/**
 * Experimental adapter from the Hermes compiler's textual IR dump (`-dump-ir -dump-source-location=both`)
 * to the frontend-independent representation. Hermes provides no structured IR export, so this parser is
 * tied to the pinned compiler version. Instructions it does not recognize become explicit `unsupported`
 * operations, never silent no-ops. Operand layouts follow doc/IR.md at facebook/hermes 06df7c8c.
 */
export const hermesPin = { package: "hermes-compiler", version: "250829098.0.19",
  tarballSha256: "839af099f0926b5ebbd738ba54764a3f40e35dfc3aac91babf56f8eb7c69280e",
  irDocumentation: "https://github.com/facebook/hermes/blob/06df7c8c1573fea707cc401a452896c5a299ef7b/doc/IR.md" };

type Token = { text: string; value: string; type?: string };

function operands(text: string): Token[] {
  const parts: string[] = [];
  let current = "", quoted = false;
  for (let index = 0; index < text.length; index++) {
    const char = text[index];
    if (quoted && char === "\\") { current += char + text[++index]; continue; }
    if (char === "\"") quoted = !quoted;
    if (!quoted && char === "," && text[index + 1] === " ") { parts.push(current); current = ""; index++; continue; }
    current += char;
  }
  if (current.trim()) parts.push(current);
  return parts.map(part => {
    const trimmed = part.trim();
    const typed = /^(.*): ([^:"]+)$/.exec(trimmed);
    return typed ? { text: trimmed, value: typed[1], type: typed[2] } : { text: trimmed, value: trimmed };
  });
}

function literal(token: Token): Operand | undefined {
  const value = token.value;
  if (/^%\d+$/.test(value)) return { kind: "ref", id: value };
  if (value === "empty") return { kind: "empty" };
  if (value === "undefined") return { kind: "literal", value: undefined };
  if (value === "null") return { kind: "literal", value: null };
  if (value === "true" || value === "false") return { kind: "literal", value: value === "true" };
  if (token.type === "string" && value.startsWith("\"")) {
    try { return { kind: "literal", value: JSON.parse(value) as string }; } catch { return { kind: "literal", value: value.slice(1, -1) }; }
  }
  if (token.type === "number" && /^-?[\d.e+-]+$|^NaN$|^-?Infinity$/.test(value)) return { kind: "literal", value: Number(value) };
  return undefined;
}

const scopeName = (token: Token) => token.value.replace(/^%/, "");
const variable = (token: Token) => {
  const match = /^\[%(VS\d+)\.(.+)\]$/.exec(token.value);
  return match ? { scope: match[1], name: match[2] } : undefined;
};
const displayName = (raw: string) => raw.replace(/^"|"$/g, "").replace(/ \d+#$/, "").trim();

export interface HermesParse { program: IrProgram; counts: Record<string, number>; unsupported: { native: string; site?: Site }[];
  unmappedLocations: number }

/** Parse one textual dump. `map` translates generated positions back to the original source. */
export function parseHermesIr(text: string, file: string, map?: SourceMap, flags: readonly string[] = []): HermesParse {
  const scopes: Record<string, string[]> = {};
  const functions: IrFunction[] = [];
  const counts: Record<string, number> = {};
  const unsupported: HermesParse["unsupported"] = [];
  let unmappedLocations = 0;
  let fn: IrFunction | undefined, block: Block | undefined, pending: Instruction[] = [], site: Site | undefined;
  // A position the source map cannot place in the original file gets no site, so it can never be cited as original source.
  const position = (line: number, column: number): Site | undefined => {
    if (!map) return { line, column };
    const entry = map.findEntry(line - 1, column - 1) as { originalLine?: number; originalColumn?: number };
    if (entry.originalLine === undefined) { unmappedLocations++; return undefined; }
    return { line: entry.originalLine + 1, column: (entry.originalColumn ?? 0) + 1 };
  };
  const location = new RegExp(`^; ${file.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}:(\\d+):(\\d+)`);
  const close = (end: Block["end"]) => { if (block) { block.body = pending; block.end = end; fn!.blocks.push(block); } block = undefined; pending = []; };
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trimEnd();
    let match: RegExpExecArray | null;
    if ((match = /^scope %(VS\d+) \[(.*)\]$/.exec(line))) {
      scopes[match[1]] = match[2] ? match[2].split(", ").map(item => item.replace(/: [^:]+$/, "")) : [];
    } else if ((match = /^((?:async |generator )*(?:function|arrow|method|constructor)) ("[^"]*"|[^ (]+)\((.*?)\)(?::.*)?$/.exec(line))) {
      const [, kind, rawName, parameterList] = match;
      match = [line, rawName, parameterList] as unknown as RegExpExecArray;
      if (/async|generator/.test(kind)) unsupported.push({ native: `${kind} ${rawName}` });
      fn = { id: match[1], name: displayName(match[1]), parameters: match[2] ? match[2].split(", ").map(item => item.replace(/: [^:]+$/, "")) : [], blocks: [] };
    } else if ((match = /^source location: \[[^:]+:(\d+):(\d+) /.exec(line)) && fn) {
      fn.site = position(Number(match[1]), Number(match[2]));
    } else if ((match = /^%(BB\d+):$/.exec(line))) {
      block = { id: match[1], body: [], end: { terminator: { op: "unsupported", what: "missing terminator" }, native: "" } };
      pending = [];
    } else if ((match = location.exec(line))) {
      site = position(Number(match[1]), Number(match[2]));
    } else if (line === "function_end") {
      if (fn) functions.push(fn);
      fn = undefined;
    } else if ((match = /^\s+(?:(%\d+) = )?([A-Za-z]+Inst)(?: \(:[^)]*\))?\s*(.*)$/.exec(line)) && fn && block) {
      const [, id, name, rest] = match;
      counts[name] = (counts[name] ?? 0) + 1;
      const translated = translate(name, operands(rest), fn, id);
      if ("terminator" in translated) {
        for (const item of translated.prefix ?? []) pending.push({ ...item, site });
        if (translated.terminator.op === "unsupported") unsupported.push({ native: line.trim(), site });
        close({ terminator: translated.terminator, site, native: line.trim() });
      } else {
        const result = translated.result ?? translated.operations.length - 1;
        for (const [index, operation] of translated.operations.entries()) {
          if (operation.op === "unsupported") unsupported.push({ native: line.trim(), site });
          pending.push({ ...(index === result && id ? { id } : {}), operation, site, native: line.trim() });
        }
      }
      site = undefined;
    }
  }
  return { program: { frontend: { name: "hermes-ir-text", version: hermesPin.version, options: flags }, scopes, functions, entry: "global" },
    counts, unsupported, unmappedLocations };
}

function translate(name: string, args: Token[], fn: IrFunction, id: string | undefined):
    { operations: Operation[]; result?: number } | { terminator: Terminator; prefix?: Instruction[] } {
  const value = (index: number): Operand => literal(args[index] ?? { text: "", value: "undefined" }) ?? { kind: "empty" };
  const isGlobal = (index: number) => args[index]?.value === "globalObject";
  const key = (index: number): Operand => value(index);
  const op = (...operations: Operation[]) => ({ operations });
  const unsupported = (what: string) => op({ op: "unsupported", what });
  switch (name) {
    case "LoadParamInst": {
      const param = args[0].value.replace(/^%/, "");
      if (param === "<this>") return op({ op: "this" });
      const index = fn.parameters.indexOf(param);
      return index < 0 ? unsupported(`parameter ${param}`) : op({ op: "param", index });
    }
    case "CreateScopeInst": return op({ op: "environment", scope: scopeName(args[0]), parent: value(1) });
    case "GetParentScopeInst": return op({ op: "captured", scope: scopeName(args[0]) });
    case "ResolveScopeInst": return op({ op: "resolve", scope: scopeName(args[0]), from: value(2) });
    case "LoadFrameInst": { const v = variable(args[1]); return v ? op({ op: "load", env: value(0), ...v }) : unsupported("frame operand"); }
    case "StoreFrameInst": { const v = variable(args[2]); return v ? op({ op: "store", env: value(0), value: value(1), ...v }) : unsupported("frame operand"); }
    case "AllocStackInst": return op({ op: "slot" });
    case "LoadStackInst": return op({ op: "slotLoad", slot: value(0) });
    case "StoreStackInst": return op({ op: "slotStore", value: value(0), slot: value(1) });
    case "CreateFunctionInst": return op({ op: "closure", env: value(0), fn: args[2].value.replace(/^%/, "").replace(/\(\)$/, "") });
    case "TryLoadGlobalPropertyInst": return op({ op: "global", name: String((value(1) as { value?: unknown }).value) });
    case "LoadPropertyInst": {
      const k = key(1);
      if (isGlobal(0) && k.kind === "literal") return op({ op: "global", name: String(k.value) });
      return op({ op: "get", object: value(0), key: k });
    }
    case "StorePropertyStrictInst": case "StorePropertyLooseInst": case "StoreOwnPropertyInst": case "StoreNewOwnPropertyInst": {
      const k = key(2);
      if (isGlobal(1) && k.kind === "literal") return op({ op: "globalStore", name: String(k.value), value: value(0) });
      return op({ op: "put", object: value(1), key: k, value: value(0) });
    }
    case "DefineOwnPropertyInst": case "DefineNewOwnPropertyInst": return op({ op: "put", object: value(1), key: key(2), value: value(0) });
    case "DeclareGlobalVarInst": return op();
    case "AllocObjectLiteralInst": {
      const operations: Operation[] = [];
      for (let index = 1; index + 1 < args.length; index += 2)
        operations.push({ op: "put", object: { kind: "ref", id: id ?? "%?" }, key: value(index), value: value(index + 1) });
      return { operations: [{ op: "allocate", shape: "object" }, ...operations], result: 0 };
    }
    case "AllocArrayInst": return args.length > 1 && args.slice(1).some(arg => /^%\d+$/.test(arg.value)) ?
      unsupported("array literal with computed elements") : op({ op: "allocate", shape: "array" });
    case "CreateRegExpInst": return op({ op: "allocate", shape: "object" });
    case "CreateArgumentsStrictInst": return op({ op: "rest", from: 0 });
    case "CreateArgumentsLooseInst": return unsupported("mapped arguments object");
    case "CallInst": return op({ op: "call", callee: value(0), receiver: value(5), args: args.slice(6).map((_, index) => value(index + 6)),
      construct: !(args[4]?.value === "undefined") });
    case "CallBuiltinInst": {
      const builtin = /^\[(.+)\]$/.exec(args[0].value)?.[1];
      if (builtin === "HermesBuiltin.copyRestArgs") {
        const from = value(6);
        return op({ op: "rest", from: from.kind === "literal" && typeof from.value === "number" ? from.value : 0 });
      }
      return unsupported(`builtin ${builtin}`);
    }
    case "CreateThisInst": return op({ op: "constructThis", callee: value(0) });
    case "GetConstructedObjectInst": return op({ op: "constructed", created: value(0), result: value(1) });
    case "BinaryStrictlyEqualInst": return op({ op: "compare", relation: "===", left: value(0), right: value(1) });
    case "BinaryStrictlyNotEqualInst": return op({ op: "compare", relation: "!==", left: value(0), right: value(1) });
    case "BinaryEqualInst": return op({ op: "compare", relation: "==", left: value(0), right: value(1) });
    case "BinaryNotEqualInst": return op({ op: "compare", relation: "!=", left: value(0), right: value(1) });
    case "UnaryBangInst": return op({ op: "not", value: value(0) });
    case "TypeOfInst": case "TypeOfIsInst": return op({ op: "coerce", what: "typeof", inputs: [value(0)] });
    case "GetNewTargetInst": return op({ op: "coerce", what: "typeof", inputs: [] });
    case "PhiInst": {
      const incoming = [];
      for (let index = 0; index + 1 < args.length; index += 2) incoming.push({ value: value(index), block: args[index + 1].value.replace(/^%/, "") });
      return op({ op: "phi", incoming });
    }
    case "ReturnInst": return { terminator: { op: "return", value: value(0) } };
    case "ThrowInst": return { terminator: { op: "throw", value: value(0) } };
    case "ThrowTypeErrorInst": return { terminator: { op: "throw", value: value(0) } };
    case "BranchInst": return { terminator: { op: "jump", to: args[0].value.replace(/^%/, "") } };
    case "CondBranchInst": return { terminator: { op: "branch", test: value(0), then: args[1].value.replace(/^%/, ""), else: args[2].value.replace(/^%/, "") } };
    case "UnreachableInst": return { terminator: { op: "unsupported", what: "unreachable" } };
    case "TryStartInst": return { terminator: { op: "unsupported", what: "try" } };
    case "SwitchInst": return { terminator: { op: "unsupported", what: "switch" } };
    case "BranchIfBuiltinInst": {
      // Optimizer fast path: whether the callee is the named built-in is unknown, so both successors stay feasible.
      const test = `%builtin-test-${args[0].value}-${args[2]?.value}`;
      return { prefix: [{ id: test, operation: { op: "coerce", what: `is ${args[0].value}`, inputs: [] }, native: args[0].text }],
        terminator: { op: "branch", test: { kind: "ref", id: test }, then: args[2].value.replace(/^%/, ""), else: args[3].value.replace(/^%/, "") } };
    }
    case "GetPNamesInst": case "GetNextPNameInst": return { terminator: { op: "unsupported", what: "for-in" } };
    default:
      if (/^(Binary|Unary|As|AddEmptyString|ToPropertyKey|F(Add|Sub|Mul|Div|Mod|Compare))/.test(name)) return op({ op: "coerce", what: name, inputs: args.map((_, index) => value(index)) });
      return unsupported(name);
  }
}

/** Compile-only frontend: TypeScript type erasure to CommonJS, then the trusted pinned Hermes compiler. */
export function hermesFrontend(text: string, fileName: string, hermes: string, optimize = false) {
  const emitted = ts.transpileModule(text, { fileName, compilerOptions: { target: ts.ScriptTarget.ES2022,
    module: ts.ModuleKind.CommonJS, sourceMap: true, inlineSources: false } });
  const js = emitted.outputText.replace(/\/\/# sourceMappingURL=.*\s*$/, "");
  const directory = mkdtempSync(join(tmpdir(), "sembrel-hermes-"));
  const started = performance.now();
  try {
    writeFileSync(join(directory, "input.js"), js);
    const flags = [optimize ? "-O" : "-O0", "-dump-ir", "-dump-source-location=both"];
    // Compile-only: the binary is pinned and trusted, receives fixed flags, a private scratch directory
    // and an empty environment. The analyzed program is never run.
    const dump = execFileSync(hermes, [...flags, "input.js"], { cwd: directory, encoding: "utf8", timeout: 20_000,
      maxBuffer: 8_000_000, env: { SystemRoot: process.env.SystemRoot ?? "" } as unknown as NodeJS.ProcessEnv, stdio: ["ignore", "pipe", "pipe"], windowsHide: true });
    const compileMs = performance.now() - started;
    const parsed = parseHermesIr(dump, "input.js", new SourceMap(JSON.parse(emitted.sourceMapText!)), flags);
    return { ...parsed, compileMs, dumpBytes: Buffer.byteLength(dump), js };
  } finally { rmSync(directory, { recursive: true, force: true }); }
}
