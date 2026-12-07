import ts from "typescript";
import type { Location } from "./conceptual-facts.ts";

export type CallableBody = ts.FunctionDeclaration | ts.FunctionExpression | ts.ArrowFunction;

export type ScenarioValue = undefined | null | boolean | number | string | { kind: "unknown" } |
  { kind: "object"; fields?: Readonly<Record<string, ScenarioValue>> } |
  { kind: "callback"; effect?: "no-modeled-effects" | "throws" };

/** A research query about one factory activation and, optionally, one invocation of its result. */
export interface CallableScenario {
  context: string;
  arguments: readonly ScenarioValue[];
  invoke?: { arguments: readonly ScenarioValue[]; history: "fresh" | "prior-calls" };
}

export type CallableEvent = {
  stage: "identified" | "body" | "argument" | "default" | "property" | "binding" | "parameter-binding" | "closure" | "capture" |
    "capture-link" | "invoke" | "operation" | "receiver" | "callback" | "branch" | "return" | "throw";
  source: Location;
  frame: string;
  detail?: string;
  identity?: string;
  declaration?: Location;
};

export function namedCallables(file: ts.SourceFile, name: string): CallableBody[] {
  const found: CallableBody[] = [];
  for (const node of file.statements) {
    if (ts.isFunctionDeclaration(node) && node.body && node.name?.text === name) found.push(node);
    if (ts.isVariableStatement(node) && node.declarationList.flags & ts.NodeFlags.Const) {
      for (const declaration of node.declarationList.declarations) {
        const init = declaration.initializer;
        if (ts.isIdentifier(declaration.name) && declaration.name.text === name && init &&
            (ts.isArrowFunction(init) || ts.isFunctionExpression(init))) found.push(init);
      }
    }
  }
  return found;
}

export function synchronous(body: CallableBody) {
  return !!body.body && !("asteriskToken" in body && body.asteriskToken) &&
    !body.modifiers?.some(modifier => modifier.kind === ts.SyntaxKind.AsyncKeyword) && body.parameters.length <= 8;
}
