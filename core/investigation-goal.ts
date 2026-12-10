/** Query vocabulary selects evidence to inspect; it never establishes a source fact. */
export const investigationWords = (value: string): string[] => value.normalize("NFKC")
  .replace(/\bplug(?:-?in)s+\b/gi, "plugin")
  .replace(/\bmodel context protocol\b/gi, "mcp")
  .replace(/\b([A-Z]{2,})s\b/g, "$1")
  .replace(/([A-Z]+)([A-Z][a-z])/g, "$1 $2")
  .replace(/([a-z\d])([A-Z])/g, "$1 $2")
  .toLowerCase().match(/[a-z][a-z0-9]+/g)
  ?.map(word => word === "does" ? "do" : word.length > 4 && /ies$/.test(word) ? `${word.slice(0, -3)}y`
    : word.length > 4 && /(?:ches|shes|xes|zes|oes|sses)$/.test(word) ? word.slice(0, -2)
      : word.length > 3 && /s$/.test(word) && !/(?:ss|us|is)$/.test(word) ? word.slice(0, -1) : word) ?? [];

const operations: Record<string, readonly string[]> = {
  send: ["send", "sent", "submit", "submitted", "accept", "dispatch", "post", "propose", "proposed"],
  cancel: ["cancel", "cancelled", "canceled", "cancelling", "canceling", "cancellation", "abort", "aborted", "interrupt"],
  retry: ["retry", "retries", "retried", "retrying", "resend", "rerun", "replay"],
  create: ["create", "created", "creating", "new", "initialize", "initialized", "initialise", "init", "allocate", "allocated"],
  delete: ["delete", "deleted", "deleting", "remove", "removed", "erase", "clear"],
  restore: ["restore", "restored", "restoring", "resume"],
  load: ["load", "loaded", "loading", "deserialize", "deserialized", "deserializing"],
  read: ["read", "reads", "reading", "fetch", "fetches", "fetching", "retrieve", "retrieved", "retrieving"],
  save: ["save", "saved", "store", "stored", "persist", "persisted", "write", "serialize"],
  connect: ["connect", "connected", "connecting", "handshake"],
  disconnect: ["disconnect", "disconnected", "disconnecting", "lost", "disconnection"],
  fail: ["fail", "failed", "failure", "error", "exception", "throw", "thrown", "reject", "catch", "crash", "crashed", "crashes"],
  failover: ["recover", "recovery", "rollback", "fallback", "failover", "compensate"],
  timeout: ["timeout", "timedout", "expire", "expired", "expiration"],
  invoke: ["invoke", "invoked", "invocation", "execute", "executed", "execution", "call", "calls", "called", "calling"],
  unsubscribe: ["unsubscribe", "unsubscribed", "unsubscribing", "unsubscription", "unregister", "unregistered", "unregistering", "detach", "detached"],
  enqueue: ["enqueue", "enqueued", "queue", "queued"],
  emit: ["emit", "emitted", "emission", "publish", "published"],
  start: ["start", "started", "starting", "startup", "boot", "bootstrap", "launch"],
  stop: ["stop", "stopped", "shutdown", "terminate", "terminated", "close", "closed", "dispose", "release", "released"],
  activate: ["activate", "activated", "activation", "enable"],
  deactivate: ["deactivate", "deactivated", "deactivation", "disable"],
  handle: ["handle", "handled", "process", "processed", "route", "routed"],
  authenticate: ["authenticate", "authentication", "login", "signin"],
  authorize: ["authorize", "authorization", "authorise", "permission"],
  pay: ["pay", "paid", "payment", "charge", "charged"],
  update: ["update", "updated", "edit", "modify", "modified", "change", "changed", "changing"],
};
const contextualOperationAliases: Record<string, readonly string[]> = {
  disconnect: ["drop", "dropped"],
  // Restoration can delegate to loading, but supplying data for a load does not
  // by itself establish a persisted-state restoration operation. Retrieval only.
  restore: ["load", "loaded", "loading", "deserialize"],
};
const operationContextAliases: Record<string, string> = {
  drop: "disconnect",
  dropped: "disconnect",
};
const operationContext = /\b(?:connection|transport|socket|network|server|client)\b/i;
const operationByWord = new Map(Object.entries(operations).flatMap(([operation, forms]) =>
  forms.flatMap(form => [form, ...investigationWords(form)].map(word => [word, operation] as const))));
export const operationOf = (word: string) => operationByWord.get(word);
export const operationTerms = (operation: string | undefined): string[] => operation
  ? [...new Set([operation, ...(operations[operation] ?? []), ...(operations[operation] ?? []).flatMap(investigationWords),
    ...(contextualOperationAliases[operation] ?? []), ...(contextualOperationAliases[operation] ?? []).flatMap(investigationWords)])] : [];

function operationInContext(word: string, context: string): string | undefined {
  const contextual = operationContextAliases[word];
  return contextual && operationContext.test(context) ? contextual : operationOf(word);
}

/** Conservative morphology for candidate retrieval only. A matching stem never
 * establishes behavior; every selected lead still needs source evidence. */
export function investigationForms(word: string): string[] {
  const forms = new Set([word]);
  if (word.endsWith("ization") && word.length > 9) {
    const base = word.slice(0, -7);
    forms.add(`${base}ize`);
    forms.add(`${base}ise`);
  } else if (word.endsWith("ation") && word.length > 7) {
    const base = word.slice(0, -5);
    forms.add(`${base}ate`);
    forms.add(`${base}e`);
  } else if (word.endsWith("ing") && word.length > 5) {
    forms.add(word.slice(0, -3));
    forms.add(`${word.slice(0, -3)}e`);
    if (/([b-df-hj-np-tv-z])\1$/.test(word.slice(0, -3))) forms.add(word.slice(0, -4));
  } else if (word.endsWith("ed") && word.length > 4) {
    const base = word.slice(0, -2);
    forms.add(base);
    forms.add(`${base}e`);
    if (/([b-df-hj-np-tv-z])\1$/.test(base)) {
      forms.add(base.slice(0, -1));
      forms.add(`${base.slice(0, -1)}e`);
    }
  } else if (word.endsWith("er") && word.length > 5) {
    forms.add(word.slice(0, -2));
    forms.add(`${word.slice(0, -2)}e`);
  }
  return [...forms].filter(form => form === word || form.length >= 4);
}

const stop = new Set("the a an in on of to for with from by at via is are was were be been being user someone developer client system subsystem feature component module code how what when where which who whom whose does do did happen after before during through into about this that these those their its active available configured application app program repository work get between and or if then happens will can could would should may might must whether all any both another implemented implement implementation".split(" "));
const contextual = new Set(["message", "request", "response", "input", "output", "data", "state", "action", "operation", "event", "invocation",
  "function", "result", "value",
  "tool", "server", "service", "connection", "transport", "model", "launcher",
  "local", "remote", "persistent", "persistence", "stored", "current", "active", "available", "configured", "http", "api", "cli", "ui"]);
const structural = new Set(["major", "architecture", "implementation", "relationship", "difference", "differ", "interact", "interaction", "work", "works", "move", "system", "subsystem", "application", "program", "repository", "depend", "call", "component", "affect", "affected", "associate", "associated", "relate", "related", "consume", "modify", "change", "read", "write", "use"]);

export interface InvestigationGoal {
  intent: "architecture" | "startup" | "lifecycle" | "workflow";
  subjects: string[];
  actionTerms: string[];
  operations: string[];
  operation?: string;
  targets: string[];
  conditions: string[];
  conditionTerms: string[];
  references: string[];
  repositoryWide: boolean;
  focusTags: string[];
  raw: string;
}

/** Separate the requested operation from the object and from a concurrent/lifecycle condition. */
export function investigationGoal(query: string): InvestigationGoal | undefined {
  const raw = query.trim().replace(/[?!.]+$/, "");
  const directTrace = /^trace\s+(?!what happens\b)/i.test(raw);
  const words = investigationWords(raw);
  const focusTags = [
    words.some(w => /^(?:telemetry|otel|logging|log|metric|analytics|survey)$/.test(w)) ? "telemetry" : "",
    words.some(w => /^(?:test|spec|mock|smoke|benchmark)$/.test(w)) ? "test" : "",
    words.some(w => /^(?:ui|picker|icon|hover|tooltip|overlay|banner|css|style|layout|render|renderer)$/.test(w)) ? "ui" : "",
  ].filter(Boolean);
  const clause = raw.replace(/^(?:trace\s+)?what happens (?:when|after|if)\s+/i, "").replace(/^trace\s+/i, "");
  const boundary = /\b(during|while|after|before|mid(?:way)?(?:\s+through)?)\b/i.exec(clause);
  const mainClause = boundary ? clause.slice(0, boundary.index) : clause;
  const mainWords = investigationWords(mainClause.replace(/shut down/gi, "shutdown").replace(/times? out/gi, "timeout"));
  const requested = mainWords.map(word => operationInContext(word, mainClause)).filter((w): w is string => !!w);
  const workQuestion = /^how (?:does|do|did) .+ works?$/i.test(raw);
  const handlingQuestion = /^how (?:is|are|was|were) .+ handled$/i.test(raw);
  // In "How does authentication work?" the nominal topic resembles an operation.
  // In "How are expired credentials handled?" the handling verb is the requested action.
  const compound = /\b(?:and|or)\b/i.test(mainClause);
  const operations = workQuestion ? [] : handlingQuestion ? ["handle"] : [...new Set(compound ? requested : directTrace ? requested.slice(0, 1) : requested.slice(-1))];
  const operation = operations.length > 1 && ((operations.includes("start") && operations.includes("stop")) ||
    (operations.includes("activate") && operations.includes("deactivate"))) ? "lifecycle" : operations.at(-1);
  const dataArchitecture = /^(?:where (?:is|are)|which components? (?:consume|modify|change|read|write|use)|what modifies|what could be affected|what depends on|what calls|how does data move)\b/i.test(raw);
  const architecture = /\b(?:architecture|subsystems?|major components?|relationship between|difference between|differ|interact|depends? on|calls?\s+[\w.$#]+|what calls|what modifies|which components? (?:consume|modify|use|depend)|how does data mov\w* between|associated with|related to|linked to)\b/i.test(raw) ||
    workQuestion || /^(?:explain|describe|show me)\b/i.test(raw) && !operation;
  const behavioral = directTrace && requested.length > 0 || /^(?:trace )?what happens\b/i.test(raw) ||
    /^how (?:is|are|does|do)\b/i.test(raw) && requested.length > 0;
  if (!architecture && !behavioral && !dataArchitecture) return undefined;
  const intent: InvestigationGoal["intent"] = architecture || dataArchitecture ? "architecture" : operation === "start" ? "startup"
    : operation === "lifecycle" || operation === "stop" || operation === "activate" || operation === "deactivate" ? "lifecycle" : "workflow";
  const references = [...new Set(raw.match(/\b(?:[A-Za-z_$][A-Za-z0-9_$]*(?:[.#][A-Za-z_$][A-Za-z0-9_$]*)+|[A-Za-z_$]*[a-z][A-Z][A-Za-z0-9_$]*|[A-Za-z][A-Za-z0-9]*_[A-Za-z0-9_]+|[ITE][A-Z][A-Za-z0-9_$]+)\b/g) ?? [])].slice(0, 6);
  const associatedEvidenceQuery = references.length > 0 && /\b(?:associated with|related to|linked to)\b/i.test(raw) && /\b(?:tests?|routes?)\b/i.test(raw);
  const targets = mainWords.filter(w => !stop.has(w) && !structural.has(w) && !["exploration", "analysis"].includes(w) && !(associatedEvidenceQuery && ["test", "route"].includes(w)) &&
    (dataArchitecture ? !operationInContext(w, mainClause) : directTrace ? !operationInContext(w, mainClause)
      : !operationInContext(w, mainClause) || !operations.includes(operationInContext(w, mainClause)!)));
  // Context words never count as an action ("cancel request" cannot match "sendRequest").
  const specific = targets.filter(w => !contextual.has(w) &&
    (workQuestion || !operationInContext(w, mainClause) || operations.includes(operationInContext(w, mainClause)!)));
  const conditionTerms = boundary ? investigationWords(clause.slice(boundary.index + boundary[0].length))
    .filter(w => !stop.has(w) && (!structural.has(w) || operationOf(w))) : [];
  const conditionSubjects = conditionTerms.filter(word => !contextual.has(word) && !operationOf(word));
  const subjects = [...new Set(specific.length ? specific : conditionSubjects.length ? conditionSubjects : targets.filter(word => !operationOf(word)))].slice(0, 8);
  const broadData = dataArchitecture && subjects.every(word => ["state", "data", "storage", "database", "persistence"].includes(word));
  const repositoryWide = (subjects.length === 0 || subjects.every(word => ["service", "startup"].includes(word))) && /\b(?:application|app|repository|program|system|subsystems?|startup|bootstrap|major components?|entry points?|integrations?|background operations?)\b/i.test(raw) || broadData;
  const actionTerms = [...new Set(operations.flatMap(operationTerms))];
  return { intent, subjects, actionTerms: dataArchitecture ? [] : actionTerms, operations: dataArchitecture ? [] : operations,
    operation: dataArchitecture ? undefined : operation, references,
    targets: [...new Set(targets)], conditions: boundary ? [clause.slice(boundary.index)] : [], conditionTerms,
    repositoryWide, focusTags, raw };
}
