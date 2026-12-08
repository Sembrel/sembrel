import type { BehaviorSummary, Value } from "./behavior-summary.ts";
import { redactSource } from "./source-redaction.ts";

export const derivedDisclosure = "opaque-source-strings-1";
const stringIdentity = /^string:[a-f0-9]{64}$/;

/** Apply the same text policy as source excerpts to derived output. Hide content hashes
 * of string operands as well, since a caller can guess a literal and hash it. */
export function discloseDerived<T>(item: T): T {
  const identities = new Map<string, number>();
  const visit = (value: unknown): unknown => {
    if (typeof value === "string") {
      if (!stringIdentity.test(value)) return redactSource(value);
      if (!identities.has(value)) identities.set(value, identities.size + 1);
      return `opaque-string:${identities.get(value)}`;
    }
    if (Array.isArray(value)) return value.map(visit);
    if (value !== null && typeof value === "object")
      return Object.fromEntries(Object.entries(value).map(([key, field]) => [redactSource(key), visit(field)]));
    return value;
  };
  return visit(item) as T;
}

type OpaqueValue = { kind: "opaque-literal"; type: "string"; ref: number };
type Literal = Extract<Value, { literal: string | number | boolean | null }>;
type PublishedValue = Exclude<Value, Literal> | { literal: Exclude<Literal["literal"], string> } | OpaqueValue;
type MapValues<T> = { [K in keyof T]: T[K] extends Value ? PublishedValue : T[K] extends Value[] ? PublishedValue[] : T[K] };
type Path = BehaviorSummary["paths"][number];
export type DisclosedSummary = Omit<BehaviorSummary, "paths"> & {
  paths: (Omit<Path, "effects" | "exit"> & { effects: MapValues<Path["effects"][number]>[]; exit: MapValues<Path["exit"]> })[];
};

/** Keep string equality within one summary without publishing the value, its length,
 * or a guessable digest. This runs after transfer so it cannot alter path selection. */
export function discloseSummary(summary: BehaviorSummary | DisclosedSummary): DisclosedSummary {
  const identities = new Map<string, number>();
  const value = (term: Value | OpaqueValue): PublishedValue => {
    if (!("literal" in term) || "kind" in term) return term;
    if (typeof term.literal !== "string") return { literal: term.literal };
    if (!identities.has(term.literal)) identities.set(term.literal, identities.size + 1);
    return { kind: "opaque-literal", type: "string", ref: identities.get(term.literal)! };
  };
  return { ...summary, paths: summary.paths.map(path => ({
    ...path, effects: path.effects.map(effect => effect.kind === "write-attempt" ? {
      ...effect, receiver: value(effect.receiver), value: value(effect.value),
    } : { ...effect, target: value(effect.target), args: effect.args.map(value) }),
    exit: path.exit.kind === "unresolved" ? path.exit : { ...path.exit, value: value(path.exit.value) },
  })) };
}
