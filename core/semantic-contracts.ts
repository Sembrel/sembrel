import { createHash } from "node:crypto";
import { z } from "zod";
import reviewedData from "./semantic-packs/ecma262-2025.json" with { type: "json" };

export const contractRuntime = "ecma262-2025";
const sha = z.string().regex(/^[a-f0-9]{64}$/);
const name = z.string().regex(/^[a-zA-Z][a-zA-Z0-9]{0,39}$/);
const anchor = z.string().regex(/^sec-[a-z0-9.-]{1,90}$/);
const common = { method: name, clause: anchor, algorithm: sha, key: z.enum(["any", "weakly-held"]) };
const operation = z.discriminatedUnion("effect", [
  z.strictObject({ ...common, effect: z.literal("read-key"), invalid: z.enum(["impossible", "undefined"]) }),
  z.strictObject({ ...common, effect: z.literal("has-key"), invalid: z.enum(["impossible", "false"]) }),
  z.strictObject({ ...common, effect: z.literal("write-key"), invalid: z.enum(["impossible", "TypeError"]) }),
]);
const packSchema = z.strictObject({
  format: z.literal(1),
  runtime: z.literal(contractRuntime),
  source: z.strictObject({ revision: z.string().regex(/^[a-f0-9]{40}$/), sha256: sha }),
  collections: z.array(z.strictObject({
    constructor: name, clause: anchor, algorithm: sha, operations: z.array(operation).min(1).max(8),
  })).max(16),
});
export type SemanticPack = z.infer<typeof packSchema>;
export type KeyedOperation = z.infer<typeof operation>;
export type ContractCitation = {
  runtime: string; revision: string; sourceHash: string; algorithmHash: string; clause: string; url: string;
};
export const digest = (data: string) => createHash("sha256").update(data).digest("hex");

/** Validates structure and applicability. Source review is separate from this structural check. */
export function parseSemanticPack(text: string): SemanticPack {
  if (Buffer.byteLength(text) > 32_768) throw new Error("Semantic knowledge pack exceeds its size budget.");
  const pack = packSchema.parse(JSON.parse(text));
  if (new Set(pack.collections.map(item => item.constructor)).size !== pack.collections.length)
    throw new Error("Conflicting collection contracts.");
  for (const collection of pack.collections) {
    if (new Set(collection.operations.map(item => item.method)).size !== collection.operations.length)
      throw new Error("Conflicting operation contracts.");
    for (const op of collection.operations) if ((op.key === "any") !== (op.invalid === "impossible"))
      throw new Error("Key domain and exceptional behavior disagree.");
  }
  return pack;
}

export function contractCitation(pack: SemanticPack, op: { clause: string; algorithm: string }): ContractCitation {
  return { runtime: pack.runtime, revision: pack.source.revision, sourceHash: pack.source.sha256,
    algorithmHash: op.algorithm, clause: op.clause,
    url: `https://tc39.es/ecma262/2025/multipage/keyed-collections.html#${op.clause}` };
}

export const bundledSemanticPack = parseSemanticPack(JSON.stringify(reviewedData));
export const semanticProfiles = ["baseline", "ecma262-2025"] as const;
export const baselineSemanticPack: SemanticPack = { ...bundledSemanticPack,
  collections: bundledSemanticPack.collections.filter(item => item.constructor === "Map") };
