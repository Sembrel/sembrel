import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import type { LocalModel } from "./local-model.ts";
import { referenceContracts } from "./semantic-representation.ts";
import type { ApiContract } from "./semantic-representation.ts";

/**
 * Reusable general programming knowledge, separate from project findings. A model may propose an API contract; it is
 * stored as reusable only when it agrees with the specification-derived reference, and it is versioned by language.
 * Rejections are kept with their mismatches. Nothing here is project-specific and no repository text is stored.
 */
export const language = "ECMAScript 2025";
const returnsClasses = ["receiver", "boolean", "value or undefined", "undefined", "new length", "new array", "removed elements", "other"] as const;

export interface KnowledgeEntry {
  api: string; language: string; contract: ApiContract; status: "validated" | "rejected"; mismatches: string[];
  proposedBy: { model: string; digest: string | null }; validatedAgainst: string; at: string;
}
export interface KnowledgeStore { entries: KnowledgeEntry[] }

export const loadKnowledge = (path: string): KnowledgeStore => existsSync(path) ? JSON.parse(readFileSync(path, "utf8")) as KnowledgeStore : { entries: [] };
export const saveKnowledge = (path: string, store: KnowledgeStore) => { mkdirSync(dirname(path), { recursive: true }); writeFileSync(path, JSON.stringify(store, null, 1)); };
export const validated = (store: KnowledgeStore) => store.entries.filter(entry => entry.status === "validated" && entry.language === language).map(entry => entry.contract);

const contractSchema = { type: "object", properties: {
  mutatesReceiver: { type: "boolean" }, keyArgument: { type: "integer" }, valueArgument: { type: "integer" },
  returns: { type: "string", enum: [...returnsClasses] } }, required: ["mutatesReceiver", "keyArgument", "valueArgument", "returns"] };

export function compareContract(api: string, proposal: { mutatesReceiver?: boolean; keyArgument?: number; valueArgument?: number; returns?: string }) {
  const reference = referenceContracts.find(contract => contract.api === api);
  if (!reference) return { reference, mismatches: ["no trusted reference for this API; human review required"] };
  const mismatches: string[] = [];
  if (proposal.mutatesReceiver !== reference.mutatesReceiver) mismatches.push(`mutatesReceiver ${proposal.mutatesReceiver} ≠ ${reference.mutatesReceiver}`);
  const index = (value?: number) => value === undefined || value < 0 ? undefined : value;
  if (index(proposal.keyArgument) !== reference.keyArgument) mismatches.push(`keyArgument ${proposal.keyArgument} ≠ ${reference.keyArgument ?? "none"}`);
  if (index(proposal.valueArgument) !== reference.valueArgument) mismatches.push(`valueArgument ${proposal.valueArgument} ≠ ${reference.valueArgument ?? "none"}`);
  if (proposal.returns !== reference.returns) mismatches.push(`returns ${proposal.returns} ≠ ${reference.returns}`);
  return { reference, mismatches };
}

/** Asks the model for one contract, unless the store already holds a decision for it (memory reuse, no new inference). */
export async function learnContract(model: LocalModel, store: KnowledgeStore, api: string, identity: { model: string; digest: string | null }) {
  const known = store.entries.find(entry => entry.api === api && entry.language === language && entry.proposedBy.digest === identity.digest);
  if (known) return { entry: known, reused: true, latencyMs: 0 };
  const reply = await model.structured<{ mutatesReceiver: boolean; keyArgument: number; valueArgument: number; returns: string }>(
    "You state JavaScript built-in API semantics precisely. Reply with JSON only.",
    `Describe ${api} (${language}). Argument indices are zero-based; use -1 when the method has no such argument. ` +
    `Report whether it mutates its receiver, which argument is the key, which is the stored or added value, and which class of value it returns: ${returnsClasses.join(", ")}.`,
    contractSchema);
  const proposal = reply.ok ? reply.value! : {} as never;
  const { reference, mismatches } = reply.ok ? compareContract(api, proposal) : { reference: undefined, mismatches: [`no valid reply: ${reply.error}`] };
  const entry: KnowledgeEntry = { api, language, status: mismatches.length || !reference ? "rejected" : "validated", mismatches,
    contract: reference && !mismatches.length ? reference : { api, concept: "unvalidated", mutatesReceiver: Boolean(proposal?.mutatesReceiver), returns: String(proposal?.returns ?? "") },
    proposedBy: identity, validatedAgainst: "Sembrel reference contracts v1 (ECMAScript 2025 §23.1, §24.1–24.4)", at: new Date().toISOString() };
  store.entries.push(entry);
  return { entry, reused: false, latencyMs: reply.latencyMs, promptTokens: reply.promptTokens, outputTokens: reply.outputTokens };
}
