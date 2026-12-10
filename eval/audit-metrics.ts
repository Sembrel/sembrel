import type { Store } from "../core/store.ts";
import { Intelligence, parseSymbolId, symbolId, type Evidence } from "../core/intelligence.ts";

type Json = Record<string, unknown>;
const object = (value: unknown): Json => value && typeof value === "object" && !Array.isArray(value) ? value as Json : {};
const list = (value: unknown): Json[] => Array.isArray(value) ? value.map(object) : [];

/** Only text presented as an answer can satisfy an answer expectation. Query echoes,
 * goals, omitted candidates, uncertainty, and scope metadata cannot earn credit. */
export function answerSurface(response: Json): Json {
  const answer = object(response.answer);
  switch (response.kind) {
    case "architecture": return Object.fromEntries(["directAnswer", "answerClaims", "workflow", "components", "sections", "entries", "boundaries", "edges"]
      .map(key => [key, answer[key]]));
    case "trace": return object(response.trace);
    case "inventory": return { items: response.items, configured: response.configured };
    case "choices": return { choices: response.choices };
    default: return Object.fromEntries(["symbols", "entryPoints", "groups", "links", "facts", "tests", "reviewed"].map(key => [key, response[key]]));
  }
}

export function answerContains(response: Json, needle: string): boolean {
  const content = (value: unknown): unknown => {
    if (Array.isArray(value)) return value.map(content);
    if (!value || typeof value !== "object") return value;
    return Object.fromEntries(Object.entries(value).filter(([key]) =>
      !["query", "goal", "raw", "unresolved", "unknown", "gaps", "alternatives", "noEvidence", "scope", "assumptions"].includes(key))
      .map(([key, child]) => [key, content(child)]));
  };
  return JSON.stringify(content(answerSurface(response))).includes(needle);
}

export function observableAnswer(response: Json): string {
  const answer = object(response.answer);
  // Knowledge reuse is an execution detail; the same source answer should survive a repeat.
  return JSON.stringify({ kind: response.kind, status: answer.status, gaps: answer.gaps, ...answerSurface(response) });
}

export interface AuditIssue { code: string; detail: string }

/** Mechanical provenance and graph invariants. These checks do not establish that
 * a cited line supports its prose or that a static path is a feasible execution. */
export function validateAuditResponse(store: Store, workspace: string, query: string, response: Json) {
  const intel = new Intelligence(store, workspace), issues: AuditIssue[] = [];
  const add = (code: string, detail: string) => issues.push({ code, detail });
  const identity = object(response.investigation);
  if (identity.workspace !== workspace || identity.query !== query || identity.sourceRevision !== response.sourceRevision || identity.generation !== response.generation)
    add("investigation-identity", "Query, repository, source revision, and generation must match the response envelope.");
  const project = store.workspace(workspace), publishedRevision = project.snapshot ?? project.commit;
  if (response.sourceRevision !== publishedRevision) add("source-revision", "Response revision differs from the published repository revision.");
  const currentGeneration = Number(store.get("SELECT generation FROM intel_state WHERE workspace_id=?", workspace)?.generation ?? 0);
  if (response.generation !== currentGeneration) add("generation", "Response generation differs from the published analysis generation.");

  const unique = new Map<string, Evidence>();
  const visit = (value: unknown) => {
    if (Array.isArray(value)) { for (const child of value) visit(child); return; }
    const valueObject = object(value);
    if (typeof valueObject.path === "string" && "line" in valueObject && "blob" in valueObject) {
      const source = valueObject as unknown as Evidence;
      unique.set(`${source.path}:${source.line}:${source.blob}`, source);
    }
    for (const child of Object.values(valueObject)) visit(child);
  };
  visit(answerSurface(response));
  const contents = new Map<string, string | undefined>();
  let readable = 0;
  for (const source of unique.values()) {
    const file = store.get("SELECT blob FROM file_index WHERE workspace_id=? AND path=?", workspace, source.path);
    if (!source.blob || file?.blob !== source.blob) add("citation-blob", `${source.path}:${source.line} is not the published blob for this repository.`);
    if (!Number.isInteger(source.line) || source.line < 1) { add("citation-line", `${source.path}:${source.line} is not a positive source line.`); continue; }
    if (!contents.has(source.path)) {
      const retained = store.get("SELECT content FROM source_blobs WHERE workspace_id=? AND blob=?", workspace, source.blob)?.content;
      // Declarative evidence can be outside the TS/JS analysis index.
      const body = typeof retained === "string" ? retained : intel.publishedFiles([source.path])[0]?.text;
      contents.set(source.path, body);
    }
    const body = contents.get(source.path);
    if (body === undefined) add("citation-unreadable", `${source.path}:${source.line} source bytes are unavailable to the evaluator.`);
    else if (source.line > body.split(/\r?\n/).length) add("citation-line", `${source.path}:${source.line} lies after the end of the cited blob.`);
    else readable++;
  }
  const answer = object(response.answer), stages = list(answer.workflow), edges = list(answer.edges);
  const stageIds = new Set(stages.map(stage => stage.symbolId));
  const hasCitations = (value: unknown) => Array.isArray(value) && value.length > 0 && value.every(source => typeof object(source).blob === "string" && object(source).blob !== "");
  const claims = [...list(answer.answerClaims), ...list(answer.sections).flatMap(section => list(section.claims)), ...list(answer.components).flatMap(component => list(component.responsibilityEvidence))];
  for (const claim of claims) {
    if (!hasCitations(claim.evidence)) add("claim-without-citation", String(claim.statement ?? "Unnamed claim"));
    if (!["extracted", "derived", "heuristic"].includes(String(claim.basis))) add("claim-without-inference", String(claim.statement ?? "Unnamed claim"));
  }
  let transitions = 0, supportedTransitions = 0;
  for (const stage of stages) {
    if (!hasCitations(stage.evidence)) add("stage-without-citation", String(stage.symbolId));
    if (!stage.parent) continue;
    transitions++;
    if (!stageIds.has(stage.parent)) { add("missing-workflow-parent", `${String(stage.symbolId)} names an absent parent ${String(stage.parent)}.`); continue; }
    const edge = edges.find(edge => edge.from === stage.parent && edge.to === stage.symbolId && ["calls", "instantiates"].includes(String(edge.kind)));
    if (!edge) { add("missing-workflow-edge", `${String(stage.parent)} -> ${String(stage.symbolId)} lacks a call edge in the answer.`); continue; }
    const site = object(edge.source);
    if (!list(stage.evidence).some(source => source.path === site.path && source.line === site.line && source.blob === site.blob))
      add("workflow-site-citation", `${String(stage.symbolId)} does not cite its transition's call site.`);
    let grounded = false;
    try {
      const caller = parseSymbolId(String(stage.parent)), callee = parseSymbolId(String(stage.symbolId));
      const candidates = intel.outgoing(caller).filter(candidate => ["calls", "instantiates"].includes(candidate.kind) && candidate.line === site.line);
      grounded = candidates.some(candidate => candidate.targetPath === callee.path && candidate.target === callee.name && ["resolved", "inferred"].includes(candidate.resolution));
      // Query-time DI bridging is checked against the analyzed declared type; a sole
      // candidate still needs its inferred label and runtime uncertainty.
      if (!grounded && stage.relationKind === "interface-dispatch") {
        const callerSymbol = intel.symbol(caller);
        const calls = callerSymbol?.calls.filter(call => call.line === site.line) ?? [];
        grounded = calls.some(call => {
          if (!call.type) return false;
          const owner = intel.linker.local(caller.path, call.type);
          return owner && "path" in owner && intel.linker.member(owner, call.chain.split(".").at(-1) ?? "").refs.some(ref => symbolId(ref) === symbolId(callee));
        });
      }
    } catch { /* invalid references are reported as unsupported */ }
    if (!grounded) add("unsupported-workflow-edge", `${String(stage.parent)} -> ${String(stage.symbolId)} could not be grounded in stored calls or a declared type.`);
    else supportedTransitions++;
    if (stage.relationKind === "interface-dispatch" && (stage.basis !== "derived" || edge.resolution !== "inferred" || !/runtime|candidate|possible|may /i.test(String(stage.transition))))
      add("runtime-binding-overclaim", `${String(stage.symbolId)} is an interface candidate without an inference label and runtime qualification.`);
  }
  return { issues, uniqueCitations: unique.size, readableCitations: readable, distinctFiles: new Set([...unique.values()].map(source => source.path)).size,
    claimCount: claims.length, transitions, supportedTransitions, limits: "Checks identity, current blob, readable line, citation presence, caller edges and DI qualification. It does not verify prose entailment, callback timing, complete control-flow feasibility, or question-answer usefulness." };
}
