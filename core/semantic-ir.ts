/**
 * Frontend-independent operational representation for research inquiries.
 *
 * A frontend (a compiler IR adapter or a source lowering) produces this shape. The IR interpreter
 * consumes it and emits the existing typed concept facts, so neither the contract format nor the concept
 * rules depend on one compiler's instruction names. Every operation keeps the original source position it
 * was lowered from and the native text it came from, so an unsupported construct remains visible.
 */
export type Site = { line: number; column: number };

export type Literal = undefined | null | boolean | number | string;
export type Operand = { kind: "ref"; id: string } | { kind: "literal"; value: Literal } | { kind: "empty" };

export type Operation =
  /** Formal parameter by position. */
  | { op: "param"; index: number }
  | { op: "this" }
  /** A fresh array holding the arguments from `from` onward (rest parameter). */
  | { op: "rest"; from: number }
  /** A fresh activation environment for `scope`, whose parent is `parent`. */
  | { op: "environment"; scope: string; parent: Operand }
  /** The environment the running closure captured. */
  | { op: "captured"; scope: string }
  /** The ancestor environment for `scope`, reached from `from`. */
  | { op: "resolve"; scope: string; from: Operand }
  /** Read or write one binding cell of a lexical environment. */
  | { op: "load"; env: Operand; scope: string; name: string }
  | { op: "store"; env: Operand; scope: string; name: string; value: Operand }
  /** Function-local temporary storage. */
  | { op: "slot" }
  | { op: "slotLoad"; slot: Operand }
  | { op: "slotStore"; slot: Operand; value: Operand }
  /** A closure over `fn` capturing `env`. */
  | { op: "closure"; fn: string; env: Operand }
  /** Read of a global binding that no lexical binding shadows. */
  | { op: "global"; name: string }
  | { op: "globalStore"; name: string; value: Operand }
  | { op: "allocate"; shape: "object" | "array" }
  | { op: "get"; object: Operand; key: Operand }
  | { op: "put"; object: Operand; key: Operand; value: Operand }
  | { op: "call"; callee: Operand; receiver: Operand; args: Operand[]; construct: boolean }
  /** The object a construct call receives as `this`, and the expression's final value. */
  | { op: "constructThis"; callee: Operand }
  | { op: "constructed"; created: Operand; result: Operand }
  | { op: "compare"; relation: "===" | "!==" | "==" | "!="; left: Operand; right: Operand }
  | { op: "not"; value: Operand }
  /** An operator that may invoke user code (valueOf, toString, getters) when an operand is an object. */
  | { op: "coerce"; what: string; inputs: Operand[] }
  | { op: "phi"; incoming: { value: Operand; block: string }[] }
  | { op: "unsupported"; what: string };

export type Terminator =
  | { op: "jump"; to: string }
  | { op: "branch"; test: Operand; then: string; else: string }
  | { op: "return"; value: Operand }
  | { op: "throw"; value: Operand }
  | { op: "unsupported"; what: string };

export interface Instruction { id?: string; operation: Operation; site?: Site; native: string }
export interface Block { id: string; body: Instruction[]; end: { terminator: Terminator; site?: Site; native: string } }
export interface IrFunction { id: string; name: string; parameters: string[]; site?: Site; blocks: Block[] }
export interface IrProgram {
  frontend: { name: string; version: string; options: readonly string[] };
  /** Binding names declared by each lexical scope. */
  scopes: Record<string, readonly string[]>;
  functions: IrFunction[];
  /** Module initialization function. */
  entry: string;
}

export const operationKinds = ["param", "this", "rest", "environment", "captured", "resolve", "load", "store", "slot",
  "slotLoad", "slotStore", "closure", "global", "globalStore", "allocate", "get", "put", "call", "constructThis",
  "constructed", "compare", "not", "coerce", "phi", "unsupported"] as const;

/** Structural validation: every reference resolves within its function and every jump target exists. */
export function validateProgram(program: IrProgram) {
  const problems: string[] = [];
  const functions = new Set(program.functions.map(fn => fn.id));
  if (!functions.has(program.entry)) problems.push("missing entry function");
  for (const fn of program.functions) {
    const blocks = new Set(fn.blocks.map(block => block.id));
    const defined = new Set(fn.blocks.flatMap(block => block.body.flatMap(item => item.id ? [item.id] : [])));
    const check = (operand: Operand) => { if (operand.kind === "ref" && !defined.has(operand.id)) problems.push(`${fn.id}: undefined ${operand.id}`); };
    for (const block of fn.blocks) {
      for (const { operation } of block.body) {
        for (const value of Object.values(operation)) {
          if (value && typeof value === "object" && "kind" in value) check(value as Operand);
        }
        if (operation.op === "call") operation.args.forEach(check);
        if (operation.op === "coerce") operation.inputs.forEach(check);
        if (operation.op === "phi") for (const item of operation.incoming) {
          check(item.value);
          if (!blocks.has(item.block)) problems.push(`${fn.id}: phi from unknown ${item.block}`);
        }
        if (operation.op === "closure" && !functions.has(operation.fn)) problems.push(`${fn.id}: unknown closure ${operation.fn}`);
        if ((operation.op === "load" || operation.op === "store") && !program.scopes[operation.scope]?.includes(operation.name))
          problems.push(`${fn.id}: unknown binding ${operation.scope}.${operation.name}`);
      }
      const end = block.end.terminator;
      for (const target of end.op === "jump" ? [end.to] : end.op === "branch" ? [end.then, end.else] : [])
        if (!blocks.has(target)) problems.push(`${fn.id}: jump to unknown ${target}`);
      if (end.op === "branch") check(end.test);
      if (end.op === "return" || end.op === "throw") check(end.value);
    }
  }
  return problems;
}
