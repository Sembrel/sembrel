import { readFileSync, statSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { contractRuntime, digest, parseSemanticPack, type KeyedOperation, type SemanticPack } from "../core/semantic-contracts.ts";

export const specification = {
  revision: "84b38ad852ff426795fa29cebc06949027336c64",
  sha256: "525626fffc5737ad2eab8898f36e2a29189ada2d31316cc5beffeea1b4122321",
};

function verifySpecification(raw: string) {
  if (Buffer.byteLength(raw) > 4_000_000 || digest(raw) !== specification.sha256)
    throw new Error("Expected the pinned ECMAScript 2025 source bytes.");
}

export function acquireCallableEvidence(raw: string) {
  verifySpecification(raw);
  const patterns = {
    "sec-function.prototype.call": ["If IsCallable(_func_) is *false*", "Call(_func_, _thisArg_, _args_)"],
    "sec-function.prototype.apply": ["either *undefined* or *null*", "CreateListFromArrayLike(_argArray_)", "Call(_func_, _thisArg_, _argList_)"],
    "sec-function.prototype.bind": ["IsCallable(_Target_)", "BoundFunctionCreate(_Target_, _thisArg_, _args_)", "Get(_Target_, *\"length\"*)"],
    "sec-reflect.apply": ["IsCallable(_target_)", "CreateListFromArrayLike(_argumentsList_)", "Call(_target_, _thisArgument_, _args_)"],
    "sec-createlistfromarraylike": ["LengthOfArrayLike(_obj_)", "Get(_obj_, _indexName_)"],
  };
  return Object.entries(patterns).map(([clause, markers]) => {
    const start = raw.indexOf(`id="${clause}"`);
    const open = raw.indexOf("<emu-alg>", start), close = raw.indexOf("</emu-alg>", open);
    const algorithm = raw.slice(open + 9, close).trim().split(/\r?\n/).map(line => line.trim()).join("\n");
    let offset = 0;
    for (const marker of markers) {
      const index = algorithm.indexOf(marker, offset);
      if (start < 0 || open < 0 || close < 0 || index < 0) throw new Error("Unexpected callable algorithm: " + clause);
      offset = index + marker.length;
    }
    return { ...specification, clause, algorithm: digest(algorithm) };
  });
}

/** Acquires evidence for a small guard, not executable lowering for the surrounding algorithm. */
export function acquireBindingEvidence(raw: string) {
  verifySpecification(raw);
  const rule = "If |Initializer| is present and _v_ is *undefined*, then";
  return ["sec-runtime-semantics-iteratorbindinginitialization", "sec-runtime-semantics-keyedbindinginitialization"].map(clause => {
    const start = raw.indexOf(`id="${clause}"`);
    const end = raw.indexOf("</emu-clause>", start);
    const algorithms = [...raw.slice(start, end).matchAll(/<emu-alg>([\s\S]*?)<\/emu-alg>/g)]
      .map(match => match[1].trim().split(/\r?\n/).map(line => line.trim()));
    const found = algorithms.filter(steps => steps.includes(`1. ${rule}`));
    if (start === -1 || end === -1 || !found.length) throw new Error(`Expected an undefined initializer guard in ${clause}.`);
    return { ...specification, clause, guard: "undefined-only", algorithms: found.map(steps => digest(steps.join("\n"))) };
  });
}

// Match ordered algorithm structure. A token, step, or arity we cannot interpret leaves the clause unmodeled.
function operations(clause: string, method: string, slot: string, steps: string[], presence: boolean): KeyedOperation | undefined {
  const [receiver, requireSlot, keyStep, enumeration, ...actions] = steps;
  if (!/^Let _M_ be the \*this\* value\.$/.test(receiver) || requireSlot !== `Perform ? RequireInternalSlot(_M_, ${slot}).` ||
      enumeration !== `For each Record { [[Key]], [[Value]] } _p_ of _M_.${slot}, do`) return;
  const key = /CanonicalizeKeyedCollectionKey\(_key_\)/.test(keyStep) ? "any" :
    keyStep?.startsWith("If CanBeHeldWeakly(_key_) is *false*, ") ? "weakly-held" : undefined;
  if (!key) return;
  const base = { clause, method, key, algorithm: digest(steps.join("\n")) } as const;
  if (!actions[0]?.startsWith("If _p_.[[Key]] is not ~empty~ and SameValue(_p_.[[Key]], _key_) is *true*, ")) return;
  if (actions.length === 2 && actions[0].endsWith("return _p_.[[Value]].") && actions[1] === "Return *undefined*." &&
      (key === "any" || keyStep.endsWith("return *undefined*.")))
    return { ...base, effect: "read-key", invalid: key === "any" ? "impossible" : "undefined" };
  if (presence && actions.length === 2 && actions[0].endsWith("return *true*.") && actions[1] === "Return *false*." &&
      (key === "any" || keyStep.endsWith("return *false*.")))
    return { ...base, effect: "has-key", invalid: key === "any" ? "impossible" : "false" };
  if (actions.length === 6 && actions[0].endsWith("then") && actions[1] === "Set _p_.[[Value]] to _value_." &&
      actions[2] === "Return _M_." && actions[3] === "Let _p_ be the Record { [[Key]]: _key_, [[Value]]: _value_ }." &&
      actions[4] === `Append _p_ to _M_.${slot}.` && actions[5] === "Return _M_." &&
      (key === "any" || keyStep.endsWith("throw a *TypeError* exception.")))
    return { ...base, effect: "write-key", invalid: key === "any" ? "impossible" : "TypeError" };
}

export function acquireSemanticContracts(raw: string, selected: readonly string[], presence = false): SemanticPack {
  verifySpecification(raw);
  if (!selected.length || selected.length > 16 || selected.some(item => !/^[a-zA-Z][a-zA-Z0-9]{0,39}$/.test(item)))
    throw new Error("Select up to 16 ECMAScript collection constructors.");
  const collections: SemanticPack["collections"] = [];
  for (const constructor of selected) {
    const prefix = `sec-${constructor.toLowerCase()}`;
    const clause = prefix + "-iterable";
    function algorithm(id: string) {
      const start = raw.indexOf(`id="${id}">`);
      if (start < 0) return [];
      const open = raw.indexOf("<emu-alg>", start);
      const close = raw.indexOf("</emu-alg>", open);
      if (open < 0 || close < 0 || close - start > 4096) return [];
      return raw.slice(open + 9, close).trim().split(/\r?\n/).map(line => line.trim().replace(/^1\. /, ""));
    }
    const ctor = algorithm(clause);
    const slot = /« (\[\[[A-Za-z]+Data\]\]) »/.exec(ctor[1] ?? "")?.[1];
    const allocation = ctor[1]?.includes(`OrdinaryCreateFromConstructor(NewTarget, *"%${constructor}.prototype%"*`);
    if (!slot || !allocation || ctor[2] !== `Set _map_.${slot} to a new empty List.` ||
        ctor[3] !== "If _iterable_ is either *undefined* or *null*, return _map_.")
      throw new Error("The specified zero-argument constructor is outside the adapter.");
    const methods: KeyedOperation[] = [];
    const headings = new RegExp(`<emu-clause id="(${prefix}\\.prototype\\.([a-zA-Z][a-zA-Z0-9]*))">\\s*<h1>${constructor}\\.prototype\\.\\2 \\( (_key_(?:, _value_)?) \\)</h1>`, "g");
    for (const match of raw.matchAll(headings)) {
      const record = operations(match[1], match[2], slot, algorithm(match[1]), presence);
      if (record && (match[3].includes(",") === (record.effect === "write-key"))) methods.push(record);
    }
    if (!methods.length) throw new Error("No compatible keyed operation could be acquired.");
    collections.push({ constructor, clause, algorithm: digest(ctor.join("\n")), operations: methods });
  }
  return parseSemanticPack(JSON.stringify({ format: 1, runtime: contractRuntime, source: specification, collections }));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [, , filename, ...selected] = process.argv;
  if (!filename || statSync(filename).size > 4_000_000) throw new Error("Supply a bounded local ECMA-262 spec.html file.");
  console.log(JSON.stringify(acquireSemanticContracts(readFileSync(filename, "utf8"), selected.filter(item => item !== "--presence"),
    selected.includes("--presence")), null, 2));
}
