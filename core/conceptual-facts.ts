import type { Evidence } from "./intelligence.ts";
import type { ContractCitation } from "./semantic-contracts.ts";

export const relations = {
  write: ["path", "resource"], assumes: ["path", "input", "polarity"], opposes: ["path", "input", "polarity"],
  complete: ["path"], parameter: ["resource"], alias: ["path", "probe", "resource"],
  propertyWrite: ["path", "resource", "key"],
  lookup: ["path", "probe", "resource", "key", "value"], hit: ["path", "probe"], miss: ["path", "probe"],
  returns: ["path", "value"], storesAfter: ["path", "probe", "resource", "key", "value"],
  mayStoreAfter: ["path", "probe", "resource", "key", "value"],
  reuse: ["probe", "resource", "key"],
  // Checkpoint 5 (evaluator-only). Negative relations are certified absences produced by an analysis that can
  // justify them; the rule engine never derives them from missing facts in open-world mode.
  noStoreAfter: ["path", "probe", "resource", "key", "value"],
  storesToBinding: ["path", "probe", "resource", "key", "value"],
  mayStoreToBinding: ["path", "probe", "resource", "key", "value"],
  noStoreToBinding: ["path", "probe", "resource", "key", "value"],
  sentinelProbe: ["path", "probe"],
  storesUndefined: ["resource"],
  neverStoresUndefined: ["resource"],
  exitValue: ["path", "resource", "value"],
  mayExitValue: ["path", "resource", "value"],
  exitNotValue: ["path", "resource", "value"],
  mayReturn: ["path", "value"],
  returnsNot: ["path", "value"],
  /** A call in the scope of a postcondition: it returned normally or its outcome is unknown (throws are excluded). */
  quantified: ["path"],
  asserts: ["resource", "value"],
  assertsReturn: ["value"],
} as const;

type Columns = {
  path: number; resource: string; input: string; polarity: boolean; key: string; value: string; probe: number;
};
export type Relation = keyof typeof relations;
type Tuple<Sorts extends readonly (keyof Columns)[]> = { [K in keyof Sorts]: Columns[Sorts[K]] };
export type Fact = { [K in Relation]: {
  relation: K; values: Tuple<(typeof relations)[K]>; evidence: Location[];
} }[Relation];
export interface Location extends Evidence { offset?: number; endLine?: number; contract?: ContractCitation }
