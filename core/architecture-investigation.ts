import { posix } from "node:path";
import { declaredBoundaries, type DeclaredBoundary } from "./declared-boundaries.ts";
import { parseSymbolId, symbolId, testPath, type Edge, type Evidence, type Intelligence, type SymbolRef } from "./intelligence.ts";
import type { SymbolInfo } from "./code-analysis.ts";
import { investigationGoal, investigationWords, investigationForms, operationOf, operationTerms, type InvestigationGoal } from "./investigation-goal.ts";
import { InvestigationEvidence, observationScope } from "./investigation-evidence.ts";
import { behaviorClaims, callbackInvocationClaims, failureObservations } from "./investigation-behavior.ts";

export const architectureRevision = 39;

export type ArchitectureQuestion = InvestigationGoal;

export interface ArchitectureClaim {
  statement: string;
  basis: "extracted" | "derived" | "heuristic";
  evidence: Evidence[];
}

export interface ComponentProfile {
  id: string;
  name: string;
  path: string;
  role: string;
  implements: string[];
  summary: string;
  responsibilities: string[];
  responsibilityEvidence: (ArchitectureClaim & { method: string })[];
  keyMethods: string[];
  dependencies: string[];
  evidence: Evidence;
  basis: ArchitectureClaim["basis"];
}

export interface WorkflowStage {
  order: number;
  actor: string;
  operation: string;
  symbolId: string;
  summary: string;
  transition?: string;
  relationKind: "entry" | "direct-call" | "interface-dispatch" | "async-or-event" | "boundary";
  /** The caller is explicit. Array position never asserts a transition from the preceding row. */
  parent?: string;
  conditional: boolean;
  basis: ArchitectureClaim["basis"];
  evidence: Evidence[];
  unresolved?: string[];
}

export interface ArchitectureEntry {
  name: string;
  type: string;
  handler: string | null;
  handlerFactory?: string;
  handlerCalls?: string[];
  source: Evidence;
  basis: ArchitectureClaim["basis"];
}

export interface ArchitectureEdge {
  from: string;
  to: string;
  kind: Edge["kind"] | "service-dependency";
  resolution: "resolved" | "inferred";
  detail?: string;
  source: Evidence;
  conditional?: boolean;
  callSite?: number;
}

export interface ArchitectureAnswer {
  intent: ArchitectureQuestion["intent"];
  goal: ArchitectureQuestion;
  answerClaims: ArchitectureClaim[];
  status: "supported" | "partial" | "insufficient";
  directAnswer: string;
  components: ComponentProfile[];
  workflow: WorkflowStage[];
  sections: { title: string; claims: ArchitectureClaim[] }[];
  roots: { path: string; matchingFiles: number }[];
  entries: ArchitectureEntry[];
  entryCoverage: { eligible: number; selected: number; omitted: number; scanned: number; totalRecorded: number; basis: string };
  boundaries: DeclaredBoundary[];
  edges: ArchitectureEdge[];
  gaps: string[];
  work: {
    candidatesConsidered?: number;
    lookaheadEdgesExamined?: number;
    selection?: { symbol: string; priority: number }[];
    paths: number;
    stages: number;
    visited: number;
    edgesExamined: number;
    manifestsRead: number;
    interfaceBridges: number;
    adaptiveExpansions: number;
    stop: "frontier-exhausted" | "budget" | "no-anchor";
  };
}

const budgets = {
  paths: 32_000,
  entries: 2_000,
  roots: 6,
  rootFiles: 220,
  components: 8,
  seeds: 16,
  baseRounds: 3,
  maxRounds: 5,
  baseVisited: 28,
  maxVisited: 44,
  perNode: 12,
  baseEdges: 100,
  maxEdges: 180,
  workflowSteps: 8,
  centralitySample: 20_000,
};

const tokens = investigationWords;

/** One Damerau edit (one insertion/deletion/substitution or adjacent transposition).
 * Used only to find a unique source vocabulary lead; it never supplies evidence. */
function oneEditApart(left: string, right: string): boolean {
  if (left === right || Math.abs(left.length - right.length) > 1 || Math.min(left.length, right.length) < 7) return false;
  if (left.length === right.length) {
    const mismatches: number[] = [];
    for (let index = 0; index < left.length; index++) if (left[index] !== right[index]) mismatches.push(index);
    return mismatches.length === 1 || mismatches.length === 2 && mismatches[1] === mismatches[0] + 1 &&
      left[mismatches[0]] === right[mismatches[1]] && left[mismatches[1]] === right[mismatches[0]];
  }
  const [shorter, longer] = left.length < right.length ? [left, right] : [right, left];
  let shortIndex = 0, longIndex = 0, skipped = false;
  while (shortIndex < shorter.length && longIndex < longer.length) {
    if (shorter[shortIndex] === longer[longIndex]) { shortIndex++; longIndex++; continue; }
    if (skipped) return false;
    skipped = true;
    longIndex++;
  }
  return true;
}

function scopedVocabulary(intel: Intelligence, roots: { path: string }[], paths: string[]): Set<string> {
  const inScope = (path: string) => roots.some(root => root.path === "." || path === root.path || path.startsWith(`${root.path}/`));
  const vocabulary = new Set(paths.filter(path => inScope(path) && isProductionPath(path, false)).flatMap(tokens));
  for (const root of roots.slice(0, 4)) {
    const prefix = root.path === "." ? "" : `${root.path}/`;
    const rows = intel.store.all(`SELECT path,name FROM intel_symbols WHERE workspace_id=? AND path>=? AND path<?
      ORDER BY exported DESC,path,line LIMIT 2400`, intel.workspace, prefix, prefix ? `${prefix}\uffff` : "\uffff");
    for (const row of rows) {
      if (!isProductionPath(String(row.path), false)) continue;
      for (const word of tokens(String(row.name))) vocabulary.add(word);
    }
  }
  return vocabulary;
}

const nonProductionPath = /(?:^|\/)(?:test|tests|__tests__|spec|mock|mocks|stub|stubs|fake|fixtures?|smoke|bench|benchmarks?|scripts?|e2e|perf-optimize|\.github|\.vscode|\.eslint[^/]*)(?:\/|$)|\.(?:test|spec|smoke|bench)\./i;
const nonProductionSymbol = /^(?:Test|Mock|Null|Fake|Stub|Dummy|Noop)[A-Z]/;
const telemetryPath = /(?:^|\/)(?:telemetry|otel|analytics|metrics|logging|logger|diagnostics|feedbackSurvey)(?:\/|$)|telemetry|otel/i;
const telemetrySymbol = /telemetry|otel|metric|analytics|survey|logentry|publiclog/i;
const uiAccessorySymbol = /(?:ContentPart|Picker|Renderer|ViewItem|ActionViewItem|WidgetStyles|Banner|Overlay|Icon|Hover|Decoration|Notification|Tooltip|Suggestion|Placeholder|Glyph|Badge|AccessibilityProvider)/i;
const genericInfraType = /^(?:ILogService|ILogger|ILoggerService|ITelemetryService|IConfigurationService|IInstantiationService|IContextKeyService|IContextKey|IDisposable|Disposable|DisposableStore|MutableDisposable|IObservable|Event|URI|Map|Set|WeakMap|WeakSet|Lazy|Sequencer|ResourceMap|ResourceSet|CancellationToken|CancellationTokenSource|IThemeService|INotificationService|IDialogService|IQuickInputService|ILabelService|IOpenerService|ILayoutService|IWorkbenchLayoutService|IAccessibilityService|IHoverService|IKeybindingService|IClipboardService|IProductService|IUriIdentityService|HTMLElement|Dimension|ReadonlyArray|Array|Promise|Record|Error)$/;
const topicAliases: Record<string, string[]> = {
    authentication: ["auth", "authenticate", "authorize", "authorization", "credential", "token", "login"],
  authorization: ["auth", "authorize", "authorise", "permission", "role"],
  credential: ["credential", "token", "auth"],
  database: ["db", "database", "sql", "store", "storage", "persistence"],
  disconnect: ["disconnect", "connection", "transport", "recover"],
  session: ["session", "conversation", "handoff"],
  conversation: ["conversation", "session"],
  restore: ["restore", "load", "read", "resume", "deserialize"],
  store: ["store", "storage", "persist", "repository", "database"],
  chat: ["chat", "conversation"],
  intel: ["intel", "intelligence"],
  plugin: ["plugin", "extension", "addon"],
  migration: ["migration", "migrate", "schema"],
  launcher: ["launch", "launcher", "bootstrap"],
  handoff: ["handoff", "handoffs"],
};

function isProductionPath(path: string, allowTests: boolean) {
  if (allowTests) return true;
  return !testPath(path) && !nonProductionPath.test(path) && !path.startsWith(".");
}

function isTelemetryFocused(focusTags: string[]) {
  return focusTags.includes("telemetry");
}

function isUiFocused(focusTags: string[]) {
  return focusTags.includes("ui");
}

function isTestFocused(focusTags: string[]) {
  return focusTags.includes("test");
}

export const architectureQuestion = investigationGoal;

function topics(found: Set<string>, subjects: string[]) {
  const forms = new Set([...found].flatMap(investigationForms));
  return subjects.reduce((score, word) => score + Number([word, ...(topicAliases[word] ?? [])]
    .flatMap(investigationForms).some(form => forms.has(form))), 0);
}

function targetSignals(_ref: SymbolRef, symbol: SymbolInfo, question: ArchitectureQuestion): number {
  if (!question.targets.length) return 0;
  // The enclosing subsystem path establishes topic scope, not the object of an operation.
  // Give the operation's name and parameter contract more weight than incidental callee names.
  const operationName = new Set(tokens(symbol.name.split(".").at(-1) ?? symbol.name));
  const contract = new Set(tokens((symbol.params ?? []).join(" ")));
  const owner = new Set(tokens(symbol.container ?? ""));
  const calls = new Set(tokens(symbol.calls.slice(0, 48).map(call => call.chain).join(" ")));
  const aliases: Record<string, string[]> = {
    tool: ["tool"],
    server: ["server", "connection", "transport"],
    message: ["message", "request", "input", "prompt"],
    request: ["request", "message", "input", "prompt"],
    response: ["response", "result", "output"],
    input: ["input", "message", "request", "prompt"],
    signal: ["signal", "abort", "aborted", "throwIfAborted", "addEventListener"],
    output: ["output", "response", "result"],
    invocation: ["invocation", "invoke", "call", "execute"],
    event: ["event", "listener", "emit", "publish"],
    session: ["session", "conversation"],
    conversation: ["conversation", "session"],
    expired: ["expired", "expire", "expiration", "expires"],
  };
  // A subject can also be the operation's object (restore a conversation). Removing
  // it here lets same-subsystem subfeatures win on their verb alone. The enclosing
  // owner is only weak context; it cannot substitute for a named object/parameter.
  return question.targets.reduce((count, target) => count +
    ((aliases[target] ?? [target]).some(word => operationName.has(word)) ? 3 :
      (aliases[target] ?? [target]).some(word => contract.has(word)) ? 1 :
        (aliases[target] ?? [target]).some(word => owner.has(word)) ? 0.5 :
          (aliases[target] ?? [target]).some(word => calls.has(word)) ? 0.25 : 0), 0);
}
const here = (root: string, path: string) => (root === "." ? !path.includes("/") : path === root || path.startsWith(`${root}/`));
const firstLine = (id: string) => id.slice(id.indexOf("#") + 1);
const basis = (value: string): ArchitectureClaim["basis"] => (value === "direct" ? "extracted" : value === "derived" ? "derived" : "heuristic");

function selectRoots(paths: string[], subjects: string[], allowTests: boolean) {
  if (!subjects.length) {
    const wide = new Map<string, number>();
    for (const path of paths) {
      if (!isProductionPath(path, allowTests)) continue;
      const parts = path.split("/");
      // Keep local repositories scoped by their substantive top-level folders. Deep monorepos
      // need one more component so unrelated apps do not collapse into a single enormous root.
      const depth = parts.length > 5 ? 3 : 1;
      const key = parts.slice(0, Math.min(depth, parts.length - 1)).join("/");
      if (key) wide.set(key, (wide.get(key) ?? 0) + 1);
    }
    return [...wide.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
      .slice(0, budgets.roots).map(([path, matchingFiles]) => ({ path, matchingFiles }));
  }
  const groups = new Map<string, { path: string; matchingFiles: number; named: number; specificity: number }>();
  const frequency = new Map(subjects.map(word => [word, 0]));
  for (const path of paths) {
    if (!isProductionPath(path, allowTests)) continue;
    const parts = path.split("/");
    const names = parts.map(part => new Set(tokens(part)));
    const all = new Set(names.flatMap(set => [...set]));
    const matched = topics(all, subjects);
    if (!matched) continue;
    for (const word of subjects) if (all.has(word)) frequency.set(word, (frequency.get(word) ?? 0) + 1);
    const scope = names.slice(0, -1).findIndex(name => topics(name, subjects) === matched);
    const key = scope >= 0 ? parts.slice(0, scope + 1).join("/") : posix.dirname(path);
    const row = groups.get(key) ?? { path: key, named: 0, matchingFiles: 0, specificity: 0 };
    row.matchingFiles++;
    row.named = Math.max(row.named, scope >= 0 && names[scope].size === matched ? 3 : scope >= 0 ? 1 : 0);
    row.specificity = Math.max(row.specificity, matched);
    groups.set(key, row);
  }
  const ranked = [...groups.values()]
    .map(group => {
      const leaf = group.path.split("/").at(-1) ?? "";
      const container = subjects.includes(leaf.slice(0, -1)) && leaf.endsWith("s") && group.matchingFiles > 120;
      const specificity = subjects
        .filter(word => tokens(group.path).includes(word))
        .reduce((sum, word) => sum + Math.log1p(paths.length / (1 + (frequency.get(word) ?? 0))), 0);
      return {
        ...group,
        score: group.specificity * 10 + specificity + group.named * 4 + Math.log2(Math.min(group.matchingFiles, 100) + 1) - (container ? 14 : 0),
      };
    })
    .sort((a, b) => b.score - a.score || a.path.localeCompare(b.path));
  const strongestCoverage = ranked[0]?.specificity;
  const best = ranked.filter(group => group.specificity === strongestCoverage);
  const narrowed = best.filter(group => !best.some(other => other !== group && here(group.path, other.path)));
  const primary = narrowed.length ? narrowed : best;
  // When subjects span multiple directories (e.g. "messaging telemetry" -> src/telemetry/messagingTelemetry.ts),
  // ensure directories matching all subjects are kept cleanly and don't get dropped by single-subject ancestors.
  return primary.slice(0, budgets.roots).map(({ path, matchingFiles }) => ({ path, matchingFiles }));
}

/** File paths miss topics whose names occur only in declarations (for example `CredentialService` in `core/auth.ts`). */
function selectSymbolRoots(intel: Intelligence, subjects: string[], allowTests: boolean) {
  const covered = new Set<string>();
  if (!subjects.length) return { roots: [] as { path: string; matchingFiles: number }[], limited: false, covered };
  const variants = [...new Set(subjects.flatMap(subject => [subject, ...(topicAliases[subject] ?? [])]).flatMap(investigationForms))].slice(0, 32);
  const filters = variants.map(() => "instr(lower(name),?)>0").join(" OR ");
  const rows = intel.store.all(`SELECT path,name FROM intel_symbols WHERE workspace_id=?
    AND kind IN ('class','interface','type','function','method','handler','variable','enum') AND (${filters})
    ORDER BY path,line,name LIMIT 2001`, intel.workspace, ...variants);
  const groups = new Map<string, { path: string; matchingFiles: number; files: Set<string>; specificity: number }>();
  for (const row of rows.slice(0, 2000)) {
    const path = String(row.path), name = String(row.name);
    if (!isProductionPath(path, allowTests) || !topics(new Set(tokens(name)), subjects)) continue;
    const named = new Set(tokens(name));
    for (const subject of subjects) if (topics(named, [subject])) covered.add(subject);
    const directory = posix.dirname(path);
    const group = groups.get(directory) ?? { path: directory, matchingFiles: 0, files: new Set<string>(), specificity: 0 };
    if (!group.files.has(path)) { group.files.add(path); group.matchingFiles++; }
    group.specificity = Math.max(group.specificity, topics(new Set(tokens(name)), subjects));
    groups.set(directory, group);
  }
  const roots = [...groups.values()].sort((a, b) => b.specificity - a.specificity || b.matchingFiles - a.matchingFiles || a.path.localeCompare(b.path))
    .slice(0, budgets.roots).map(({ path, matchingFiles }) => ({ path, matchingFiles }));
  return { roots, limited: rows.length > 2000, covered };
}

interface InterfaceBridge {
  /** Resolve a type name (interface or VS Code-style DI service-token variable) in `fromPath` to production implementing class(es). */
  implementers(fromPath: string, typeName: string): { target: SymbolRef; via: string }[];
  /** Resolve an unresolved method call `this.field.method` or `param.method` through a declared interface/DI token to concrete method(s). */
  resolveMember(fromPath: string, typeName: string, memberName: string): { target: SymbolRef; via: string }[];
  bridgeCount: number;
}

function createInterfaceBridge(intel: Intelligence, allowTests: boolean): InterfaceBridge {
  const implCache = new Map<string, { target: SymbolRef; via: string }[]>();
  const memberCache = new Map<string, { target: SymbolRef; via: string }[]>();
  const bridge: InterfaceBridge = {
    bridgeCount: 0,
    implementers(fromPath: string, typeName: string) {
      if (genericInfraType.test(typeName)) return [];
      const resolved = intel.linker.local(fromPath, typeName);
      if (!resolved || !("path" in resolved)) return [];
      const key = `${resolved.path}#${resolved.name}`;
      const hit = implCache.get(key);
      if (hit) return hit;
      const info = intel.symbol(resolved);
      if (!info) { implCache.set(key, []); return []; }
      if (info.kind === "class") {
        const direct = isProductionPath(resolved.path, allowTests) && (!nonProductionSymbol.test(resolved.name) || allowTests)
          ? [{ target: resolved, via: `direct type ${typeName}` }]
          : [];
        implCache.set(key, direct);
        return direct;
      }
      if (info.kind === "interface" || info.kind === "type" || info.kind === "variable") {
        const rows = intel.store.all(
          `SELECT DISTINCT path,source FROM intel_edges INDEXED BY intel_edges_to
           WHERE workspace_id=? AND target_path<>'' AND target_path=? AND target=? AND kind='implements'
           ORDER BY path,source LIMIT 12`,
          intel.workspace,
          resolved.path,
          resolved.name,
        );
        const concrete = rows
          .map(row => ({ path: String(row.path), name: String(row.source) }))
          .filter(ref => isProductionPath(ref.path, allowTests) && (allowTests || !nonProductionSymbol.test(ref.name)))
          .map(target => ({ target, via: `implements ${typeName}` }));
        if (concrete.length) bridge.bridgeCount++;
        implCache.set(key, concrete);
        return concrete;
      }
      implCache.set(key, []);
      return [];
    },
    resolveMember(fromPath: string, typeName: string, memberName: string) {
      if (genericInfraType.test(typeName)) return [];
      const resolved = intel.linker.local(fromPath, typeName);
      if (!resolved || !("path" in resolved)) return [];
      const key = `${resolved.path}#${resolved.name}.${memberName}`;
      const hit = memberCache.get(key);
      if (hit) return hit;
      const impls = bridge.implementers(fromPath, typeName);
      const out: { target: SymbolRef; via: string }[] = [];
      for (const item of impls) {
        const found = intel.linker.member(item.target, memberName);
        for (const ref of found.refs) {
          if (isProductionPath(ref.path, allowTests) && (allowTests || !nonProductionSymbol.test(ref.name))) {
            out.push({ target: ref, via: `${item.via} -> ${ref.name}` });
          }
        }
      }
      const unique = [...new Map(out.map(item => [symbolId(item.target), item])).values()].slice(0, 4);
      memberCache.set(key, unique);
      return unique;
    },
  };
  return bridge;
}

function classifyRole(path: string, name: string, sym: SymbolInfo, methods: SymbolInfo[], domainDeps: number, wantTelemetry = false, wantUi = false): { role: string; weight: number } {
  const lower = `${path} ${name}`.toLowerCase();
  const isTelemetry = telemetryPath.test(path) || telemetrySymbol.test(name);
  if (isTelemetry) return { role: "telemetry / logging", weight: wantTelemetry ? 14 : -25 };
  if (uiAccessorySymbol.test(name)) return { role: "UI presentation part", weight: wantUi ? 10 : -12 };
  if (/(?:discovery|scanner|locator|resolver)/i.test(name)) return { role: "discovery & configuration", weight: 10 };
  if (/(?:registry|catalog|manager|coordinator|orchestrator)/i.test(name)) return { role: "registry & coordination", weight: 12 };
  if (/(?:connection|transport|gateway|protocol|channel|client|socket|stream|httpserver)/i.test(name)) return { role: "transport & connection", weight: 11 };
  if (/(?:requesthandler|handler|router|controller|dispatcher)/i.test(name)) return { role: "request handling", weight: 11 };
  if (/(?:tool|agent|participant|languageModel)/i.test(name) && /contribution|service|impl|provider/i.test(name)) return { role: "tool / agent integration", weight: 10 };
  if (/(?:store|storage|repository|cache|model|session)/i.test(name) && !/picker|view/i.test(name)) return { role: "state & session model", weight: 9 };
  if (/(?:service|engine|runtime)/i.test(name) && !/picker|tip|pet|survey/i.test(name)) return { role: "core service", weight: 13 };
  if (/widget$/i.test(name) && !/pet|picker|find|suggest/i.test(name)) return { role: "interactive host", weight: 10 };
  if (/(?:server)$/i.test(name) && !/editor|form|view|list/i.test(name)) return { role: "server lifecycle", weight: 12 };
  if (/(?:editor|view|panel|form|dialog|command|action)/i.test(name)) return { role: "UI / command surface", weight: 2 };
  if (methods.length >= 6 && domainDeps >= 2) return { role: "domain component", weight: 8 };
  if (lower.includes("/common/") || lower.includes("/core/") || lower.includes("/node/")) return { role: "domain component", weight: 5 };
  return { role: "supporting declaration", weight: 0 };
}

function summarizeResponsibilities(
  cls: SymbolInfo,
  methods: SymbolInfo[],
  deps: { fieldName: string; typeName: string; target: SymbolRef; via: string }[],
  facts: { type: string; detail: string }[],
) {
  const points: string[] = [];
  if (cls.implements?.length) {
    const domainIfaces = cls.implements.filter(i => !/^(?:IDisposable|IWorkbenchContribution|IToolImpl)$/.test(i));
    if (domainIfaces.length) points.push(`Implements ${domainIfaces.slice(0, 3).join(", ")}.`);
  }
  const publicMethods = methods
    .filter(m => !m.name.split(".").at(-1)?.startsWith("_") && !/^(?:dispose|toString|constructor)$/.test(m.name.split(".").at(-1) ?? ""))
    .sort((a, b) => (b.calls.length + b.facts.length * 2) - (a.calls.length + a.facts.length * 2));
  const actionList = publicMethods.slice(0, 5).map(m => m.name.split(".").at(-1)!);
  if (actionList.length) points.push(`Exposes operations including ${actionList.join(", ")}.`);
  const uniqueDepNames = [...new Set(deps.map(d => d.target.name).filter(n => n !== cls.name))];
  if (uniqueDepNames.length) points.push(`Coordinates with ${uniqueDepNames.slice(0, 4).join(", ")}.`);
  const hasState = facts.some(f => f.type === "state" || f.type === "db-write" || f.type === "fs-write");
  const hasValidation = facts.some(f => f.type === "validation" || f.type === "guard" || f.type === "authorization");
  const hasRecovery = facts.some(f => f.type === "catch" || f.type === "retry" || f.type === "cleanup");
  const hasNetwork = facts.some(f => f.type === "network" || f.type === "process");
  const behaviors = [
    hasValidation ? "input/policy checks" : "",
    hasState ? "state or persistence updates" : "",
    hasNetwork ? "network/process boundary calls" : "",
    hasRecovery ? "error handling/cleanup" : "",
  ].filter(Boolean);
  if (behaviors.length) points.push(`Observed behavior includes ${behaviors.join(", ")}.`);
  return { points, actionList };
}

function componentMethodScore(method: SymbolInfo, question: ArchitectureQuestion): number {
  if (method.kind === "constructor") return question.intent === "lifecycle" ? -12 : -1000;
  const leaf = method.name.split(".").at(-1) ?? method.name;
  const lower = leaf.toLowerCase();
  const lifecycle = /(?:start|stop|init|initiali[sz]e|activate|deactivate|shutdown|dispose|close|connect|disconnect|restore|resume)/i.test(leaf);
  const operationMatch = question.actionTerms.some(term => investigationForms(term).some(form => lower.includes(form)));
  const accessor = /^(?:get|is|has|can|should|toString|valueOf|labelFor|equals|hashCode)[A-Z_]/.test(leaf);
  const publicMethod = !leaf.startsWith("_") && !/\bprivate\b/.test(method.signature);
  return Math.min(method.calls.length, 16) * 2 + Math.min(method.facts.length, 20) +
    Number(method.kind === "method") * 4 + Number(publicMethod) * 5 +
    Number(lifecycle && question.intent === "lifecycle") * 12 + Number(operationMatch) * 16 -
    Number(accessor && method.calls.length < 2 && method.facts.length < 2) * 8 -
    Number(leaf.startsWith("_")) * 3;
}

function componentLeadClaims(components: ComponentProfile[], limit: number) {
  const candidates = components.map(component => component.responsibilityEvidence
    .filter(claim => claim.method !== "constructor" && !/^callable at line /.test(claim.method) &&
      !/^Nested callback /.test(claim.statement))
    .map(claim => ({ ...claim, component })));
  const selected: ((typeof candidates)[number][number])[] = [];
  for (let round = 0; selected.length < limit; round++) {
    let added = false;
    for (const claims of candidates) {
      const claim = claims[round];
      if (!claim || selected.length >= limit) continue;
      selected.push(claim);
      added = true;
    }
    if (!added) break;
  }
  return selected;
}

function documentedTestOnly(symbol: SymbolInfo) {
  return /\b(?:for test(?:ing)? use only|test(?:ing)?[- ]only|only (?:used|intended) (?:by|for|in) tests?)\b/i.test(symbol.doc ?? "");
}

interface CandidateComponent {
  ref: SymbolRef;
  cls: SymbolInfo;
  methods: SymbolInfo[];
  role: string;
  score: number;
  deps: { fieldName: string; typeName: string; target: SymbolRef; via: string }[];
  evidence: Evidence;
  profile: ComponentProfile;
}

/** Small exported modules can put the subject in returned members, parameters or
 * captured cells rather than their filenames. Inspect identifiers, never prose or
 * string literals, and require the full subject in one callable contract. */
function contractRoots(intel: Intelligence, question: ArchitectureQuestion, paths: string[], reader: InvestigationEvidence) {
  const covered = new Set<string>(), roots: {path:string;matchingFiles:number}[] = [], refs: SymbolRef[] = [];
  if (paths.length > 96 || !question.subjects.length) return {covered,roots,refs};
  const rows = intel.store.all(`SELECT path,name FROM intel_symbols WHERE workspace_id=? AND kind='function' ORDER BY exported DESC,path,line LIMIT 49`, intel.workspace);
  for (const row of rows.slice(0,48)) {
    const ref = {path:String(row.path),name:String(row.name)};
    if (!isProductionPath(ref.path,isTestFocused(question.focusTags))) continue;
    const file = intel.linker.file(ref.path);
    if (!file?.symbols.some(symbol => symbol.name === ref.name && (symbol.exported || file.exports.some(entry => entry.local === symbol.name)))) continue;
    const vocabulary = new Set(tokens(`${ref.path} ${ref.name} ${reader.vocabulary(ref).join(" ")}`));
    if (topics(vocabulary,question.subjects) !== question.subjects.length) continue;
    for (const subject of question.subjects) covered.add(subject);
    refs.push(ref);
    roots.push({path:posix.dirname(ref.path),matchingFiles:1});
  }
  return {covered,roots,refs};
}

/** Compare separately cited contracts. Sharing a container is a discovery signal;
 * it establishes neither interchangeability nor runtime implementation selection. */
function compareContracts(intel: Intelligence, question: ArchitectureQuestion, roots: {path:string}[]) {
  if (!/\b(?:differ|difference|compare|versus)\b/i.test(question.raw)) return {claims: [] as ArchitectureClaim[], gaps: [] as string[], limited:false};
  const pair = /^how (?:do|does) ([\w-]+) and ([\w-]+) .+ differ/i.exec(question.raw);
  const facets = question.references.length === 2 ? question.references : pair ? [pair[1],pair[2]] : [];
  if (facets.length !== 2) return {claims: [] as ArchitectureClaim[], gaps: [] as string[], limited:false};
  const terms = facets.map(facet => tokens(facet).flatMap(investigationForms));
  const variants = [...new Set(terms.flat())].slice(0,24);
  if (!variants.length) return {claims: [] as ArchitectureClaim[], gaps: [] as string[], limited:false};
  const rows = intel.store.all(`SELECT path,name FROM intel_symbols WHERE workspace_id=? AND kind IN ('function','method')
    AND (${variants.map(() => 'instr(lower(name),?)>0').join(' OR ')}) ORDER BY path,line LIMIT 2001`,intel.workspace,...variants);
  const candidates = rows.slice(0,2000).flatMap(row => {
    const ref = {path:String(row.path),name:String(row.name)};
    if (!isProductionPath(ref.path,isTestFocused(question.focusTags)) ||
      roots.length && !roots.some(root => here(root.path,ref.path)) ||
      !isTelemetryFocused(question.focusTags) && (telemetryPath.test(ref.path) || telemetrySymbol.test(ref.name))) return [];
    const words = new Set(tokens(ref.name)), facet = terms.findIndex(forms => forms.some(form => [...words].some(word => investigationForms(word).includes(form))));
    if (facet < 0) return [];
    const subject = topics(new Set(tokens(ref.path+' '+ref.name)),question.subjects.filter(subject => !terms.some(forms => forms.includes(subject))));
    const leaf = ref.name.split('.').at(-1)!;
    const leafSubjects = topics(new Set(tokens(leaf)),question.subjects.filter(subject => !terms.some(forms => forms.includes(subject))));
    const owner = ref.path+'#'+ref.name.slice(0,ref.name.lastIndexOf('.'));
    return [{ref,facet,owner,score:leafSubjects*32+subject*12-Number(/^_?(?:is|has|can|should)[A-Z]/.test(leaf))*20-Number(uiAccessorySymbol.test(ref.name))*12}];
  });
  const owners = new Map<string,Set<number>>();
  for (const candidate of candidates) {const found=owners.get(candidate.owner)??new Set<number>();found.add(candidate.facet);owners.set(candidate.owner,found);}
  const reader = new InvestigationEvidence(intel), claims:ArchitectureClaim[] = [], gaps:string[] = [];
  for (let facet=0;facet<facets.length;facet++) {
    const ranked=candidates.filter(candidate=>candidate.facet===facet).sort((a,b)=>
      (b.score+Number(owners.get(b.owner)?.size===2)*16)-(a.score+Number(owners.get(a.owner)?.size===2)*16)||a.ref.name.length-b.ref.name.length);
    const lead=ranked.find(candidate=>{const symbol=intel.symbol(candidate.ref);return symbol && (symbol.calls.length>0||symbol.facts.length>0);});
    if (!lead) {gaps.push('No source contract was established for comparison side '+facets[facet]+'.');continue;}
    const observations=behaviorClaims(reader,lead.ref,{terms:tokens(facets[facet]),max:2});
    for (const observation of observations) claims.push({...observation,statement:'For '+facets[facet]+', '+lead.ref.name+': '+observation.statement});
    if (!observations.length) gaps.push('The selected comparison lead '+lead.ref.name+' could not be inspected within the source budget.');
  }
  if(claims.length) gaps.push('The compared source contracts are separate observations. Equivalent behavior and runtime selection are not established.');
  return {claims,gaps,limited:rows.length>2000||reader.limited};
}

/**
 * Discover architecturally significant domain components in the matched roots using functional signals
 * (concrete implementations of domain interfaces, method behavioral density, inter-component service
 * dependencies, and domain role diversity) rather than raw incoming edge counts.
 */
function discoverComponents(
  intel: Intelligence,
  question: ArchitectureQuestion,
  roots: { path: string; matchingFiles: number }[],
  bridge: InterfaceBridge,
): { components: CandidateComponent[]; serviceEdges: ArchitectureEdge[]; evidenceLimited: boolean } {
  const allowTests = isTestFocused(question.focusTags);
  const wantTelemetry = isTelemetryFocused(question.focusTags);
  const wantUi = isUiFocused(question.focusTags);
  const subjects = question.subjects;
  const candidateFiles = new Set<string>();
  const pathsSmall = Number(intel.store.get("SELECT count(*) AS n FROM intel_files WHERE workspace_id=?",intel.workspace)?.n) <= 96;
  const contractReader = new InvestigationEvidence(intel);

  for (const root of roots.slice(0, 4)) {
    const prefix = root.path === "." ? "" : `${root.path}/`;
    // Rank candidate files by behavioral density (symbol_count) rather than alphabetical path length,
    // so substantial domain services/models/handlers are sampled before thin helper files.
    const rows = intel.store.all(
      `SELECT path FROM intel_files WHERE workspace_id=? AND path>=? AND path<? ORDER BY
        CASE
          WHEN instr(path,'/test/')>0 OR instr(path,'.test.')>0 OR instr(path,'.spec.')>0 THEN 4
          WHEN instr(path,'/common/')>0 OR instr(path,'/core/')>0 OR instr(path,'/node/')>0 OR instr(path,'/discovery/')>0 OR instr(path,'/services/')>0 THEN 0
          WHEN instr(path,'/browser/widget/chatContentParts/')>0 OR instr(path,'/telemetry/')>0 THEN 3
          ELSE 1
        END, symbol_count DESC, path LIMIT ?`,
      intel.workspace,
      prefix,
      prefix + "\uffff",
      Math.ceil(budgets.rootFiles / Math.max(1, Math.min(roots.length, 3))),
    );
    for (const row of rows) {
      const p = String(row.path);
      if (isProductionPath(p, allowTests)) candidateFiles.add(p);
    }
  }

  if (wantTelemetry && !wantUi) {
    // Also surface telemetry files matching any subject when telemetry is explicitly asked about
    for (const subject of subjects.slice(0, 2)) {
      const tRows = intel.store.all(
        `SELECT path FROM intel_files WHERE workspace_id=? AND instr(lower(path),?)>0 LIMIT 40`,
        intel.workspace,
        subject,
      );
      for (const row of tRows) {
        const p = String(row.path);
        if (isProductionPath(p, allowTests) && telemetryPath.test(p)) candidateFiles.add(p);
      }
    }
  }

  // Also include files implementing domain interfaces whose names match the subject (prioritizing concise core interface names like IChatService, IMcpRegistry)
  for (const subject of subjects.slice(0, 2)) {
    const implRows = intel.store.all(
      `SELECT DISTINCT path, target FROM intel_edges WHERE workspace_id=? AND kind='implements'
        AND instr(lower(target),?)>0 ORDER BY length(target), path LIMIT 80`,
      intel.workspace,
      subject,
    );
    for (const row of implRows) {
      const p = String(row.path);
      if (isProductionPath(p, allowTests)) candidateFiles.add(p);
    }
  }

  const rawCandidates: Omit<CandidateComponent, "profile">[] = [];
  const allDomainIds = new Set<string>();

  for (const path of candidateFiles) {
    const file = intel.linker.file(path);
    if (!file) continue;
    const isTelemetryFile = telemetryPath.test(path);
    if (isTelemetryFile && !wantTelemetry) continue;

    for (const sym of file.symbols) {
      const exported = sym.exported || file.exports.some(entry => entry.local === sym.name);
      const contractMethods = sym.kind === "function" && exported
        ? contractReader.describe({ path, name: sym.name }).filter(scope => scope.relation === "returned")
        : [];
      if (sym.kind !== "class" && !(sym.kind === "function" && exported && (sym.calls.length || sym.facts.length || contractMethods.length))) continue;
      if (!allowTests && nonProductionSymbol.test(sym.name)) continue;
      if (!wantTelemetry && telemetrySymbol.test(sym.name)) continue;
      if (!wantUi && uiAccessorySymbol.test(sym.name)) continue;

      const methods = sym.kind === "class"
        ? file.symbols.filter(s => s.container === sym.name && (s.kind === "method" || s.kind === "constructor"))
        : sym.kind === "function" && contractMethods.length
          ? [sym, ...contractMethods.flatMap(scope => file.symbols.filter(item => item.line === scope.source.line && item.container === sym.name &&
            (item.kind === "method" || item.kind === "function" || item.kind === "variable")))]
          : [sym];
      const totalCalls = methods.reduce((sum, m) => sum + m.calls.length, 0);
      const totalFacts = methods.reduce((sum, m) => sum + m.facts.length, 0);
      if (totalCalls === 0 && totalFacts === 0 && !(sym.implements?.length)) continue;

      const deps: { fieldName: string; typeName: string; target: SymbolRef; via: string }[] = [];
      for (const [fieldName, typeName] of Object.entries(sym.fields ?? {})) {
        if (genericInfraType.test(typeName)) continue;
        const resolved = bridge.implementers(path, typeName);
        for (const item of resolved.slice(0, 2)) {
          if (item.target.name === sym.name && item.target.path === path) continue;
          if (!wantTelemetry && (telemetrySymbol.test(item.target.name) || telemetryPath.test(item.target.path))) continue;
          if (!wantUi && uiAccessorySymbol.test(item.target.name)) continue;
          deps.push({ fieldName, typeName, target: item.target, via: item.via });
        }
      }

      const nameTokens = new Set(tokens(sym.name));
      const pathTokens = new Set(tokens(path));
      const nameHit = topics(nameTokens, subjects);
      const pathHit = topics(pathTokens, subjects);
      const wideHit = question.repositoryWide ? 1 : 0;
      const contractHit = pathsSmall && sym.kind === "function" ? topics(new Set(tokens(contractReader.vocabulary({path,name:sym.name}).join(" "))), subjects) : 0;
      if (!nameHit && !pathHit && !wideHit && !contractHit) continue;

      const domainDeps = deps.filter(d => topics(new Set(tokens(`${d.target.name} ${d.target.path}`)), subjects) > 0).length;
      const { role, weight: roleWeight } = classifyRole(path, sym.name, sym, methods, domainDeps, wantTelemetry, wantUi);
      if (roleWeight < 0 && !wantTelemetry && !wantUi) continue;

      const implementsDomain = (sym.implements ?? []).some(iface => topics(new Set(tokens(iface)), subjects) > 0);
      const conciseDomainName = tokens(sym.name).length <= 3 && nameHit > 0;
      const isSecondarySideFeature = /(?:Tip|Pet|Debug|Survey|Tour|Walkthrough|Badge|Achievement|Welcome|Banner|VoiceTarget|Entitlement)/i.test(sym.name);
      const depthPenalty = Math.max(0, path.split("/").length - 6) * 0.8;
      const layerBonus = /\/(?:common|core|node|server|services)\//.test(path) ? 5 : /\/browser\//.test(path) ? 1 : 0;
      const score =
        roleWeight +
        (nameHit * 6 + pathHit * 3 + contractHit * 3 || wideHit * 2) +
        (conciseDomainName ? 6 : 0) +
        (implementsDomain ? 10 : 0) +
        Math.min(12, domainDeps * 3.5) +
        Math.min(10, Math.log2(totalCalls + 1) * 1.6) +
        Math.min(8, Math.log2(totalFacts + 1) * 1.4) +
        Math.min(6, Math.log2(methods.length + 1) * 1.2) +
        layerBonus -
        (isSecondarySideFeature ? 14 : 0) -
        depthPenalty;

      const ref = { path, name: sym.name };
      allDomainIds.add(symbolId(ref));
      rawCandidates.push({ ref, cls: sym, methods, role, score, deps, evidence: intel.evidence(path, sym.line) });
    }
  }

  // Boost components that are depended on by other discovered components in the same subsystem!
  const inboundDomainDeps = new Map<string, number>();
  for (const item of rawCandidates) {
    const seenTargets = new Set<string>();
    for (const dep of item.deps) {
      const id = symbolId(dep.target);
      if (seenTargets.has(id)) continue;
      seenTargets.add(id);
      inboundDomainDeps.set(id, (inboundDomainDeps.get(id) ?? 0) + 1);
    }
  }
  for (const item of rawCandidates) {
    const inbound = inboundDomainDeps.get(symbolId(item.ref)) ?? 0;
    item.score += Math.min(14, inbound * 4);
  }

  // A broad shared subject (e.g. parcel) cannot outweigh a second, specific
  // subject (e.g. memoization) merely through method count or role bonuses.
  const coverage = (item: typeof rawCandidates[number]) => topics(new Set(tokens(`${item.ref.path} ${item.ref.name} ${pathsSmall ? contractReader.vocabulary(item.ref).join(" ") : ""}`)), subjects);
  const strongestCoverage = Math.max(0, ...rawCandidates.map(coverage));
  const focusedCandidates = pathsSmall && strongestCoverage > 1 ? rawCandidates.filter(item => coverage(item) === strongestCoverage) : rawCandidates;
  focusedCandidates.sort((a, b) => b.score - a.score || a.ref.path.localeCompare(b.ref.path));

  // Select diverse roles so we explain discovery + registry + connection + request handling + tools, not 6 UI editors.
  const selected: CandidateComponent[] = [];
  const scopedEvidence = new InvestigationEvidence(intel);
  const roleCounts = new Map<string, number>();
  const seenNames = new Set<string>();
  for (const item of focusedCandidates) {
    if (seenNames.has(item.ref.name)) continue;
    const rc = roleCounts.get(item.role) ?? 0;
    if (rc >= 2 && selected.length >= 3) continue;
    const relevantMethods = item.methods.filter(method => isTestFocused(question.focusTags) || !documentedTestOnly(method));
    const allFacts = relevantMethods.flatMap(m => m.facts);
    const { points, actionList } = summarizeResponsibilities(item.cls, relevantMethods, item.deps, allFacts);
    const responsibilityEvidence: (ArchitectureClaim & { method: string })[] = [];
    // Constructor assignments describe injection and registration. They are not
    // the default explanation of component behavior; lifecycle inquiries can use
    // them as a lower-priority initialization lead.
    const hasLifecycleOperation = relevantMethods.some(method => method.kind !== "constructor" &&
      /(?:start|stop|init|initiali[sz]e|activate|deactivate|shutdown|dispose|close|connect|disconnect|restore|resume)/i
        .test(method.name.split(".").at(-1) ?? method.name));
    const behaviorMethods = relevantMethods.filter(method => method.kind !== "constructor" ||
      question.intent === "lifecycle" && !hasLifecycleOperation).sort((a, b) =>
      componentMethodScore(b, question) - componentMethodScore(a, question) || a.line - b.line);
    for (const method of behaviorMethods.slice(0, 4)) {
      const methodName = method.name.split(".").at(-1) ?? method.name;
      const composed = behaviorClaims(scopedEvidence, { path: item.ref.path, name: method.name },
        { max: 5, terms: question.actionTerms });
      if (composed.length) {
        responsibilityEvidence.push(...composed);
        if (responsibilityEvidence.length >= 3) break;
        continue;
      }
      // Reuse the same scope-bearing observations as workflow reconstruction.
      // An early return in a registered callback is not an exit of its owner.
      const observations = scopedEvidence.inspect({ path: item.ref.path, name: method.name });
      for (const observation of observations.filter(item => !item.callback && (item.kind === "throw" || item.kind === "return" ||
        /(?:send|invoke|emit|write|save|cancel|reject|dispose|connect|start|register)/i.test(item.expression))).slice(0, 2)) {
        const scope = observationScope(observation);
        responsibilityEvidence.push({ method: methodName, statement: `${methodName}: ${scope ? scope + ", " : ""}${
          observation.kind === "call" ? "calls" : observation.kind === "throw" ? "throws" : observation.kind === "write" ? "assigns" : "returns"} ${observation.expression}`, basis: "extracted",
          evidence: [observation.source, ...observation.conditions.map(item => item.source),
            ...observation.registrationConditions.map(item => item.source), ...observation.boundaries.map(item => item.source),
            ...observation.registrationBoundaries.map(item => item.source)] });
        if (responsibilityEvidence.length >= 3) break;
      }
      if (responsibilityEvidence.length >= 3) break;
      if (responsibilityEvidence.length < 3) for (const edge of intel.outgoing({ path: item.ref.path, name: method.name }).filter(edge =>
        edge.targetPath && allDomainIds.has(symbolId({ path: edge.targetPath, name: edge.target })) &&
        (edge.resolution === "resolved" || edge.resolution === "inferred")).slice(0, 1)) {
        responsibilityEvidence.push({ method: methodName,
          statement: `${methodName} has a ${edge.resolution === "inferred" ? "possible " : "source-linked "}call to ${edge.target}.`,
          basis: edge.resolution === "resolved" ? "extracted" : "derived", evidence: [intel.evidence(edge.path, edge.line)] });
        if (responsibilityEvidence.length >= 3) break;
      }
      if (responsibilityEvidence.length >= 3) break;
    }
    const uniqueDeps = [...new Set(item.deps.map(d => d.target.name).filter(n => n !== item.ref.name))].slice(0, 6);
    const profile: ComponentProfile = {
      id: symbolId(item.ref),
      name: item.ref.name,
      path: item.ref.path,
      role: item.role,
      implements: (item.cls.implements ?? []).slice(0, 4),
      summary: responsibilityEvidence[0]?.statement ?? `${item.ref.name} (${item.role}): ${points[0] ?? `Declares ${item.methods.length} operations.`}`,
      responsibilities: responsibilityEvidence.length ? responsibilityEvidence.map(claim => claim.statement) : points,
      responsibilityEvidence,
      keyMethods: actionList,
      dependencies: uniqueDeps,
      evidence: item.evidence,
      basis: "derived",
    };
    selected.push({ ...item, profile });
    roleCounts.set(item.role, rc + 1);
    seenNames.add(item.ref.name);
    if (selected.length >= budgets.components) break;
  }

  // Build service-level dependency edges between selected components (or into concrete domain services)
  const selectedIds = new Set(selected.map(c => symbolId(c.ref)));
  const serviceEdges: ArchitectureEdge[] = [];
  const seenServiceEdges = new Set<string>();
  for (const comp of selected) {
    for (const dep of comp.deps) {
      const targetId = symbolId(dep.target);
      const inDomain = selectedIds.has(targetId) || allDomainIds.has(targetId);
      if (!inDomain) continue;
      const key = `${symbolId(comp.ref)}->${targetId}`;
      if (seenServiceEdges.has(key)) continue;
      seenServiceEdges.add(key);
      if (comp.evidence.blob && intel.blob(dep.target.path)) {
        serviceEdges.push({
          from: symbolId(comp.ref),
          to: targetId,
          kind: "service-dependency",
          resolution: "inferred",
          detail: `via field .${dep.fieldName} (${dep.via})`,
          source: comp.evidence,
        });
      }
    }
  }

  return { components: selected, serviceEdges, evidenceLimited: scopedEvidence.limited };
}

/**
 * Goal-directed workflow reconstruction for behavioral questions like
 * "What happens when a user sends a chat message?"
 * Finds functional entry/orchestration methods (penalizing telemetry/smoke tests/metadata),
 * then follows direct calls + interface-bridged service calls into a connected sequence of stages.
 */
function reconstructWorkflow(
  intel: Intelligence,
  question: ArchitectureQuestion,
  roots: { path: string; matchingFiles: number }[],
  components: CandidateComponent[],
  bridge: InterfaceBridge,
): { stages: WorkflowStage[]; edges: ArchitectureEdge[]; gaps: string[]; visited: number; edgesExamined: number; limited: boolean; candidatesConsidered?: number; lookaheadEdgesExamined?: number; selection?: { symbol: string; priority: number }[] } {
  const gaps: string[] = [];
  const empty = () => ({ stages: [], edges: [], gaps, visited: 0, edgesExamined: 0, limited: false });
  const actions = question.actionTerms;
  if (!actions.length) {
    gaps.push("The question did not establish an operation to investigate. Specify an operation or choose a source declaration.");
    return empty();
  }
  const allowTests = isTestFocused(question.focusTags), wantTelemetry = isTelemetryFocused(question.focusTags);
  const actionHit = (name: string) => tokens(name).filter(word => actions.includes(word)).length;
  const operationAliasHit = (name: string) => tokens(name).filter(word => {
    const operation = operationOf(word);
    return operation ? question.operations.includes(operation) : false;
  }).length;
  // Query aliases (shutdown, stopping, unsubscription) map to canonical actions;
  // candidate source names must use the same mapping at every selection site.
  const primaryHit = operationAliasHit;
  const subjectHit = (path: string, name: string) => topics(new Set(tokens(`${path} ${name}`)), question.subjects);
  const failure = ["fail", "timeout", "disconnect"].some(operation => question.operations.includes(operation)) ||
    question.operations.includes("handle") && question.targets.some(word => /^(?:expired|expire|failure|failed|error|timeout|disconnected)$/.test(word));
  const recoveryFacts = new Set(["catch", "throw", "cleanup", "retry"]);
  const candidateEvidence = new InvestigationEvidence(intel);
  const evidenceReader = new InvestigationEvidence(intel);
  const failureTerms = new Set(question.operation === "disconnect" ? ["disconnect", "disconnected", "stopped", "closed", "error", "failed"] :
    question.operation === "timeout" || question.targets.some(term => operationOf(term) === "timeout") ? ["timeout", "expired", "expire", "expiration"] : ["fail", "failed", "failure", "error", "exception"]);
  const concurrentOperations = new Set([...question.conditionTerms, ...question.targets].map(operationOf).filter(operation => operation && !question.operations.includes(operation)));
  const candidates = new Map<string, { ref: SymbolRef; sym: SymbolInfo; score: number; callable?: string; readPaths?: number; failureSites?: number[]; failureFit?: number; eventCallback?: boolean; focusSites?: number[] }>();
  const componentPrior = new Map(components.map(component => [symbolId(component.ref), Math.min(24, Math.max(0, component.score / 3))]));
  let limited = false;
  const consider = (ref: SymbolRef, boundaryScore = 0) => {
    const id = symbolId(ref);
    if (candidates.has(id) || !isProductionPath(ref.path, allowTests)) return;
    const sym = intel.symbol(ref);
    if (!sym || !["method", "function", "handler", ...((failure || question.operations.includes("create") || question.intent === "startup") ? ["constructor"] : [])].includes(sym.kind)) return;
    if (!allowTests && nonProductionSymbol.test(sym.name)) return;
    if (!wantTelemetry && (telemetryPath.test(ref.path) || telemetrySymbol.test(sym.name))) return;
    const returnedOperations = sym.kind === "function"
      ? candidateEvidence.describe(ref).filter(scope => scope.relation === "returned") : [];
    const exposed = returnedOperations.filter(scope => actionHit(scope.name))
      .sort((a,b) => actionHit(b.name) - actionHit(a.name));
    const invocationFactory = question.operations.includes("invoke") && subjectHit(ref.path, sym.name) > 0 && returnedOperations.length > 0;
    if (!exposed.length && invocationFactory) exposed.push(returnedOperations[0]);
    const callable = exposed[0]?.name;
    const leadName = callable ?? sym.name;
    const hits = actionHit(leadName);
    const recovery = failure && (sym.facts.some(f => recoveryFacts.has(f.type) || f.type === "guard" && [...failureTerms].some(term => tokens(f.detail).includes(term)) || f.type === "event-listen" && /error|exit|close/i.test(f.detail)) ||
      sym.calls.some(call => /(?:^|\.)(?:reject|cancelAllRequests)$/.test(call.chain) || call.isNew && /(?:Error|Exception)$/.test(call.chain)));
    const targetHit = targetSignals(ref, sym, question);
    const conditionFit = question.conditionTerms.length
      ? targetSignals(ref, sym, { ...question, targets: question.conditionTerms }) : 0;
    const construction = sym.kind === "constructor" && (question.operations.includes("create") || question.intent === "startup") && sym.calls.length > 0;
    const restores = ["restore", "load"].includes(question.operation ?? "") && sym.facts.some(fact => fact.type === "db-read" || fact.type === "fs-read") &&
      !sym.facts.some(fact => ["db-write", "fs-write", "state"].includes(fact.type));
    const concurrent = failure && tokens(sym.name).some(word => concurrentOperations.has(operationOf(word)));
    const phaseTerms = new Set(question.conditionTerms);
    const phaseMatch = phaseTerms.size > 0 && tokens(`${sym.name} ${sym.calls.map(call => call.chain).join(" ")} ${sym.facts.map(fact => fact.detail).join(" ")}`).some(word => phaseTerms.has(word));
    const cancellationRegistration = question.operation === "cancel" && phaseMatch && (() => {
      const observations = candidateEvidence.inspect(ref);
      const registration = observations.find(item => item.kind === "call" &&
        /(?:addEventListener|\.on|\.once|\.subscribe)$/.test(item.expression) &&
        question.subjects.some(subject => tokens(item.invocation ?? item.expression).includes(subject)) &&
        (item.arguments ?? []).flatMap(tokens).some(word => operationOf(word) === "cancel"));
      if (!registration) return undefined;
      if (registration.callbackTargetSite === undefined) return undefined;
      const callback = observations.find(item => item.callback && item.kind === "call" &&
        /(?:reject|cancel|abort|fail)/i.test(item.expression) &&
        item.callableSite === registration.callbackTargetSite);
      return callback ? registration.site : undefined;
    })();
    const phaseLead = typeof cancellationRegistration === "number";
    if (!hits && !recovery && !construction && !restores && !concurrent && !invocationFactory && !phaseLead) return;
    const subject = subjectHit(ref.path, ref.name) || topics(new Set(tokens(sym.calls.map(call => call.chain).join(" "))), question.subjects) ||
      (callable ? topics(new Set(tokens(candidateEvidence.vocabulary(ref).join(" "))),question.subjects) : 0);
    if (!subject && !question.repositoryWide) return;
    // Failure investigations with a concurrent phase (for example "during a
    // tool invocation") require a source lead that also touches that phase. A
    // generic error in the same subsystem is not an answer to the condition.
    if (failure && question.conditionTerms.length && !conditionFit && !hits && !phaseLead) return;
    const short = leadName.split(".").at(-1) ?? leadName;
    const predicate = /^_?(?:can|is|has|should|supports?)[A-Z]/.test(short);
    const exactOperation = actionHit(short) > 0;
    const headOperation = operationOf(tokens(short)[0] ?? "");
    const operationPrefix = !!headOperation && question.operations.includes(headOperation);
    const userBoundary = /^(?:_?acceptInput|_?handleSubmit|submit|sendMessage|cancelCurrentRequest|deleteSession|removeHistoryEntry|restoreSession|loadSession)/i.test(short);
    const interactiveHost = /(?:Widget|Controller|Page|Screen|Form|Composer)$/.test(sym.container ?? "") && /(?:browser|client|ui|frontend)/i.test(ref.path);
    const supportPenalty = /(?:Support|Helper|Utility|Utilities|Cache)$/.test(sym.container ?? "") ? 18 : 0;
    const failureTokens = new Set(tokens(`${sym.calls.map(call => call.chain).join(" ")} ${sym.facts.map(fact => fact.detail).join(" ")}`));
    const failureMatch = failure && [...failureTerms].some(term => failureTokens.has(term));
    const concurrentHit = failure && concurrentOperations.size > 0 && tokens(short).some(word => concurrentOperations.has(operationOf(word)));
    const phaseMismatch = failure && concurrentOperations.size > 0 && headOperation && ["start", "create", "activate", "stop"].includes(headOperation) && !concurrentOperations.has(headOperation);
    const privateName = short.startsWith("_") || /^(?:private|protected)\b/.test(sym.signature);
    const nameTerms = tokens(short), matchedName = new Set([...actions, ...question.targets, ...question.subjects]);
    const extraNameTerms = nameTerms.filter(word => !matchedName.has(word) && !["async", "internal"].includes(word)).length;
    const componentScore = sym.container ? componentPrior.get(symbolId({path:ref.path,name:sym.container})) ?? 0 : 0;
    const score = boundaryScore + componentScore - (!sym.calls.length && !sym.facts.length ? 28 : 0) - (privateName ? 14 : 0) - Math.min(18, extraNameTerms * 5) + (concurrentHit ? 48 : 0) - (phaseMismatch ? 32 : 0) + (primaryHit(short) ? 16 : 0) + (operationPrefix ? 56 : operationAliasHit(short) ? 20 : exactOperation ? 12 : hits ? 6 : 0) + subject * 6 +
      targetHit * 9 + conditionFit * 14 + (userBoundary ? 10 : 0) + (interactiveHost && exactOperation ? 4 : 0) + (recovery ? 8 : 0) +
      (failureMatch ? 24 : 0) + (invocationFactory ? 28 : 0) + (phaseLead ? 32 + Math.min(12, phaseTerms.size * 3) : 0) + Math.min(10, Math.log2(sym.calls.length + sym.facts.length + 1) * 2) -
      (predicate ? 30 : 0) - supportPenalty - (sym.kind === "constructor" ? 8 : 0);
    candidates.set(id, { ref, sym, score, callable, ...(typeof cancellationRegistration === "number" ? { eventCallback: true, focusSites: [cancellationRegistration] } : {}) });
  };
  for (const component of components) for (const method of component.methods) consider({ path: component.ref.path, name: method.name });
  // Every dynamic disjunction is nonempty and every value is bound. No operation means an explicit stop above.
  const actionRoots = [...new Set([...actions, ...question.conditionTerms, ...[...concurrentOperations].flatMap(operation => operation ? operationTerms(operation) : []),
    ...(["restore", "load"].includes(question.operation ?? "") ? ["get", "read", "fetch"] : [])])].slice(0, 36);
  const regions = roots.length ? roots.slice(0, 4) : question.repositoryWide ? [{ path: "" }] : [];
  for (const root of regions) {
    const prefix = root.path === "." || !root.path ? "" : `${root.path}/`;
    const nameFilter = actionRoots.map(() => "instr(lower(name),?)>0").join(" OR ");
    // Do not let short names and alphabetically early utilities consume the entire shortlist.
    // Project metadata first, then hydrate a bounded, operation-diverse selection. Failure
    // evidence may live in an ordinary method or constructor rather than a named handler.
    const rows = intel.store.all(`SELECT path,name,kind,summary FROM intel_symbols WHERE workspace_id=? AND path>=? AND path<?
      AND kind IN ('method','function','handler'${failure ? ",'constructor'" : ""}) AND (${nameFilter}${failure ? " OR instr(summary,'catch')>0 OR instr(summary,'throw')>0 OR instr(summary,'guard')>0 OR kind='constructor'" : ""})
      ORDER BY path,line LIMIT 2001`, intel.workspace, prefix, prefix + "\uffff", ...actionRoots);
    limited ||= rows.length > 2000;
    const projected = rows.slice(0, 2000).filter(row => isProductionPath(String(row.path), allowTests)).map(row => {
      const name = String(row.name), leaf = tokens(name.split(".").at(-1) ?? name);
      const requested = leaf.some(word => question.operations.includes(operationOf(word) ?? ""));
      const targets = question.targets.filter(target => leaf.includes(target)).length;
      return { row, score: Number(requested) * 16 + targets * 8 + Number(concurrentOperations.has(operationOf(leaf[0] ?? ""))) * 12 +
        Number(failure && /catch|throw|guard/.test(String(row.summary))) * 4 };
    }).sort((a,b) => b.score - a.score || String(a.row.path).localeCompare(String(b.row.path)) || String(a.row.name).localeCompare(String(b.row.name)));
    limited ||= projected.length > 320;
    for (const {row} of projected.slice(0, 320)) consider({ path: String(row.path), name: String(row.name) });
  }
  // Registration handlers are behavioral boundaries even when a framework assigned them a generic name.
  for (const root of regions.slice(0, 4)) {
    const prefix = root.path === "." || !root.path ? "" : `${root.path}/`;
    const rows = intel.store.all(`SELECT name,type,path,target_path,target FROM intel_entries WHERE workspace_id=?
      AND target_path<>'' AND path>=? AND path<? ORDER BY path,line LIMIT 160`, intel.workspace, prefix, prefix + "\uffff");
    limited ||= rows.length >= 160;
    for (const row of rows) {
      const entryText = `${row.name} ${row.type} ${row.path} ${row.target_path} ${row.target}`;
      if (!question.repositoryWide && !topics(new Set(tokens(entryText)), question.subjects)) continue;
      const ref = { path: String(row.target_path), name: String(row.target) };
      const httpMethod = /^(GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS)\b/i.exec(String(row.name))?.[1].toUpperCase();
      const methodOperation = httpMethod === "DELETE" ? "delete" : httpMethod === "POST" ? "create" : undefined;
      consider(ref, 24 + (question.operations.includes(methodOperation ?? "") ? 24 : 0) + (String(row.type).includes("route") ? 4 : 0));
    }
  }
  // A requested method can sit behind a wrapper with a different verb (for example sendOrder -> submitOrder).
  // Add only subject-local operation entry candidates that perform linked work; caller edges still determine transitions.
  if (roots.length) for (const root of roots.slice(0, 4)) {
    const prefix = root.path === "." ? "" : `${root.path}/`;
    const rows = intel.store.all(`SELECT path,name FROM intel_symbols WHERE workspace_id=? AND path>=? AND path<?
      AND kind IN ('method','function','handler') ORDER BY exported DESC,path,line LIMIT 180`, intel.workspace, prefix, prefix + "\uffff");
    limited ||= rows.length >= 180;
    for (const row of rows) {
      const ref = { path: String(row.path), name: String(row.name) }, sym = intel.symbol(ref);
      if (!sym || !isProductionPath(ref.path, allowTests)) continue;
      const short = ref.name.split(".").at(-1) ?? ref.name;
      const operationLead = primaryHit(short) > 0 && subjectHit(ref.path, ref.name) > 0;
      const primaryEntry = /^(?:acceptInput|_acceptInput|sendRequest|submit|handleRequest|dispatch|invoke|execute|cancel|cancelCurrentRequest|delete|remove|restore|load)/i.test(short);
      const connected = sym.calls.length > 0 || sym.facts.some(fact => ["state", "db-write", "fs-write", "network", "event-emit", "throw", "catch", "cleanup"].includes(fact.type));
      if (operationLead && primaryEntry && connected) consider(ref);
    }
  }
  const ranked = [...candidates.values()].sort((a, b) => b.score - a.score || symbolId(a.ref).localeCompare(symbolId(b.ref)));
  let lookaheadEdgesExamined = 0;
  // Restoring saved state requires finding its input, whereas loading supplied data
  // can begin after the read. Probe concrete call paths to object-specific reads.
  // This prioritizes evidence to inspect; a read-like name never proves persistence.
  const persistedRestore = ["restore", "load"].includes(question.operation ?? "") && tokens(question.raw).some(word => operationOf(word) === "save");
  if (persistedRestore) {
    for (const candidate of ranked.slice(0, 32)) {
      const frontier = [{ ref: candidate.ref, depth: 0 }], seen = new Set<string>();
      let examined = 0, best = 0;
      while (frontier.length && seen.size < 16 && examined < 96) {
        const item = frontier.shift()!, id = symbolId(item.ref);
        if (seen.has(id)) continue;
        seen.add(id);
        const symbol = intel.symbol(item.ref);
        if (!symbol) continue;
        const stored = intel.outgoing(item.ref);
        for (const call of symbol.calls) {
          if (++examined > 96) break;
          lookaheadEdgesExamined++;
          const member = call.chain.split(".").at(-1)!;
          const read = tokens(member).some(word => operationOf(word) === "read");
          if (!actionHit(member) && !read) continue;
          const offered = stored.filter(edge => edge.kind === "calls" && edge.site === call.site && edge.targetPath &&
            ["resolved", "inferred"].includes(edge.resolution));
          const targets = offered.length === 1 ? [{ path: offered[0].targetPath, name: offered[0].target }] :
            call.type ? bridge.resolveMember(item.ref.path, call.type, member).map(entry => entry.target) : [];
          if (targets.length !== 1) continue;
          const target = targets[0], info = intel.symbol(target);
          if (!info || !isProductionPath(target.path, allowTests) || telemetrySymbol.test(target.name) && !wantTelemetry) continue;
          if (read && targetSignals(target, info, question) > 0) best = Math.max(best, 3 - item.depth);
          if (item.depth < 2) frontier.push({ ref: target, depth: item.depth + 1 });
        }
      }
      candidate.readPaths = best;
      if (best) candidate.score += 36 + best * 8;
    }
    ranked.sort((a,b) => b.score - a.score || symbolId(a.ref).localeCompare(symbolId(b.ref)));
  }
  if (!failure && question.intent === "workflow") {
    // A bounded look-ahead asks whether a lead reaches an operation on another
    // domain component. Shared vocabulary and a high call count cannot establish
    // that connection. Candidate dispatch remains explicitly inferred downstream.
    for (const candidate of ranked.slice(0, 16)) {
      const frontier = [{ref:candidate.ref, depth:0}], seen = new Set<string>();
      let examined = 0, best = 0;
      while (frontier.length && seen.size < 12 && examined < 96) {
        const item = frontier.shift()!, id = symbolId(item.ref);
        if (seen.has(id)) continue;
        seen.add(id);
        const symbol = intel.symbol(item.ref);
        if (!symbol) continue;
        const stored = intel.outgoing(item.ref);
        for (const call of symbol.calls) {
          if (++examined > 96) break;
          lookaheadEdgesExamined++;
          if (!actionHit(call.chain)) continue;
          const member = call.chain.split(".").at(-1)!;
          const edges = stored.filter(edge => edge.site === call.site && edge.targetPath && ["resolved", "inferred"].includes(edge.resolution));
          const targets = edges.length === 1 ? [{path:edges[0].targetPath,name:edges[0].target}] :
            call.type ? bridge.resolveMember(item.ref.path,call.type,member).map(item => item.target) : [];
          if (targets.length !== 1) continue;
          const target = targets[0], info = intel.symbol(target);
          if (!info || !isProductionPath(target.path,allowTests) || telemetrySymbol.test(target.name) && !wantTelemetry) continue;
          if (targetSignals(target,info,question) > 0 && subjectHit(target.path,target.name) > 0 && info.container !== candidate.sym.container)
            best = Math.max(best, 24 - item.depth * 6);
          if (item.depth < 2) frontier.push({ref:target,depth:item.depth+1});
        }
      }
      candidate.score += best;
    }
    ranked.sort((a,b) => b.score - a.score || symbolId(a.ref).localeCompare(symbolId(b.ref)));
  }
  if (failure) {
    const failureEvidence = new InvestigationEvidence(intel);
    const terms = [...failureTerms];
    for (const candidate of ranked.slice(0, 32)) {
      const outcomes = failureObservations(failureEvidence.inspect(candidate.ref), terms);
      if (!outcomes.length) continue;
      candidate.failureSites = [...new Set(outcomes.map(item => item.site))];
      candidate.failureFit = outcomes.reduce((score, item) => score +
        Number(item.conditions.length > 0) * 2 + Number(item.boundaries.some(boundary => boundary.kind === "catch handler")) +
        Number(tokens(`${item.expression} ${item.invocation ?? ""}`).some(word => terms.includes(word))), 0);
    }
    // Relevant source outcomes sort ahead of broad dispatchers containing generic recovery code.
    ranked.sort((a, b) => Number(Boolean(b.failureSites?.length)) - Number(Boolean(a.failureSites?.length)) ||
      (b.failureFit ?? 0) - (a.failureFit ?? 0) || b.score - a.score || symbolId(a.ref).localeCompare(symbolId(b.ref)));
    limited ||= failureEvidence.limited;
  }
  if (!ranked.length) {
    gaps.push(`No source entry was established for the requested ${question.operation ?? "operation"} in this scope.`);
    return { ...empty(), limited };
  }
  const upstreamChain: { caller: SymbolRef; callee: SymbolRef; edge: Edge }[] = [];
  const lifecycleCandidates = question.intent === "lifecycle" && question.operations.length > 1
    ? question.operations.map(operation => ranked.find(candidate => tokens(candidate.ref.name).some(word => operationOf(word) === operation)))
      .filter((candidate): candidate is typeof ranked[number] => Boolean(candidate))
    : [];
  const lifecycleLeads = [...new Map(lifecycleCandidates.map(candidate => [symbolId(candidate.ref), candidate])).values()];
  // Anchor at a public operation on a discovered domain component before
  // recovering its source-linked callers. A UI wrapper alone can dead-end at
  // a dynamic callback while a service contract exposes the requested operation.
  const domainLead = !failure && question.intent === "workflow" ? components.filter(component =>
    ["core service", "request handling", "tool / agent integration"].includes(component.role)).flatMap(component => {
      const methods = ranked.filter(candidate => candidate.ref.path === component.ref.path && candidate.sym.container === component.ref.name &&
        !candidate.sym.name.split(".").at(-1)!.startsWith("_") && !/^(?:private|protected)\b/.test(candidate.sym.signature) &&
        primaryHit(candidate.sym.name.split(".").at(-1)!) && targetSignals(candidate.ref,candidate.sym,question) > 0 &&
        targetSignals(candidate.ref,candidate.sym,question) >= targetSignals(ranked[0].ref,ranked[0].sym,question) &&
        (!persistedRestore || (candidate.readPaths ?? 0) >= (ranked[0].readPaths ?? 0)));
      return methods.sort((a,b) => b.score - a.score || a.ref.name.localeCompare(b.ref.name)).slice(0,1);
    }).sort((a,b) => b.score - a.score || symbolId(a.ref).localeCompare(symbolId(b.ref)))[0] : undefined;
  let upstreamHead = lifecycleLeads[0]?.ref ?? domainLead?.ref ?? ranked[0].ref;
  const missingLifecycleOperations = question.intent === "lifecycle"
    ? question.operations.filter(operation => !lifecycleLeads.some(candidate => tokens(candidate.ref.name).some(word => operationOf(word) === operation)))
    : [];
  const upstreamSeen = new Set([symbolId(upstreamHead)]);
  const operationAnchor = symbolId(upstreamHead);
  for (let hop = 0; hop < (candidates.get(symbolId(upstreamHead))?.callable ? 0 : 3); hop++) {
    // Published legacy edges can omit interface-token calls. Recover incoming
    // candidates from the same bounded operation shortlist, using declared types.
    const incoming = intel.incoming(upstreamHead, 120);
    for (const candidate of ranked.slice(0, 120)) for (const call of candidate.sym.calls.slice(0, 120)) {
      if (!call.type || call.chain.split(".").at(-1) !== upstreamHead.name.split(".").at(-1)) continue;
      const possible = bridge.resolveMember(candidate.ref.path, call.type, call.chain.split(".").at(-1)!);
      if (possible.length !== 1 || symbolId(possible[0].target) !== symbolId(upstreamHead)) continue;
      const previous = incoming.find(edge => edge.path === candidate.ref.path && edge.source === candidate.ref.name && edge.site === call.site);
      if (previous && previous.resolution === "ambiguous") {
        previous.resolution = "inferred";
        previous.detail = `${call.chain}: sole production candidate through ${call.type}; runtime binding unverified`;
      }
      if (!previous)
        incoming.push({ path: candidate.ref.path, source: candidate.ref.name, targetPath: upstreamHead.path, target: upstreamHead.name,
          kind: "calls", resolution: "inferred", line: call.line, site: call.site, detail: `${call.chain}: candidate through ${call.type}; runtime binding unverified` });
    }
    const options = incoming.flatMap(edge => {
      if (edge.kind !== "calls" || (edge.resolution !== "resolved" && edge.resolution !== "inferred") || edge.source.startsWith("test: ") ||
        !isProductionPath(edge.path, allowTests) || upstreamSeen.has(`${edge.path}#${edge.source}`)) return [];
      const caller = { path: edge.path, name: edge.source }, symbol = intel.symbol(caller);
      if (!symbol || !["method", "function", "handler"].includes(symbol.kind) || (!allowTests && nonProductionSymbol.test(symbol.name))) return [];
      if (!allowTests && (telemetryPath.test(caller.path) || telemetrySymbol.test(caller.name)) && !wantTelemetry) return [];
      const short = caller.name.split(".").at(-1) ?? caller.name;
      const operationHit = actionHit(short);
      const subject = subjectHit(caller.path, caller.name);
      // A lexically verified catch call can connect a differently named product
      // operation to recovery. A conditional flag alone includes ordinary ifs,
      // loops and callbacks, so it cannot establish this exceptional boundary.
      const recoveryObservation = failure && subject > 0 && edge.resolution === "resolved" &&
        evidenceReader.inspect(caller).find(item => item.kind === "call" && item.site === edge.site && !item.callback &&
          item.boundaries.some(boundary => boundary.kind === "catch handler"));
      const recoveryCaller = Boolean(recoveryObservation);
      const contextualMatch = !failure || !question.conditionTerms.length || question.conditionTerms.some(term =>
        !operationOf(term) && tokens(`${short} ${symbol.calls.map(call => call.chain).join(" ")}`).includes(term));
      if ((!operationHit && !recoveryCaller) || !recoveryCaller && (!contextualMatch ||
        targetSignals(caller, symbol, question) < targetSignals(upstreamHead, intel.symbol(upstreamHead)!, question))) return [];
      const registered = Boolean(intel.store.get("SELECT 1 FROM intel_entries WHERE workspace_id=? AND target_path=? AND target=? LIMIT 1",
        intel.workspace, caller.path, caller.name));
      const boundaryName = /^(?:acceptInput|_acceptInput|submit|sendMessage|handleRequest|cancelCurrentRequest|removeHistoryEntry|deleteSession|restoreSession|loadSession|invoke|execute|onDidReceive)/i.test(short);
      const predicate = /^_?(?:can|is|has|should|check)[A-Z]/.test(short);
      const score = (registered ? 40 : 0) + (boundaryName ? 24 : 0) + (recoveryCaller ? 16 : 0) + operationHit * 14 + subject * 9 +
        Math.min(10, Math.log2(symbol.calls.length + symbol.facts.length + 1) * 2) - (predicate ? 32 : 0);
      return score >= 22 ? [{ caller, edge, score, recoveryCaller }] : [];
    }).sort((a, b) => b.score - a.score || symbolId(a.caller).localeCompare(symbolId(b.caller)));
    const best = options[0];
    if (!best || options.length > 1 && options[1].score === best.score && options[1].caller.path !== best.caller.path) break;
    if (best.recoveryCaller) gaps.push(`${best.caller.name} references ${upstreamHead.name} inside a catch handler. Catch containment does not establish that only the requested failure type reaches that handler.`);
    upstreamChain.unshift({ caller: best.caller, callee: upstreamHead, edge: best.edge });
    upstreamHead = best.caller;
    if (upstreamSeen.has(symbolId(upstreamHead))) break;
    upstreamSeen.add(symbolId(upstreamHead));
  }
  const stages: WorkflowStage[] = [], edges: ArchitectureEdge[] = [];
  const visited = new Set<string>();
  let edgesExamined = 0;
  type Move = { ref: SymbolRef; parent?: string; site?: Evidence; callSite?: number; edgeKind?: "calls" | "instantiates"; conditional: boolean; relation: WorkflowStage["relationKind"]; detail?: string; depth: number; priority: number; resultBindingSite?: number; guards?: {site:number;truthy:boolean}[]; scopeEvidence?: Evidence[]; focusSites?: number[]; callbackClaims?: ArchitectureClaim[]; callbackGaps?: string[] };
  const queue: Move[] = [
    { ref: upstreamHead, conditional: false, relation: "entry", depth: 0, priority: 1000,
      focusSites: failure && upstreamChain.length ? [upstreamChain[0].edge.site] : candidates.get(symbolId(upstreamHead))?.failureSites ?? candidates.get(symbolId(upstreamHead))?.focusSites },
    ...lifecycleLeads.filter(candidate => symbolId(candidate.ref) !== symbolId(upstreamHead)).map(candidate =>
      ({ ref: candidate.ref, conditional: false, relation: "entry" as const, depth: 0, priority: 1000 })),
  ];
  const maxEdges = 480, maxDepth = 8;
  // Expansion count can grow with a connected frontier, but has an explicit upper bound.
  const maxStages = Math.min(16, Math.max(12, Math.ceil(Math.log2(ranked[0].sym.calls.length + 1)) * 2 + lifecycleLeads.length));
  const attach = (move: Move) => {
    if (!move.parent || !move.site) return;
    const id = symbolId(move.ref);
    if (!edges.some(edge => edge.from === move.parent && edge.to === id && edge.callSite === move.callSite))
      edges.push({ from: move.parent, to: id, kind: move.edgeKind ?? "calls", callSite: move.callSite,
        resolution: move.relation === "interface-dispatch" ? "inferred" : "resolved", detail: move.detail,
        conditional: move.conditional, source: move.site });
    const stage = stages.find(stage => stage.symbolId === id);
    if (!stage) return;
    const evidence = [move.site, ...(move.scopeEvidence ?? []), ...(move.callbackClaims ?? []).flatMap(claim => claim.evidence)];
    const evidenceKeys = new Set(stage.evidence.map(item => `${item.path}:${item.line}:${item.blob}`));
    for (const item of evidence) {
      const key = `${item.path}:${item.line}:${item.blob}`;
      if (!evidenceKeys.has(key)) { stage.evidence.push(item); evidenceKeys.add(key); }
    }
    for (const claim of move.callbackClaims ?? []) {
      if (!stage.summary.includes(claim.statement)) stage.summary += ` ${claim.statement}`;
      stage.basis = "derived";
    }
    if (move.callbackGaps?.length) stage.unresolved = [...new Set([...(stage.unresolved ?? []), ...move.callbackGaps])].slice(0, 6);
  };
  while (queue.length && stages.length < maxStages && edgesExamined < maxEdges) {
    const current = queue.shift()!, id = symbolId(current.ref);
    if (visited.has(id)) { attach(current); continue; }
    const sym = intel.symbol(current.ref);
    if (!sym) continue;
    visited.add(id);
    const stored = intel.outgoing(current.ref);
    const sourceObservations = evidenceReader.inspect(current.ref);
    const callable = candidates.get(id)?.callable;
    if (failure && current.focusSites?.some(site => sourceObservations.some(item => item.site === site &&
      item.boundaries.some(boundary => boundary.kind === "catch handler"))))
      gaps.push(`${sym.name} has a source outcome inside a catch handler. Catch containment does not establish that only the requested failure type reaches that handler.`);
    const open: string[] = [];
    const moves: { move: Move; score: number }[] = [];
    for (const call of sym.calls) {
      if (++edgesExamined > maxEdges) { limited = true; break; }
      if (current.focusSites?.length && !current.focusSites.includes(call.site)) continue;
      if (!wantTelemetry && telemetrySymbol.test(call.chain)) continue;
      if (callable && !sourceObservations.some(item => item.kind === "call" && item.site === call.site && item.callable === callable)) continue;
      if (!wantTelemetry && /(?:^|\.)(?:console|logger|logService|_logService)\.(?:log|info|warn|error|trace|debug)$/.test(call.chain)) continue;
      const site = intel.evidence(current.ref.path, call.line);
      const offered = stored.filter(edge => (edge.kind === "calls" || edge.kind === "instantiates") && edge.line === call.line && edge.site === (call.site ?? 0));
      const direct = offered.filter(edge => edge.targetPath && (edge.resolution === "resolved" || edge.resolution === "inferred"));
      const targets = new Map(direct.map(edge => [`${edge.targetPath}#${edge.target}`, edge]));
      const ambiguous = offered.filter(edge => edge.resolution === "ambiguous" && edge.targetPath &&
        isProductionPath(edge.targetPath, allowTests) && (allowTests || !nonProductionSymbol.test(edge.target)));
      const member = call.chain.split(".").at(-1) ?? call.chain;
      let ref: SymbolRef | undefined, relation: WorkflowStage["relationKind"] = "direct-call", detail = call.chain;
      if (ambiguous.length > 1 || targets.size > 1) {
        open.push(`${call.chain}: multiple candidate implementations; runtime binding is unknown (line ${call.line})`);
        continue;
      }
      if (ambiguous.length === 1) {
        const edge = ambiguous[0];
        ref = { path: edge.targetPath, name: edge.target };
        relation = "interface-dispatch";
        detail += ": sole production implementation in the index; runtime binding unverified";
      } else if (targets.size === 1) {
        const edge = [...targets.values()][0];
        ref = { path: edge.targetPath, name: edge.target };
        if (edge.resolution === "inferred") { relation = "interface-dispatch"; detail += ": inferred target; runtime binding unverified"; }
      } else if (call.type) {
        const offered = bridge.resolveMember(current.ref.path, call.type, member);
        if (offered.length === 1) {
          ref = offered[0].target;
          relation = "interface-dispatch";
          detail += `: candidate through ${call.type}; runtime binding unverified`;
        } else if (offered.length > 1) {
          open.push(`${call.chain}: ${offered.length} or more candidate implementations of ${call.type}; runtime binding is unknown (line ${call.line})`);
          continue;
        }
      }
      if (!ref) {
        const external = offered.length > 0 && offered.every(edge => edge.resolution === "external");
        if (!external && (!call.type || !genericInfraType.test(call.type))) open.push(`${call.chain}: target unresolved at line ${call.line}`);
        continue;
      }
      if (!isProductionPath(ref.path, allowTests) || (!wantTelemetry && (telemetryPath.test(ref.path) || telemetrySymbol.test(ref.name)))) continue;
      if (call.type && genericInfraType.test(call.type) && !actionHit(member)) continue;
      const target = intel.symbol(ref);
      if (!target) continue;
      const protectedTransition = upstreamChain.some(link => symbolId(link.caller) === id && symbolId(link.callee) === symbolId(ref));
      const inputRead = persistedRestore && tokens(member).some(word => operationOf(word) === "read");
      const observation = sourceObservations.find(item => item.kind === "call" && item.site === call.site);
      const objectRelevance = targetSignals(ref, target, question);
      const domainRelevance = topics(new Set(tokens(ref.name)), question.subjects);
      // A subsystem path scopes discovery but cannot turn every utility in that
      // folder into product behavior. Keep the source call in its caller contract.
      if (!protectedTransition && question.targets.length && !objectRelevance && !domainRelevance && !actionHit(member)) continue;
      const score = (protectedTransition ? 1000 : 0) + actionHit(ref.name) * 10 + objectRelevance * 5 +
        (inputRead ? 40 : 0) + domainRelevance * 3 + Math.min(8, target.facts.length + target.calls.length);
      const scope = observation && observationScope(observation);
      const conditional = current.conditional || call.conditional || Boolean(scope);
      if (observation?.callback && relation === "direct-call") relation = "async-or-event";
      const callbackClaims = observation ? callbackInvocationClaims(evidenceReader, current.ref, observation, ref,
        [...actions, ...question.conditionTerms], relation === "interface-dispatch").map(claim => ({statement: claim.statement, basis: claim.basis, evidence: claim.evidence})) : [];
      const callbackGaps = observation?.callbackArguments?.length && !callbackClaims.length
        ? [`Callable arguments passed to ${call.chain} were not connected to a direct invocation of the matching callee parameter; forwarding or dynamic invocation remains unresolved.`]
        : [];
      moves.push({ score, move: { ref, parent: id, site, callSite: call.site, edgeKind: call.isNew ? "instantiates" : "calls", conditional,
        focusSites: failure ? candidates.get(symbolId(ref))?.failureSites : undefined,
        relation, detail: `${conditional ? "Conditionally " : ""}${relation === "interface-dispatch" ? "May be called" : relation === "async-or-event" ? "Referenced inside a nested callable" : "Called"} from ${sym.name} via ${detail}.${scope ? ` ${scope}.` : ""}`, depth: current.depth + 1,
        priority: score - (current.depth + 1) * 8, resultBindingSite: observation?.resultBindingSite, guards: observation?.conditions,
        scopeEvidence: observation ? [...observation.conditions.map(guard => guard.source), ...observation.registrationConditions.map(guard => guard.source),
          ...observation.boundaries.map(boundary => boundary.source), ...observation.registrationBoundaries.map(boundary => boundary.source)] : [],
        ...(callbackClaims.length ? {callbackClaims} : {}), ...(callbackGaps.length ? {callbackGaps} : {}) } });
    }
    const evidence = intel.evidence(current.ref.path, sym.line);
    const focusSites = current.focusSites;
    const focusLines = new Set(sourceObservations.filter(item => focusSites?.includes(item.site)).map(item => item.source.line));
    const facts = sym.facts.filter(f => ["state", "db-write", "db-read", "event-emit", "network", "throw", "catch", "cleanup", "authorization", "guard"].includes(f.type) &&
      (!focusSites?.length || focusLines.has(f.line))).slice(0, 3);
    const syntax = sourceObservations.filter(item => (!focusSites?.length || focusSites.includes(item.site)) && (item.kind === "throw" ||
      item.kind === "return" || item.kind === "call" && /(?:cancel|reject|resolve|dispose|save|write|send|invoke|emit)/i.test(item.expression))
      )
      .map(item => ({ item, relevance: Number(item.kind === "call") * 4 + actionHit(item.expression) * 6 +
        Number(failure && item.conditions.some(condition => [...failureTerms].some(term => tokens(condition.expression).includes(term)))) * 8 -
        Number(item.expression.includes("=>") || item.expression.length > 160) * 8 }))
      .sort((a,b) => b.relevance - a.relevance || a.item.site - b.item.site).slice(0, 4).map(({item}) => item).sort((a,b) => a.site - b.site);
    const composed = behaviorClaims(evidenceReader, current.ref, { operation: callable, terms: [...actions, ...question.conditionTerms], max: 3,
      focusSites, registeredCallbacks: candidates.get(id)?.eventCallback });
    const observations = composed.length ? composed.map(claim => claim.statement) : syntax.map(item => `${observationScope(item) ? observationScope(item) + ", " : ""}${
      item.kind === "call" ? "calls" : item.kind === "throw" ? "throws" : item.kind === "write" ? "assigns" : "returns"} ${item.expression}`);
    if (!observations.length) observations.push(...facts.map(f => `${f.conditional ? "Conditionally: " : ""}${f.detail}`));
    const rankedMoves = moves.sort((a, b) => b.score - a.score || (a.move.site?.line ?? 0) - (b.move.site?.line ?? 0));
    // Reserve room for an opposite guarded arm assigning the same result. The
    // bounded frontier must not collapse a product decision to the first call.
    const next = rankedMoves.slice(0, 4);
    for (const selected of [...next]) {
      if (!selected.move.resultBindingSite) continue;
      const opposite = rankedMoves.find(item => !next.includes(item) && item.move.resultBindingSite === selected.move.resultBindingSite &&
        item.move.guards?.some(guard => selected.move.guards?.some(other => guard.site === other.site && guard.truthy !== other.truthy)));
      if (opposite && next.length < 6) next.push(opposite);
    }
    if (current.callbackGaps?.length) open.push(...current.callbackGaps);
    stages.push({ order: stages.length + 1, actor: sym.container ?? (callable ? sym.name : posix.basename(current.ref.path).replace(/\.[cm]?[jt]sx?$/, "")),
      operation: callable ?? sym.name.split(".").at(-1) ?? sym.name, symbolId: id, parent: current.parent,
      conditional: current.conditional, relationKind: current.relation, transition: current.detail,
      summary: [...(observations.length ? observations : [next.length
        ? `${sym.name} has a source call to ${next.map(item => item.move.ref.name).join(", ")}.`
        : `${sym.name} is an operation lead; its downstream effects are not established here.`]),
        ...(current.callbackClaims ?? []).map(claim => claim.statement)].join("; "),
      basis: current.relation === "interface-dispatch" || current.relation === "async-or-event" || current.callbackClaims?.length || composed.some(claim => claim.basis === "derived") ? "derived" : "extracted",
      evidence: [...(current.site ? [current.site] : []), ...(current.scopeEvidence ?? []), evidence, ...composed.flatMap(claim => claim.evidence),
        ...(current.callbackClaims ?? []).flatMap(claim => claim.evidence), ...facts.map(f => intel.evidence(current.ref.path, f.line)),
        ...syntax.flatMap(item => [item.source, ...item.conditions.map(condition => condition.source), ...item.registrationConditions.map(condition => condition.source), ...item.boundaries.map(boundary => boundary.source), ...item.registrationBoundaries.map(boundary => boundary.source)])],
      ...(open.length ? { unresolved: [...new Set(open)].slice(0, 6) } : {}) });
    attach(current);
    if (moves.length > next.length) limited = true;
    if (current.depth < maxDepth) {
      const pending = next.map(item => item.move);
      // Keep a source-connected route to the selected operation ahead of sibling utilities.
      // Tree parents retain call topology; traversal priority never asserts temporal ordering.
      const chain = pending.filter(move => upstreamChain.some(link => symbolId(link.callee) === symbolId(move.ref)));
      if (!visited.has(operationAnchor) && chain.length) queue.unshift(...chain);
      const remaining = pending.filter(move => !chain.includes(move));
      queue.push(...remaining);
      // Global bounded best-first expansion prevents one read branch's utility
      // descendants from starving source-connected product alternatives. Priority
      // is an inspection choice and carries no temporal meaning.
      queue.sort((a,b) => b.priority - a.priority || a.depth - b.depth);
    }
    else if (next.length) limited = true;
  }
  for (const move of queue) if (visited.has(symbolId(move.ref))) attach(move);
  limited ||= queue.some(move => !visited.has(symbolId(move.ref)));
  limited ||= evidenceReader.limited;
  if (stages.some(stage => stage.unresolved?.length)) gaps.push("Named unresolved call sites are attached to their callers. Event delivery, callbacks and external returns are not established across these boundaries.");
  if (missingLifecycleOperations.length) gaps.push(`No operation-specific source lead was established for: ${missingLifecycleOperations.join(", ")}.`);
  if (failure && !ranked.some(candidate => candidate.failureSites?.length))
    gaps.push("The bounded source search found no outcome linked to the requested failure by a matching guard or a lexically relevant catch effect; nearby error handling is not evidence of this failure path.");
  if (question.operation === "cancel" && ranked.some(candidate => candidate.eventCallback))
    gaps.push("The source passes a nested callback to an event registration. Event delivery and callback completion are not proven by this static relationship.");
  if (lifecycleLeads.length > 1) gaps.push("Multiple requested lifecycle operations were investigated as separate roots; their relative execution order is not established.");
  if (question.conditions.length) gaps.push(`The requested condition (${question.conditions.join("; ")}) has not been proven to propagate across the connected calls. The source observations below do not establish that counterfactual outcome.`);
  if (limited) gaps.push("Candidate selection or connected expansion reached a resource limit; omitted paths remain open.");
  gaps.push("These are possible call relationships. Sibling calls are not a sequence; conditions, callback scheduling and runtime interface bindings may prevent a path from executing.");
  return { stages, edges, gaps, visited: visited.size, edgesExamined: Math.min(edgesExamined, maxEdges), limited,
    candidatesConsidered: candidates.size, lookaheadEdgesExamined,
    selection: ranked.slice(0, 5).map(item => ({ symbol: symbolId(item.ref), priority: item.score })) };
}

function selectEntries(intel: Intelligence, question: ArchitectureQuestion, roots: { path: string }[], extension: boolean) {
  const totalRecorded = Number(intel.store.get("SELECT count(*) AS total FROM intel_entries WHERE workspace_id=?", intel.workspace)?.total);
  const input = intel.store.all(
    `SELECT name,type,path,line,basis,target_path,target,data FROM intel_entries WHERE workspace_id=?
     ORDER BY CASE WHEN type IN ('http-route','next-route','extension-lifecycle','mcp-server') THEN 0 ELSE 1 END,path,line,name LIMIT ?`,
    intel.workspace,
    budgets.entries,
  );
  const subject = question.subjects;
  const wantTelemetry = isTelemetryFocused(question.focusTags);
  const ranked = input
    .flatMap(row => {
      const name = String(row.name), path = String(row.path), type = String(row.type);
      if (type === "middleware" || testPath(path)) return [];
      if (!wantTelemetry && (telemetryPath.test(path) || telemetrySymbol.test(name))) return [];
      const direct = topics(new Set(tokens(`${type} ${name}`)), subject);
      const scoped = roots.some(root => here(root.path, path) || here(root.path, String(row.target_path)));
      const literalHttp = type === "http-route" || type === "next-route";
      const lifecycle = extension && type === "extension-lifecycle";
      if ((question.intent === "startup" && !subject.length) || !(direct || scoped || lifecycle || question.repositoryWide)) return [];
      if (!direct && !lifecycle && !question.repositoryWide && !topics(new Set(tokens(path)), subject)) return [];
      const handler = row.target_path && row.target ? `${row.target_path}#${row.target}` : null;
      const data = JSON.parse(String(row.data ?? "{}")) as { handlerFactory?: string; middleware?: string[]; middlewareRegistrations?: { status: string }[] };
      const handlerInfo = handler ? intel.symbol(parseSymbolId(handler)) : undefined;
      const handlerCalls = data.handlerFactory ? [...new Set((handlerInfo?.calls ?? []).map(call => call.chain))].slice(0, 4) : [];
      const guarded = Boolean(data.middleware?.length || data.middlewareRegistrations?.some(item => item.status === "applicable"));
      return [{
        name,
        type,
        handler,
        ...(data.handlerFactory ? { handlerFactory: data.handlerFactory } : {}),
        ...(handlerCalls.length ? { handlerCalls } : {}),
        source: intel.evidence(path, Number(row.line)),
        basis: basis(String(row.basis)),
        score: direct * 7 + (scoped ? 2 : 0) + (literalHttp || lifecycle ? 9 : 0) + (handler ? 2 : 0) + (guarded ? 3 : 0) + (row.basis === "heuristic" ? -3 : 0),
      }];
    })
    .sort((a, b) => b.score - a.score || a.name.localeCompare(b.name) || a.source.path.localeCompare(b.source.path));

  for (const item of ranked.slice(0, 28)) {
    if (!/route$/.test(item.type) || !item.handler) continue;
    const ref = parseSymbolId(item.handler), symbol = intel.symbol(ref);
    const edge = symbol?.forwarding && intel.outgoing(ref).find(edge => edge.kind === "calls" && edge.line === symbol.forwarding?.line &&
      edge.targetPath && (edge.resolution === "resolved" || edge.resolution === "inferred"));
    const body = edge ? intel.symbol({ path: edge.targetPath, name: edge.target }) : symbol;
    item.score += Math.min(6, (body?.conditionalOutcomes?.length ?? 0) + (body?.facts.some(fact => fact.type === "state" || fact.type === "db-write") ? 2 : 0));
  }
  ranked.sort((a, b) => b.score - a.score || a.name.localeCompare(b.name) || a.source.path.localeCompare(b.source.path));
  const unique = [...new Map(ranked.slice().reverse().map(entry => [`${entry.name}\0${entry.handler ?? entry.source.path}`, entry])).values()].reverse();
  const shortlisted: typeof unique = [];
  const kinds = new Map<string, number>();
  for (const item of unique) {
    const category = /route$/.test(item.type) ? "route" : item.type;
    const count = kinds.get(category) ?? 0;
    if (count >= 4) continue;
    shortlisted.push(item);
    kinds.set(category, count + 1);
    if (shortlisted.length >= 8) break;
  }
  return {
    entries: shortlisted.map(({ name, type, handler, handlerFactory, handlerCalls, source, basis }) => ({ name, type, handler,
      ...(handlerFactory ? { handlerFactory } : {}), ...(handlerCalls?.length ? { handlerCalls } : {}), source, basis })),
    entryCoverage: {
      eligible: unique.length,
      selected: shortlisted.length,
      omitted: unique.length - shortlisted.length,
      scanned: input.length,
      totalRecorded,
      basis: "Named boundaries, component scope, linked handlers and distinct registration kinds (telemetry excluded unless requested). Counts refer to the scanned sample.",
    },
  };
}

const factKinds = [
  ["Lifecycle and control", new Set(["event-listen", "event-emit"])],
  ["State and persistence", new Set(["db-read", "db-write", "fs-read", "fs-write", "state", "transaction"])],
  ["Validation and access checks", new Set(["authorization", "validation", "guard"])],
  ["Failure and recovery", new Set(["throw", "catch", "retry", "cleanup"])],
] as const;

function follow(
  intel: Intelligence,
  seeds: SymbolRef[],
  roots: { path: string }[],
  bridge: InterfaceBridge,
  allowTests: boolean,
  wantTelemetry: boolean,
  adaptive: boolean,
) {
  const maxRounds = adaptive ? budgets.maxRounds : budgets.baseRounds;
  const maxVisited = adaptive ? budgets.maxVisited : budgets.baseVisited;
  const maxEdges = adaptive ? budgets.maxEdges : budgets.baseEdges;
  const seen = new Set<string>(), edges: ArchitectureEdge[] = [], claims = new Map<string, ArchitectureClaim[]>();
  const gaps = new Map<string, number>(), seenEdges = new Set<string>();
  const evidenceReader = new InvestigationEvidence(intel);
  let frontier = seeds, stages = 0, edgesExamined = 0, limited = false, adaptiveExpansions = 0;

  const add = (title: string, claim: ArchitectureClaim, cap = 4) => {
    if (claim.evidence.some(site => !site.blob)) return;
    const group = claims.get(title) ?? [];
    if (group.length < cap && !group.some(item => item.statement === claim.statement)) group.push(claim);
    claims.set(title, group);
  };
  const gap = (kind: string) => gaps.set(kind, (gaps.get(kind) ?? 0) + 1);

  while (frontier.length && stages < maxRounds && seen.size < maxVisited && edgesExamined < maxEdges) {
    stages++;
    if (stages > budgets.baseRounds) adaptiveExpansions++;
    const next: SymbolRef[] = [];
    for (const ref of frontier) {
      const id = symbolId(ref);
      if (seen.has(id)) continue;
      if (seen.size >= maxVisited || edgesExamined >= maxEdges) { limited = true; break; }
      seen.add(id);
      const symbol = intel.symbol(ref);
      if (symbol?.untyped) gap("untyped receiver calls");
      if (symbol?.truncated) gap("truncated function analyses");
      for (const [title, types] of factKinds) {
        for (const fact of symbol?.facts ?? []) {
          if (types.has(fact.type)) {
            // Legacy facts can include returned callable bodies. Retain the
            // source owner and execution qualifiers instead of assigning the
            // nested effect to execution of its enclosing factory.
            const site = evidenceReader.inspect(ref).find(item => item.source.line === fact.line &&
              (fact.type === "throw" ? item.kind === "throw" : fact.type === "state" ? item.kind === "write" : item.kind === "call"));
            add(title, {
              statement: site
                ? `${site.callable ?? ref.name}: ${observationScope(site) ? observationScope(site) + "; " : ""}${fact.detail}`
                : `Indexed observation within ${ref.name}'s source span (callable ownership unverified): ${fact.detail}`,
              basis: basis(fact.basis),
              evidence: [intel.evidence(ref.path, fact.line)],
            });
          }
        }
      }

      // Follow stored outgoing edges
      const offered = intel.outgoing(ref);
      const uniqueOpen = new Set<string>();
      for (const edge of offered.slice(0, budgets.perNode)) {
        if (++edgesExamined > maxEdges) { limited = true; break; }
        if (!wantTelemetry && telemetrySymbol.test(edge.detail)) continue;
        const source = intel.evidence(edge.path, edge.line);
        if (edge.resolution === "external") {
          add("External boundaries", {
            statement: `${ref.name} reaches an external or unindexed declaration. ${edge.detail}`,
            basis: "derived",
            evidence: [source],
          });
        }
        if (edge.resolution === "unresolved" || edge.resolution === "ambiguous") {
          // Try bridging interface/DI token calls dynamically before counting as unresolved
          const callMatch = symbol?.calls.find(c => c.line === edge.line && (edge.site ? c.site === edge.site : true));
          if (callMatch?.type && !genericInfraType.test(callMatch.type)) {
            const member = callMatch.chain.split(".").at(-1) ?? "";
            const bridged = bridge.resolveMember(ref.path, callMatch.type, member);
            if (bridged.length === 1) {
              const to = bridged[0].target, target = symbolId(to);
              const key = `${id}\0${target}\0calls\0${edge.site || edge.line}`;
              if (!seenEdges.has(key) && source.blob && intel.blob(to.path)) {
                seenEdges.add(key);
                edges.push({ from: id, to: target, kind: "calls", resolution: "inferred", detail: bridged[0].via, source });
                if (!seen.has(target)) next.push(to);
              }
              continue;
            }
          }
          const key = `${edge.resolution}:${edge.site || edge.line}`;
          if (!uniqueOpen.has(key)) gap(edge.resolution === "ambiguous" ? "ambiguous call sites" : "unresolved relationships");
          uniqueOpen.add(key);
        }
        if (!edge.targetPath || (edge.resolution !== "resolved" && edge.resolution !== "inferred")) continue;
        if (!isProductionPath(edge.targetPath, allowTests)) continue;
        const to = { path: edge.targetPath, name: edge.target }, target = symbolId(to);
        const key = `${id}\0${target}\0${edge.kind}\0${edge.site || edge.line}`;
        if (seenEdges.has(key)) continue;
        seenEdges.add(key);
        if (source.blob && intel.blob(to.path)) edges.push({ from: id, to: target, kind: edge.kind, resolution: edge.resolution, source });
        if (!seen.has(target)) next.push(to);
      }
      if (offered.length > budgets.perNode) limited = true;
    }
    frontier = [...new Map(next.map(ref => [symbolId(ref), ref])).values()].sort(
      (a, b) => Number(roots.some(root => here(root.path, b.path))) - Number(roots.some(root => here(root.path, a.path))),
    );
  }
  limited ||= frontier.some(ref => !seen.has(symbolId(ref)));
  return { claims, edges, seen, gaps, stages, edgesExamined: Math.min(edgesExamined, maxEdges), limited, adaptiveExpansions };
}

function buildDirectAnswer(
  question: ArchitectureQuestion,
  components: ComponentProfile[],
  workflow: WorkflowStage[],
  entries: ArchitectureEntry[],
  boundaries: DeclaredBoundary[],
  serviceEdges: ArchitectureEdge[],
  observedEdges: ArchitectureEdge[],
  referenceClaims: ArchitectureClaim[],
): string {
  if (question.intent === "workflow" || question.intent === "lifecycle" && question.operation) {
    if (!workflow.length) return "Insufficient connected production evidence to trace this workflow in the published source revision.";
    const entry = workflow[0];
    const children = workflow.filter(stage => stage.parent === entry.symbolId).slice(0, 3);
    const otherLeads = workflow.filter(stage => !stage.parent && stage.symbolId !== entry.symbolId).slice(0, 3);
    const openCount = workflow.reduce((n, s) => n + (s.unresolved?.length ?? 0), 0);
    const focus = question.subjects.length ? ` for ${question.subjects.slice(0, 3).join(" ")}` : "";
    const connected = workflow.filter(stage => stage.parent && (question.intent === "lifecycle" || stage.summary.includes('Alternative branches') || stage.summary.includes('passes ') || /(?:assigns|calls .*?(?:send|invoke|emit|save|write|abort|delete))/i.test(stage.summary)))
      .slice(0, 2);
    return `The source lead for ${question.operation ?? "this operation"}${focus} is ${entry.actor}.${entry.operation}. ${entry.summary} ` +
      (children.length ? `Its possible callees include ${children.map(stage => `${stage.actor}.${stage.operation}`).join(", ")}. ` : "") +
      (connected.length ? connected.map(stage => `Within the connected calls, ${stage.actor}.${stage.operation}: ${stage.summary}`).join(' ')+' ' : '') +
      (otherLeads.length ? `Separate lifecycle leads include ${otherLeads.map(stage => `${stage.actor}.${stage.operation}`).join(", ")}; their relative order is not established. ` : "") +
      (openCount
        ? `${openCount} downstream boundary call${openCount === 1 ? "" : "s"} remain unresolved statically; see missing connections below.`
        : "The cited calls establish possible interactions; execution order remains unverified.");
  }
  if (question.intent === "startup") {
    const manifest = boundaries.find(b => b.declaredTarget);
    if (!manifest) return boundaries.length || entries.length
      ? "Published startup leads include " + boundaries.slice(0,2).map(item => item.label).concat(entries.slice(0,2).map(entry => entry.name)).join("; ") + ". These declarations do not establish the executable host bootstrap or initialization order."
      : "No package or runtime startup declaration was established in the indexed manifests.";
    return `The manifest declares startup entry ${manifest.declaredTarget}` +
      (manifest.sourceTarget
        ? ` (published in this revision).`
        : manifest.candidateTarget
          ? ` (emitted artifact; candidate TypeScript source ${manifest.candidateTarget} was inspected as a lead, while build mapping and runtime execution remain unverified).`
          : ` (outside the analyzed source index).`);
  }
  if (!components.length && !entries.length && !boundaries.length && !referenceClaims.length) {
    return "Insufficient connected evidence in the published revision to explain this topic.";
  }
  const byRole = new Map<string, string[]>();
  for (const c of components) {
    const list = byRole.get(c.role) ?? [];
    list.push(c.name);
    byRole.set(c.role, list);
  }
  const roleSummary = [...byRole.entries()]
    .slice(0, 4)
    .map(([role, names]) => `${role} (${names.join(", ")})`)
    .join("; ");
  const parts: string[] = [];
  const linkedComponents = componentLeadClaims(components, 4);
  if (linkedComponents.length) parts.push(linkedComponents.map(claim =>
    `${claim.component.name} (${claim.component.role}): ${claim.statement}`).join(" "));
  else if (roleSummary) parts.push(`Key domain components span ${roleSummary}.`);
  const belongsTo = (id: string, component: ComponentProfile) => id === component.id || id.startsWith(`${component.id}.`);
  const pairs = observedEdges.filter(edge => components.some(component => belongsTo(edge.from, component)) &&
    components.some(component => belongsTo(edge.to, component)) && (edge.kind === "calls" || edge.kind === "instantiates"))
    .slice(0, 3).map(edge => `${firstLine(edge.from)} ${edge.kind === "instantiates" ? "constructs" : "calls"} ${firstLine(edge.to)}`);
  if (pairs.length) parts.push(`Static call sites connect ${pairs.join("; ")}; these are possible interactions, not a runtime sequence.`);
  if (serviceEdges.length) parts.push("Field types and interface implementations also identify possible component dependencies; runtime service bindings remain unverified.");
  if (entries.length) parts.push(`Recognized boundaries include ${entries.slice(0, 3).map(e => e.name).join(", ")}${entries.length > 3 ? ` (+${entries.length - 3} more)` : ""}.`);
  if (boundaries.length) parts.push(`Declarative manifests cite ${boundaries.length} startup/lifecycle boundary declaration${boundaries.length === 1 ? "" : "s"}.`);
  const linkedReferences = referenceClaims.filter(claim => / relationship to /.test(claim.statement)).slice(0, 4);
  if (linkedReferences.length) parts.push(linkedReferences.map(claim => claim.statement).join(" "));
  const factoryEntries = entries.filter(entry => entry.handlerFactory).slice(0, 2);
  if (factoryEntries.length) parts.push(factoryEntries.map(entry => {
    const calls = entry.handlerCalls?.length ? ` The returned callback body has static call sites to ${entry.handlerCalls.join(", ")}.` : "";
    return `${entry.name} is registered with the callback directly returned by local factory ${entry.handlerFactory}().${calls} This is a source relationship; route execution and callback timing were not observed.`;
  }).join(" "));
  if (parts.length) return parts.join(" ");
  if (referenceClaims.length) return `The indexed source contains ${question.references.join(", ")}. No additional connected implementation relationship was established in the bounded inquiry.`;
  return "No connected implementation responsibilities were established in the inspected source scope.";
}

export function architectureAnswer(intel: Intelligence, initialQuestion: ArchitectureQuestion): ArchitectureAnswer {
  let question = initialQuestion;
  const repositoryName = String(intel.store.get("SELECT name FROM workspaces WHERE id=?", intel.workspace)?.name ?? "");
  const repositoryWords = tokens(repositoryName);
  // A shared word in a repository name does not turn a subsystem question into
  // a whole-product question (e.g. "plugin" inside "event plugins").
  if (!question.repositoryWide && repositoryWords.length > 0 && repositoryWords.every(word => question.subjects.includes(word)))
    question = { ...question, repositoryWide: true };
  const allowTests = isTestFocused(question.focusTags);
  const wantTelemetry = isTelemetryFocused(question.focusTags);
  const sourcePaths = intel.store
    .all("SELECT path FROM intel_files WHERE workspace_id=? ORDER BY path LIMIT ?", intel.workspace, budgets.paths + 1)
    .map(row => String(row.path));
  const paths = sourcePaths.slice(0, budgets.paths), indexed = new Set(paths);
  let rootSubjects = question.repositoryWide ? [] : question.subjects;
  let pathRoots = selectRoots(paths, rootSubjects, allowTests);
  let symbolRoots = selectSymbolRoots(intel, rootSubjects, allowTests);
  let contracts = contractRoots(intel, question, paths, new InvestigationEvidence(intel));
  const initialRoots = [...new Map([...pathRoots, ...symbolRoots.roots, ...contracts.roots].map(root => [root.path, root])).values()];
  const vocabularyRoots = initialRoots.length ? initialRoots : paths.length <= 96 ? [{ path: "." }] : [];
  const vocabulary = scopedVocabulary(intel, vocabularyRoots, paths);
  const corrections = question.subjects.flatMap(subject => {
    if (topics(vocabulary, [subject])) return [];
    const candidates = [...vocabulary].filter(candidate => oneEditApart(subject, candidate));
    return candidates.length === 1 ? [{ from: subject, to: candidates[0] }] : [];
  });
  if (corrections.length) {
    const replacements = new Map(corrections.map(item => [item.from, item.to]));
    question = { ...question, subjects: question.subjects.map(subject => replacements.get(subject) ?? subject) };
    rootSubjects = question.repositoryWide ? [] : question.subjects;
    pathRoots = selectRoots(paths, rootSubjects, allowTests);
    symbolRoots = selectSymbolRoots(intel, rootSubjects, allowTests);
    contracts = contractRoots(intel, question, paths, new InvestigationEvidence(intel));
  }
  const contextWords = new Set(["local", "remote", "persistent", "persistence", "stored", "current", "active", "available", "configured", "component", "http", "api", "cli", "ui"]);
  const pathTokens = new Set(paths.filter(path => isProductionPath(path, allowTests)).flatMap(tokens));
  const missingSubjects = question.repositoryWide ? [] : question.subjects.filter(subject => !contextWords.has(subject) &&
    !topics(pathTokens, [subject]) && !symbolRoots.covered.has(subject) && !contracts.covered.has(subject));
  const ungroundedSubjects = missingSubjects.filter(subject => !question.references.some(reference => tokens(reference).includes(subject)));
  if (ungroundedSubjects.length > 0) return {
    intent: question.intent, goal: question, answerClaims: [], status: "insufficient",
    directAnswer: `The published source shortlist did not establish these requested subjects: ${ungroundedSubjects.join(", ")}. Related terms alone do not establish the requested functionality.`,
    components: [], workflow: [], sections: [], roots: [], entries: [],
    entryCoverage: { eligible: 0, selected: 0, omitted: 0, scanned: 0, totalRecorded: 0, basis: "No supported topic anchor was established." },
    boundaries: [], edges: [], gaps: ["This bounded search does not prove that the functionality is absent.",
      ...(symbolRoots.limited ? ["The declaration shortlist reached its 2,000-row limit."] : [])],
    work: { paths: paths.length, stages: 0, visited: 0, edgesExamined: 0, manifestsRead: 0, interfaceBridges: 0, adaptiveExpansions: 0, stop: "no-anchor" },
  };
  let roots = [...new Map([...pathRoots, ...symbolRoots.roots, ...contracts.roots].map(root => [root.path, root])).values()].slice(0, budgets.roots);
  // A small indexed library can expose a source-only request condition (for example
  // an AbortSignal parameter and a retry-delay phase) without either term appearing
  // in the filename or declaration name. Use its exact named reference and phase as
  // a scoped search lead; keep the broad source search bounded and report it.
  const referencePhaseFallback = roots.length === 0 && paths.length <= 64 && question.references.length > 0 &&
    question.conditionTerms.length > 0 && !question.repositoryWide;
  if (referencePhaseFallback) roots = [{ path: ".", matchingFiles: paths.length }];
  const extension = question.subjects.some(word => /^(?:extension|plug-?in|addon)$/.test(word));
  const selected = selectEntries(intel, question, roots, extension);
  const referenceClaims: ArchitectureClaim[] = [];
  const unresolvedReferences: string[] = [];
  for (const reference of question.references) {
    const rows = intel.store.all(`SELECT path,name,kind,line FROM intel_symbols WHERE workspace_id=?
      AND (lower(name)=lower(?) OR lower(name) LIKE ('%.' || lower(?)))
      ORDER BY (lower(name)=lower(?)) DESC,exported DESC,path,line LIMIT 8`,
      intel.workspace, reference, reference, reference);
    if (!rows.length) { unresolvedReferences.push(reference); continue; }
    for (const row of rows.slice(0, 3)) {
      const target = { path: String(row.path), name: String(row.name) };
      const id = symbolId(target), source = intel.evidence(target.path, Number(row.line));
      referenceClaims.push({ statement: `The published index contains ${String(row.kind)} ${id}.`, basis: "extracted", evidence: [source] });
      const inbound = intel.incoming(target, 36).filter(edge => ["calls", "instantiates", "implements", "extends", "registers", "references"].includes(edge.kind));
      const outgoing = intel.outgoing(target).filter(edge => ["calls", "instantiates", "implements", "extends", "registers", "references"].includes(edge.kind));
      for (const edge of inbound.slice(0, 4)) {
        referenceClaims.push({ statement: `${symbolId({ path: edge.path, name: edge.source })} has a ${edge.resolution} ${edge.kind} relationship to ${id}. This establishes a static relationship, not runtime selection.`,
          basis: edge.resolution === "resolved" ? "extracted" : "derived", evidence: [intel.evidence(edge.path, edge.line)] });
      }
      for (const edge of outgoing.slice(0, 3)) {
        const endpoint = edge.targetPath ? symbolId({ path: edge.targetPath, name: edge.target }) : edge.detail;
        referenceClaims.push({ statement: `${id} has a ${edge.resolution} ${edge.kind} relationship to ${endpoint}.`,
          basis: edge.resolution === "resolved" ? "extracted" : "derived", evidence: [intel.evidence(edge.path, edge.line)] });
      }
    }
  }
  const dirs = [
    ...new Set([
      ...selected.entries.filter(item => item.type === "extension-lifecycle").map(item => posix.dirname(item.source.path)),
      ...roots.map(root => root.path),
    ]),
  ];
  const configured = question.intent === "startup" || extension
    ? declaredBoundaries(intel, question.intent === "startup" ? "startup" : "extension", dirs, indexed)
    : question.subjects.includes("mcp")
      ? declaredBoundaries(intel, "mcp", [], indexed)
      : { boundaries: [], inspected: 0 };

  const bridge = createInterfaceBridge(intel, allowTests);
  const comparison = compareContracts(intel,question,roots);
  const discovered = question.intent === "startup"
    ? { components: [], serviceEdges: [], evidenceLimited: false }
    : discoverComponents(intel, question, roots, bridge);

  const workflow = question.intent === "workflow"
    ? reconstructWorkflow(intel, question, roots, discovered.components, bridge)
    : question.intent === "lifecycle" && question.operation
      ? reconstructWorkflow(intel, question, roots, discovered.components, bridge)
      : { stages: [], edges: [], gaps: [], visited: 0, edgesExamined: 0, limited: false };

  // Seed multi-stage expansion from concrete component methods (not raw utility interfaces) + boundaries + entries
  const seeds = new Map<string, SymbolRef>();
  const seed = (ref: SymbolRef) => { if (seeds.size < budgets.seeds && intel.symbol(ref)) seeds.set(symbolId(ref), ref); };

  for (const item of configured.boundaries.slice(0, 8)) {
    const path = item.sourceTarget ?? item.candidateTarget;
    if (path) seed({ path, name: "<module>" });
  }
  for (const item of selected.entries.filter(item => /route$/.test(item.type) || item.type === "extension-lifecycle")) {
    if (item.handler) seed(parseSymbolId(item.handler));
  }
  for (const comp of discovered.components.slice(0, 6)) {
    // Seed the class and its highest-activity non-private method so traversal sees real component behavior
    seed(comp.ref);
    const primaryMethod = comp.methods
      .filter(m => m.kind === "method" && !/^(?:dispose|toString)$/.test(m.name.split(".").at(-1) ?? ""))
      .sort((a, b) => (b.calls.length + b.facts.length * 2) - (a.calls.length + a.facts.length * 2))[0];
    if (primaryMethod) seed({ path: comp.ref.path, name: primaryMethod.name });
  }
  for (const item of selected.entries) if (item.handler) seed(parseSymbolId(item.handler));
  if (seeds.size < 5 && question.intent !== "startup") {
    for (const root of roots.slice(0, 4)) {
      const candidates = intel.store.all(
        `SELECT path,name FROM intel_symbols WHERE workspace_id=? AND path>=? AND path<?
         AND kind IN ('class','interface','function') ORDER BY exported DESC,CASE kind WHEN 'class' THEN 0 WHEN 'interface' THEN 1 ELSE 2 END,path,line LIMIT 8`,
        intel.workspace,
        root.path === "." ? "" : root.path + "/",
        root.path === "." ? "\uffff" : root.path + "/\uffff",
      );
      const match = candidates.find(row => here(root.path, String(row.path)) && isProductionPath(String(row.path), allowTests));
      if (match) seed({ path: String(match.path), name: String(match.name) });
    }
  }

  // Adaptive budget: expand further if this is a rich multi-component architecture or workflow question
  const adaptive = discovered.components.length >= 4 || question.intent === "workflow";
  const walk = question.intent === "workflow" || workflow.stages.length > 0
    ? { claims: new Map<string, ArchitectureClaim[]>(), edges: [], seen: new Set<string>(), gaps: new Map<string, number>(), stages: 1, edgesExamined: 0, limited: false, adaptiveExpansions: 0 }
    : follow(intel, [...seeds.values()], roots, bridge, allowTests, wantTelemetry, adaptive);

  const combinedEdges: ArchitectureEdge[] = [
    ...workflow.edges,
    ...discovered.serviceEdges,
    ...walk.edges,
  ];
  const uniqueEdges = [...new Map(combinedEdges.map(e => [`${e.from}\0${e.to}\0${e.kind}\0${e.callSite ?? ""}`, e])).values()];

  const supported = question.intent === "workflow" ? workflow.stages.length > 0 : Boolean(
    discovered.components.length ||
    workflow.stages.length ||
    referenceClaims.length || comparison.claims.length ||
    selected.entries.length ||
    configured.boundaries.length ||
    uniqueEdges.length,
  );

  const gaps: string[] = [...workflow.gaps, ...comparison.gaps];
  if (referencePhaseFallback) gaps.push(`No path or declaration root matched the reference terms; searched the full small published snapshot (${paths.length} files) using the named reference and phase terms.`);
  if (corrections.length) gaps.push(`For retrieval only, uniquely matched ${corrections.map(item => `${item.from} to ${item.to}`).join(", ")} against source vocabulary in the selected scope; claims cite the original published source.`);
  if (comparison.limited) gaps.push('Comparison discovery or source inspection reached its resource limit.');
  if (discovered.evidenceLimited) gaps.push("Component behavior inspection reached its source budget; additional method responsibilities remain open.");
  if (ungroundedSubjects.length) gaps.push(`The bounded source search did not independently ground these query terms: ${ungroundedSubjects.join(", ")}.`);
  if (unresolvedReferences.length) gaps.push(`No exact declaration matched these references in the published index: ${unresolvedReferences.join(", ")}.`);
  if (question.intent === "startup" && !configured.boundaries.some(item => item.sourceTarget))
    gaps.push("The indexed declarations do not establish an executable startup chain. Possible source counterparts are shown as leads.");
  if (extension && !configured.boundaries.some(item => item.kind === "activation-condition"))
    gaps.push("Lifecycle declarations were sampled. Activation conditions and the host's loading order remain open.");
  if (configured.boundaries.some(item => item.candidateTarget && !item.sourceTarget))
    gaps.push("A source candidate and an emitted target were found. Their build mapping and runtime execution remain unverified.");
  if (!supported) gaps.push("The selected scope did not establish a registration, configuration entry, or connected implementation relationship.");
  for (const [kind, count] of walk.gaps) gaps.push(`${count} sampled ${kind} limit the explanation.`);
  if (uniqueEdges.length && question.intent !== "workflow")
    gaps.push("Static references and concrete interface links establish possible interactions. Runtime wiring, order, and external effects need additional evidence.");
  if (sourcePaths.length > budgets.paths || selected.entryCoverage.scanned < selected.entryCoverage.totalRecorded)
    gaps.push("The file or registration shortlist reached its budget.");
  if (symbolRoots.limited) gaps.push("The declaration-based topic search reached its 2,000-row limit; additional matching source may be omitted.");

  const sections = [...walk.claims].map(([title, claims]) => ({ title, claims })).filter(group => group.claims.length);
  if (comparison.claims.length) sections.unshift({title:'Compared source contracts',claims:comparison.claims});
  const interactions = walk.edges.filter(edge => edge.kind === "calls" || edge.kind === "instantiates");
  const interfaces = walk.edges.filter(edge => edge.kind === "implements" || edge.kind === "extends").slice(0, 4);
  const describe = (edge: ArchitectureEdge, action: string): ArchitectureClaim => ({
    statement: `${firstLine(edge.from)} ${action} ${firstLine(edge.to)}${edge.detail ? ` (${edge.detail})` : ""}.`,
    basis: "derived",
    evidence: [edge.source],
  });

  if (discovered.serviceEdges.length) {
    sections.unshift({
      title: "Component dependencies",
      claims: discovered.serviceEdges.slice(0, 6).map(edge => ({
        statement: `${firstLine(edge.from)} depends on ${firstLine(edge.to)} ${edge.detail ?? ""}.`.trim(),
        basis: "derived",
        evidence: [edge.source],
      })),
    });
  }
  const entryFlows = selected.entries.flatMap(entry => {
    const edge = interactions.find(item => item.from === entry.handler);
    const context = entry.type === "extension-lifecycle" ? `The ${entry.name} export` : `The handler for ${entry.name}`;
    return edge
      ? [{
          statement: `${context} has a linked ${edge.kind === "instantiates" ? "construction of" : "call to"} ${firstLine(edge.to)}.`,
          basis: "derived" as const,
          evidence: [entry.source, edge.source],
        }]
      : [];
  });
  if (interfaces.length) sections.push({ title: "Interfaces and implementations", claims: interfaces.map(edge => describe(edge, edge.kind)) });
  if (interactions.length) {
    sections.unshift({
      title: "Observed interactions",
      claims: entryFlows.length
        ? entryFlows.slice(0, 5)
        : interactions.slice(0, 5).map(edge => describe(edge, edge.kind === "instantiates" ? "constructs" : "calls")),
    });
  }
  if (configured.boundaries.some(item => item.declaredTarget)) {
    sections.unshift({
      title: "Declared startup or lifecycle",
      claims: configured.boundaries
        .filter(item => item.declaredTarget)
        .slice(0, 4)
        .map(item => ({
          statement: `${item.label} points to ${item.declaredTarget}.${item.sourceTarget ? " That source file is published in this revision." : " The declared target is outside the analyzed source index."}`,
          basis: "extracted",
          evidence: [item.source],
        })),
    });
  }

  const participating = new Set(workflow.stages.map(stage => stage.symbolId.slice(0, stage.symbolId.lastIndexOf("."))));
  const componentProfiles = discovered.components.filter(c => question.intent !== "workflow" ||
    participating.has(symbolId(c.ref)) || workflow.stages.some(stage => stage.symbolId === symbolId(c.ref))).map(c => {
      if (question.intent !== "workflow") return c.profile;
      const operations = [...new Set(workflow.stages.filter(stage => c.methods.some(method => method.name === stage.symbolId.slice(stage.symbolId.indexOf("#") + 1)))
        .map(stage => stage.operation))];
      return { ...c.profile, summary: `${c.profile.name} participates through ${operations.join(", ")}.`,
        responsibilities: [`This investigation traces ${operations.join(", ")} in the selected workflow.`],
        responsibilityEvidence: c.profile.responsibilityEvidence.filter(claim => operations.includes(claim.method)),
        keyMethods: operations, dependencies: [] };
    });
  const componentBehavior = componentLeadClaims(componentProfiles, 4).map(({ component: _component, ...claim }) => ({
    ...claim, statement: `${_component.name} (${_component.role}): ${claim.statement}`,
  }));
  if (componentBehavior.length) sections.unshift({ title: "Behavior in major components", claims: componentBehavior });
  const directAnswer = comparison.claims.length ? comparison.claims.map(claim=>claim.statement).join(' ') + ' These contracts do not establish equivalent behavior or runtime selection.' :
    buildDirectAnswer(question, componentProfiles, workflow.stages, selected.entries, configured.boundaries, discovered.serviceEdges, walk.edges, referenceClaims);
  const factoryClaims: ArchitectureClaim[] = selected.entries.flatMap(entry => {
    if (!entry.handlerFactory || !entry.handler) return [];
    const handler = parseSymbolId(entry.handler), callback = intel.symbol(handler);
    const factory = intel.symbol({ path: entry.source.path, name: entry.handlerFactory });
    if (!callback || !factory) return [];
    const call = callback.calls.find(item => entry.handlerCalls?.includes(item.chain));
    return [{
      statement: `The registered callback for ${entry.name} is directly returned by local factory ${entry.handlerFactory}().${call ? ` Its callback body contains a static call site to ${call.chain}.` : ""} Runtime route execution and callback timing are not established.`,
      basis: "derived" as const,
      evidence: [...new Map([entry.source, intel.evidence(entry.source.path, factory.line), intel.evidence(handler.path, callback.line),
        ...(call ? [intel.evidence(handler.path, call.line)] : [])].map(source => [`${source.path}:${source.line}`, source])).values()],
    }];
  });
  const leadClaims = componentLeadClaims(componentProfiles, 4).map(({ component, ...claim }) => ({
    ...claim, statement: `${component.name} (${component.role}): ${claim.statement}`,
  }));
  const answerClaims: ArchitectureClaim[] = workflow.stages.length ? workflow.stages.slice(0, 3).map(stage => ({
    statement: `${stage.parent ? stage.transition + " " : `The ${question.operation ?? "requested"} investigation starts at ${stage.actor}.${stage.operation}. `}${stage.summary}`,
    basis: stage.basis, evidence: stage.evidence,
  })) : [...leadClaims, ...discovered.serviceEdges.slice(0, 3).map(edge => ({
      statement: `${firstLine(edge.from)} depends on ${firstLine(edge.to)}${edge.detail ? ` (${edge.detail})` : ""}. Runtime binding remains unverified.`,
      basis: "derived" as const, evidence: [edge.source],
    })), ...factoryClaims, ...comparison.claims,
    ...referenceClaims.slice(0, 3), ...sections.flatMap(section => section.claims)]
    .filter((claim, index, all) => all.findIndex(other => other.statement === claim.statement) === index)
    .slice(0, 8);

  return {
    intent: question.intent,
    goal: question,
    answerClaims: supported ? answerClaims : [],
    status: !supported ? "insufficient" : gaps.length || walk.limited || workflow.limited ? "partial" : "supported",
    directAnswer,
    components: componentProfiles,
    workflow: workflow.stages,
    sections: supported ? sections : [],
    roots,
    ...selected,
    boundaries: configured.boundaries.slice(0, 12),
    edges: supported ? uniqueEdges.slice(0, Math.max(28, workflow.edges.length)) : [],
    gaps,
    work: {
      candidatesConsidered: workflow.candidatesConsidered, lookaheadEdgesExamined: workflow.lookaheadEdgesExamined,
      selection: workflow.selection,
      paths: paths.length,
      stages: walk.stages + (workflow.stages.length ? 1 : 0),
      visited: walk.seen.size + workflow.visited,
      edgesExamined: walk.edgesExamined + workflow.edgesExamined,
      manifestsRead: configured.inspected,
      interfaceBridges: bridge.bridgeCount,
      adaptiveExpansions: walk.adaptiveExpansions,
      stop: !supported ? "no-anchor" : walk.limited || workflow.limited ? "budget" : "frontier-exhausted",
    },
  };
}
