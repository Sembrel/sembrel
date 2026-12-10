import type { Evidence, SymbolRef } from "./intelligence.ts";
import { InvestigationEvidence, observationScope, type BehaviorObservation } from "./investigation-evidence.ts";
import { investigationWords } from "./investigation-goal.ts";

export interface BehaviorClaim { statement: string; basis: "extracted" | "derived"; evidence: Evidence[]; method: string }

/** Failure leads require a source outcome in the requested failure scope. Generic
 * error logging and merely mentioning an error in a dispatcher do not qualify.
 * This is a source-selection obligation, not a proof of failure propagation. */
export function failureObservations(observations: BehaviorObservation[], terms: readonly string[]) {
  const normalized = new Set(terms.flatMap(investigationWords));
  const mentions = (value: string) => investigationWords(value).some(word => normalized.has(word));
  return observations.filter(item => {
    if (item.callback) return false;
    // Only the requested failure vocabulary can establish a failure guard. Query
    // subjects (e.g. "MCP") and adjacent nouns (e.g. "tool") are context, not a
    // failure condition; admitting them here promotes unrelated guarded errors.
    const guarded = item.conditions.some(guard => mentions(guard.expression));
    const caught = item.boundaries.some(boundary => boundary.kind === "catch handler");
    const call = item.kind === "call" && !/(?:^|\.)(?:log|logger|console|logService|_logService)\b/.test(item.expression);
    const sourceMentions = mentions(`${item.expression} ${item.invocation ?? ""} ${(item.arguments ?? []).join(" ")}`);
    const consequence = item.kind === "throw" || item.kind === "return" || item.kind === "write" ||
      call && /(?:reject|cancel|dispose|close|fail|abort)/i.test(item.expression) ||
      caught && call && sourceMentions || caught && call && guarded;
    return Boolean(consequence && (guarded || caught && sourceMentions));
  });
}

function eventRegistration(item: BehaviorObservation) {
  if (item.kind !== "call" || !item.invocation) return undefined;
  const eventApi = /(?:addEventListener|\.on|\.once|\.subscribe)$/.test(item.expression);
  if (!eventApi) return undefined;
  const event = item.arguments?.[0], callback = item.arguments?.[1];
  return event && /^['"`][^'"`]+['"`]$/.test(event) && callback && /^[A-Za-z_$][\w$]*$/.test(callback) && item.callbackTargetSite !== undefined
    ? { event: event.slice(1, -1), callback, site: item.callbackTargetSite } : undefined;
}

const citations = (item: BehaviorObservation) => [item.source, ...item.conditions.map(guard => guard.source),
  ...item.registrationConditions.map(guard => guard.source), ...item.boundaries.map(scope => scope.source),
  ...item.registrationBoundaries.map(scope => scope.source)];

/** Compose only an exact callback argument with a lexically resolved invocation
 * of the matching parameter. This is a source relation, never a delivery proof. */
export function callbackInvocationClaims(reader: InvestigationEvidence, caller: SymbolRef, call: BehaviorObservation,
  callee: SymbolRef, terms: string[] = [], candidateTarget = false): BehaviorClaim[] {
  if (!call.callbackArguments?.length) return [];
  const root = reader.describe(callee).find(scope => scope.relation === 'root');
  if (!root) return [];
  const calls = reader.inspect(callee).filter(item => item.kind === 'call' && item.invokedParameterOwner === root.site);
  const scopes = reader.describe(caller);
  const claims: BehaviorClaim[] = [];
  for (const argument of call.callbackArguments) {
    const callback = scopes.find(scope => scope.site === argument.site && scope.parent === call.callableSite);
    const invocation = calls.find(item => item.invokedParameterIndex === argument.index);
    if (!callback || !invocation) continue;
    const enclosingCallback = invocation.callableSite === root.site ? undefined : reader.inspect(callee).find(item =>
      item.kind === 'call' && item.callbackArguments?.some(nested => nested.site === invocation.callableSite));
    const nestedArgument = enclosingCallback?.callbackArguments?.find(nested => nested.site === invocation.callableSite);
    const body = behaviorClaims(reader, caller, {callableSite: callback.site, terms, max: 2, nestedCallbacks: false});
    claims.push({method: call.callable ?? caller.name, basis: 'derived',
      statement: `${caller.name} passes callback ${callback.name} as argument ${argument.index + 1} to ${call.expression}. ` +
        `${candidateTarget ? `If candidate implementation ${callee.name} is the runtime target, its source` : `${callee.name}'s source`} directly invokes the matching parameter ${root.parameterNames[argument.index]} as ${invocation.invocation}` +
        (enclosingCallback && nestedArgument ? ` inside a nested callback passed as argument ${nestedArgument.index + 1} to ${enclosingCallback.expression} at line ${enclosingCallback.source.line}` :
          observationScope(invocation) ? ` (${observationScope(invocation)})` : '') + '. ' +
        (body.length ? `If entered, that callback's source body is: ${body.map(claim => claim.statement).join('; ')} ` : '') +
        'This parameter-to-argument relationship does not establish path execution, callback scheduling, failure propagation or completion.',
      evidence: [...citations(call), root.source, ...citations(invocation), ...(enclosingCallback ? citations(enclosingCallback) : []), callback.source, ...body.flatMap(claim => claim.evidence)]});
  }
  return claims.slice(0,2);
}

/** Opposite arms of the same lexical guard assigning one result are alternatives,
 * even when both calls occupy the same line. No cross-call value or path proof is implied. */
export function behaviorAlternatives(observations: BehaviorObservation[], method: string): BehaviorClaim[] {
  const groups = new Map<string, BehaviorObservation[]>();
  for (const item of observations) {
    if (item.kind !== "call" || !item.resultBinding || !item.resultBindingSite || item.callback) continue;
    const key = `${item.callableSite}:${item.resultBindingSite}`;
    const group = groups.get(key) ?? []; group.push(item); groups.set(key, group);
  }
  const claims: BehaviorClaim[] = [];
  for (const items of groups.values()) {
    const alternative = items.find(item => item.conditions.some(guard => items.some(other =>
      other !== item && other.conditions.some(opposite => opposite.site === guard.site && opposite.truthy !== guard.truthy))));
    if (!alternative) continue;
    const selected = items.filter(item => item === alternative || item.conditions.some(guard => alternative.conditions.some(opposite =>
      guard.site === opposite.site && guard.truthy !== opposite.truthy))).slice(0, 4);
    claims.push({ method, basis: "extracted", statement: `Alternative branches in ${method} assign ${alternative.resultBinding}: ` +
      selected.map(item => `${observationScope(item)}: ${item.invocation}`).join("; ") +
      ". These are alternative source call sites, not successive steps; their runtime feasibility and subsequent value use are unverified.",
      evidence: selected.flatMap(citations) });
    if (claims.length >= 2) break;
  }
  return claims;
}

/** Source-level contracts retain callable ownership. Returned bodies are never
 * described as factory execution; lexical guards do not prove feasible paths. */
export function behaviorClaims(reader: InvestigationEvidence, ref: SymbolRef, options: { operation?: string; callableSite?: number; terms?: string[]; max?: number; focusSites?: readonly number[]; registeredCallbacks?: boolean; nestedCallbacks?: boolean } = {}): BehaviorClaim[] {
  const observations = reader.inspect(ref), scopes = reader.describe(ref);
  const claims: BehaviorClaim[] = [];
  const root = scopes.find(scope => scope.relation === "root");
  const exposed = scopes.filter(scope => scope.relation === "returned");
  const selected = options.callableSite !== undefined ? scopes.filter(scope => scope.site === options.callableSite) :
    options.operation ? scopes.filter(scope => scope.name === options.operation) : scopes.filter(scope => scope.relation !== "nested");
  if (!options.operation && root && exposed.length) {
    const state = root.state.slice(0, 4);
    claims.push({ method: root.name, basis: "extracted",
      statement: `${root.name} exposes returned operations ${exposed.map(scope => scope.name).join(", ")}.` +
        (state.length ? ` Its enclosing body declares ${state.map(item => `${item.name} = ${item.initializer}`).join("; ")}.` : "") +
        " The returned bodies describe later invocation; returning them does not execute them.",
      evidence: [root.source, ...exposed.map(scope => scope.source), ...state.map(item => item.source)] });
  }
  for (const scope of selected) {
    const own = observations.filter(item => item.callableSite === scope.site && (!options.focusSites?.length || options.focusSites.includes(item.site)));
    claims.push(...behaviorAlternatives(own, scope.name));
    if (options.registeredCallbacks) {
      const descendants = new Set([scope.site]);
      for (const callable of scopes) if (callable.parent && descendants.has(callable.parent)) descendants.add(callable.site);
      const registrations = observations.filter(item => item.kind === "call" && descendants.has(item.callableSite ?? -1) &&
        (!options.focusSites?.length || options.focusSites.includes(item.site)));
      for (const registration of registrations) {
      const registered = eventRegistration(registration);
      if (!registered) continue;
      const callback = scopes.find(candidate => candidate.site === registered.site);
      if (!callback) continue;
      const outcomes = behaviorClaims(reader, ref, { operation: callback.name, callableSite: callback.site, terms: options.terms, max: 2 });
      claims.push({ method: scope.name, basis: outcomes.some(claim => claim.basis === "derived") ? "derived" : "extracted",
        statement: `${scope.name} contains a registration call inside nested callable ${scopes.find(candidate => candidate.site === registration.callableSite)?.name ?? "callback"}: it passes nested callback ${callback.name} to ${registration.invocation} for event ${JSON.stringify(registered.event)}.` +
          (outcomes.length ? ` If invoked, its source body ${outcomes.map(claim => claim.statement.replace(/^In nested callable [^:]+: /, "")).join("; ")}` : " The callback body's outcome was not established.") +
          " This establishes source containment and a registration call in that body, not that its enclosing callback or the event callback runs, or that either completes.",
        evidence: [registration.source, ...registration.registrationBoundaries.map(boundary => boundary.source), callback.source, ...outcomes.flatMap(claim => claim.evidence)] });
      }
    }
    const qualifier = (item: BehaviorObservation) => observationScope(item)
      .replace(scope.relation === "returned" ? /Inside a nested callable \(execution unverified\),? ?/ : /$^/, "").trim();
    const inputCall = (item: BehaviorObservation) => item.kind === 'call' && scope.inputs.some(input =>
      /^[A-Za-z_$][\w$]*$/.test(input) && (item.expression === input || item.expression.startsWith(input+'.')));
    const flows = own.filter(item => item.kind === "call" && item.inputs?.some(input => /[\w.$]+\s*\(/.test(input.initializer))).slice(0, 2);
    for (const item of flows) {
      const inputs = item.inputs!.filter(input => /[\w.$]+\s*\(/.test(input.initializer));
      claims.push({ method: scope.name, basis: "derived", statement: `${scope.relation === "returned" ? "On invocation of returned operation " : "Within "}${scope.name}, the source binds ${inputs.map(input => `${input.name} to ${input.initializer}`).join("; ")} and passes ${inputs.map(input => input.name).join(", ")} into ${item.invocation}.` +
        (qualifier(item) ? ` Scope: ${qualifier(item)}.` : ""), evidence: [...citations(item), ...inputs.map(input => input.source)] });
    }
    if (scope.relation === "root" && exposed.length) continue;
    const ranked = own.filter(item => !(item.kind === "return" && scopes.some(scope => scope.relation === "returned" && scope.source.line === item.source.line)) &&
      !(item.kind === "call" && own.some(exit => exit.kind === "return" && exit.source.line === item.source.line && exit.expression === item.invocation)) &&
      !(item.kind === "call" && own.some(exit => exit.kind === "throw" && exit.source.line === item.source.line && exit.expression === item.invocation)))
      .map(item => ({ item, score: Number(item.kind === "write") * 6 + Number(item.kind === "throw") * 5 +
      Number(item.kind === "call") * 3 + Number(item.conditions.length > 0) * 2 +
      Number(inputCall(item)) * 10 + Number(item.kind === 'return' && !item.expression.includes('=>')) * 4 -
      Number(item.kind === 'write' && /\?\?=|\|\|=/.test(item.expression)) * 8 +
      (options.terms ?? []).filter(term => (item.invocation ?? item.expression).toLowerCase().includes(term)).length * 4 -
      Number(item.expression.includes("=>") || item.expression.length > 160 || item.kind === "return" && item.expression.startsWith("{")) * 20 -
      Number(/(?:^|\.)(?:log|trace|debug|info|warn|error)$/.test(item.expression)) * 6 }))
      .sort((a,b) => b.score - a.score || a.item.site - b.item.site).slice(0, 5).map(({item}) => item).sort((a,b) => a.site-b.site);
    const useful = ranked.filter(item => !(item.kind === "return" && item.expression.startsWith("{") && item.expression.length > 120));
    if (!useful.length) continue;
    const groups = new Map<string,string[]>();
    for (const item of useful) {
      const action = item.kind === "call" ? `calls ${item.invocation ?? item.expression}` :
        item.kind === "write" ? `assigns ${item.expression}` : `${item.kind === "throw" ? "throws" : "returns"} ${item.expression}`;
      const key = qualifier(item);
      const actions=groups.get(key)??[];actions.push(action);groups.set(key,actions);
    }
    const statements=[...groups].map(([qualifier,actions])=>qualifier ? `${qualifier}: ${actions.join('; ')}` : actions.join('; '));
    claims.push({ method: scope.name, basis: "extracted",
      statement: `${scope.relation === "returned" ? "On invocation, returned operation " : scope.relation === "nested" ? "In nested callable " : ""}${scope.name}${scope.inputs.length ? ` accepts ${scope.inputs.join(", ")};` : ":"} ${statements.join("; ")}.`,
      evidence: [scope.source, ...useful.flatMap(citations)] });
  }
  const selectedSites = new Set(selected.map(scope => scope.site));
  const descendants = new Set(selectedSites);
  for (const scope of scopes) if (scope.parent && descendants.has(scope.parent)) descendants.add(scope.site);
  for (const scope of scopes.filter(scope => scope.site !== options.callableSite && options.nestedCallbacks !== false && !options.registeredCallbacks && !options.focusSites?.length && scope.relation === "nested" && (!options.operation || descendants.has(scope.site))).slice(0, 3)) {
    const items = observations.filter(item => item.callableSite === scope.site && (item.kind === "call" || item.kind === "return" || item.kind === "throw")).slice(0, 3);
    if (items.length) claims.push({ method: scope.name, basis: "extracted", statement: `Nested callback ${scope.name}: ${items.map(item =>
      `${item.kind === "call" ? "calls" : item.kind === "return" ? "returns" : "throws"} ${item.invocation ?? item.expression} (${observationScope(item)})`).join("; ")}; callback delivery and completion are unverified.`, evidence: [scope.source, ...items.flatMap(citations)] });
  }
  return claims.slice(0, options.max ?? 6);
}
