import assert from "node:assert/strict";
import test from "node:test";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { coldWorkspace, finishIntelligence } from "../eval/cold-start.ts";
import { investigationForms, investigationGoal, operationOf, operationTerms } from "../core/investigation-goal.ts";
import { InvestigationEvidence, observationScope } from "../core/investigation-evidence.ts";
import { analyzeSource } from "../core/code-analysis.ts";
import { Intelligence } from "../core/intelligence.ts";
import { failureObservations } from "../core/investigation-behavior.ts";
import { syncRepo } from "../core/service.ts";
import type { investigate } from "../core/intelligence-synthesis.ts";

const files = {
  "src/parcel/controller.ts": `import { ParcelStore } from './store';
    export class ParcelController {
      constructor(private store: ParcelStore) {}
      sendParcel(id:string) { this.prepareParcel(id); this.store.saveParcel(id); return this.respond(id); }
      prepareParcel(id:string) { if (!id) throw new Error('id required'); return id; }
      respond(id:string) { return {id}; }
      cancelParcel(id:string) { if (!id) return; this.store.removeParcel(id); }
      retryParcel(id:string) { return this.sendParcel(id); }
      restoreParcel(id:string) { return this.store.loadParcel(id); }
      deleteParcel(id:string) { return this.store.removeParcel(id); }
      recoverFromDisconnect(id:string) { return this.cancelParcel(id); }
    }`,
  "src/parcel/store.ts": `export class ParcelStore {
    private items = new Map<string,string>();
    saveParcel(id:string) { this.items.set(id,id); }
    removeParcel(id:string) { this.items.delete(id); }
    loadParcel(id:string) { return this.items.get(id); }
  }`,
  "src/parcel/lifecycle.ts": `export class ParcelLifecycle {
    startParcel() { return this.connect(); }
    stopParcel() { return this.close(); }
    connect() { return true; }
    close() { return true; }
  }`,
  "src/parcel/dispatch.ts": `export interface ParcelPort { invokeParcel():void }
    export class NorthParcelPort implements ParcelPort { invokeParcel() { return 1; } }
    export class SouthParcelPort implements ParcelPort { invokeParcel() { return 2; } }
    export function invokeParcel(port:ParcelPort) { return port.invokeParcel(); }`,
  "src/telemetry/parcel.ts": `export function sendParcelTelemetry(id:string) { return id; }`,
};

test("investigation goals retain the operation, object and concurrent condition", () => {
  for (const [verb, operation] of [["sends", "send"], ["cancels", "cancel"], ["retries", "retry"], ["restores", "restore"], ["deletes", "delete"]]) {
    const goal = investigationGoal(`What happens when a user ${verb} a parcel request?`)!;
    assert.equal(goal.operation, operation);
    assert.deepEqual(goal.subjects, ["parcel"]);
    assert.ok(!goal.actionTerms.includes("request"));
  }
  const goal = investigationGoal("What happens if a parcel transport disconnects during an invocation?")!;
  assert.equal(goal.operation, "disconnect");
  assert.deepEqual(goal.conditions, ["during an invocation"]);
  assert.ok(!goal.subjects.includes("invocation"));
  const dropped = investigationGoal("Trace what happens if the MCP connection drops mid-call")!;
  assert.equal(dropped.operation, "disconnect");
  assert.deepEqual(dropped.subjects, ["mcp"]);
  assert.deepEqual(dropped.conditions, ["mid-call"]);
  assert.ok(dropped.conditionTerms.includes("call"));
  assert.ok(dropped.actionTerms.includes("drop"));
  assert.deepEqual(investigationGoal("What happens when a parcel drops?")?.operations, []);
  assert.equal(investigationGoal("How is a parcel request aborted?")?.operation, "cancel");
  const nominal = investigationGoal("How does authentication work?")!;
  assert.equal(nominal.intent, "architecture");
  assert.equal(nominal.operation, undefined);
  assert.ok(nominal.subjects.includes("authentication"));
  const handled = investigationGoal("How are expired MCP credentials handled?")!;
  assert.equal(handled.operation, "handle");
  assert.ok(!handled.subjects.includes("expired"));
  assert.ok(handled.targets.includes("expired"));
  const lifecycle = investigationGoal("How is an MCP server started and stopped?")!;
  assert.equal(lifecycle.intent, "lifecycle");
  assert.deepEqual(lifecycle.operations, ["start", "stop"]);
  assert.equal(investigationGoal("What happens if a read worker crashes?")?.operation, "fail");
  assert.ok(investigationGoal("How do plug-inss and credentails work?")?.subjects.includes("plugin"));
  assert.deepEqual(investigationGoal("How are parcel retries implemented?")?.subjects, ["parcel"]);
  assert.equal(investigationGoal("What happens when a parcel listener is unsubscribed?")?.operation,"unsubscribe");
  assert.equal(investigationGoal("What happens when a debounced function is called?")?.operation,"invoke");
  const directTrace = investigationGoal("Trace restoring a saved chat conversation")!;
  assert.equal(directTrace.intent, "workflow");
  assert.equal(directTrace.operation, "restore");
  assert.deepEqual(directTrace.subjects, ["chat", "conversation"]);
  assert.ok(!directTrace.operations.includes("save"));
  assert.equal(investigationGoal("Trace loading a parcel from data")?.operation, "load");
  const conditionalTrace = investigationGoal("Trace retrying a request after a timeout")!;
  assert.equal(conditionalTrace.operation, "retry");
  assert.deepEqual(conditionalTrace.conditions, ["after a timeout"]);
  const compoundTrace = investigationGoal("Trace creating and restoring a session")!;
  assert.deepEqual(compoundTrace.operations, ["create", "restore"]);
  assert.ok(operationTerms("unsubscribe").includes("unsubscribed"));
  assert.ok(operationTerms("invoke").includes("called"));
  assert.ok(investigationForms("debounced").includes("debounce"));
  assert.ok(investigationForms("debouncing").includes("debounce"));
  assert.deepEqual(investigationForms("job"),["job"]);
  assert.deepEqual(investigationGoal("How is a parcel sent via a request?")?.subjects, ["parcel"]);
  assert.deepEqual(investigationGoal("What modifies the parcel model?")?.subjects, ["parcel"]);
  assert.equal(investigationGoal("How are services initialized at startup?")?.repositoryWide,true);
});

test("unique one-letter and transposition corrections only expand scoped retrieval", () => {
  const p = coldWorkspace({
    "src/plugins/pluginHost.ts": `export class PluginHost {
      registerPlugin(credentials: CredentialService) { return credentials.verifyCredential('token'); }
    }
    export class CredentialService {
      constructor(private credentialStore: CredentialStore) {}
      verifyCredential(value:string) { return this.credentialStore.readCredential(value); }
    }
    export class CredentialStore { readCredential(value:string) { return value; } }`,
  });
  try {
    const result = p.ask({ operation:"investigate",query:"How do plug-inss and credentails work?" }).answer as import("../core/architecture-investigation.ts").ArchitectureAnswer;
    assert.ok(result.goal.subjects.includes("credential"));
    assert.ok(result.components.some(component => component.name === "CredentialService"), JSON.stringify({subjects:result.goal.subjects,roots:result.roots,components:result.components.map(component=>component.name),gaps:result.gaps}));
    assert.ok(result.gaps.some(gap => /credentail to credential/.test(gap)));
    assert.ok(result.answerClaims.every(claim => claim.evidence.every(source => source.blob)));
  } finally { p.dispose(); }
});

test("source slices preserve execution boundaries, same-line ownership, and unresolved local calls", () => {
  const p = coldWorkspace({
    "src/parcel.ts": `export function sendParcel(enabled:boolean, failed:boolean, pending:any) {
      if (enabled) register(() => { if (failed) pending.cancel(); });
      try { pending.send(); } catch (err) { pending.reject(err); register(() => pending.close()); }
      for (const item of [1]) pending.save(item);
      enabled && pending.emit();
      return enabled ? pending.resolve() : pending.reject();
    }
    export class North { sendParcel() { return 41; } } export class South { sendParcel() { return 42; } }
    export function pending() { return { cancel() {} }; }
    export function register(fn:Function) { return fn; }`,
  });
  try {
    const intel = new Intelligence(p.store,p.workspace), reader = new InvestigationEvidence(intel);
    const ref = {path:"src/parcel.ts", name:"sendParcel"};
    const observations = reader.inspect(ref);
    const cancel = observations.find(item => item.expression === "pending.cancel")!;
    assert.deepEqual(cancel.conditions.map(item => item.expression), ["failed"]);
    assert.deepEqual(cancel.registrationConditions.map(item => item.expression), ["enabled"]);
    assert.ok(cancel.callback);
    assert.match(observationScope(cancel), /not an execution-time guard/);
    for (const [expression, kind] of [["pending.reject","catch handler"],["pending.save","loop"],["pending.emit","short-circuit expression"],["pending.resolve","conditional expression"]])
      assert.ok(observations.some(item => item.expression === expression && item.boundaries.some(boundary => boundary.kind === kind)));
    assert.ok(observations.find(item => item.expression === "pending.emit")?.conditions.some(guard => guard.expression === "enabled" && guard.truthy));
    assert.ok(observations.find(item => item.expression === "pending.resolve")?.conditions.some(guard => guard.expression === "enabled" && guard.truthy));
    assert.ok(observations.filter(item => item.expression === "pending.reject").some(item => item.conditions.some(guard => guard.expression === "enabled" && !guard.truthy)));
    const close = observations.find(item => item.expression === "pending.close")!;
    assert.equal(close.boundaries.length,0);
    assert.ok(close.registrationBoundaries.some(boundary => boundary.kind === "catch handler"));
    assert.ok(reader.inspect({path:ref.path,name:"North.sendParcel"}).some(item => item.expression === "41"));
    assert.ok(reader.inspect({path:ref.path,name:"South.sendParcel"}).some(item => item.expression === "42"));
    const sym = intel.symbol(ref)!;
    assert.ok(sym.calls.some(call => call.chain === "pending.cancel" && call.local));
    assert.ok(intel.outgoing(ref).some(edge => edge.detail.includes("pending.cancel") && edge.resolution === "unresolved" && !edge.targetPath));
    assert.ok(!intel.outgoing(ref).some(edge => edge.target === "pending" && edge.resolution === "resolved"));
  } finally { p.dispose(); }
});

test("architecture responsibilities preserve callback scope and demote documented test helpers", () => {
  const p = coldWorkspace({ "src/parcel.ts": `export class ParcelService {
    startParcel(enabled:boolean) { register(() => { if (!enabled) return; sendParcel(); }); }
    /** For test use only */
    setParcelTestState(value:string) { this.state=value; if (!value) throw new Error('test'); return this.state; }
    state='';
  }
  export function register(fn:Function) { return fn; }
  export function sendParcel() { return true; }` });
  try {
    const result = p.ask({ operation: "investigate", query: "How does parcel work?" }) as unknown as ReturnType<typeof investigate>;
    assert.equal(result.kind, "architecture");
    if (result.kind !== "architecture") return;
    const component = result.answer.components.find(item => item.name === "ParcelService")!;
    assert.ok(component);
    assert.ok(!component.keyMethods.includes("setParcelTestState"));
    assert.ok(component.responsibilityEvidence.every(claim => claim.method !== "setParcelTestState"));
    const callbackReturn = component.responsibilityEvidence.find(claim => /returns undefined/.test(claim.statement))!;
    assert.match(callbackReturn.statement, /nested callable \(execution unverified\)/);
    assert.match(callbackReturn.statement, /\(!enabled\) is truthy/);
    assert.ok(callbackReturn.evidence.length >= 2);
  } finally { p.dispose(); }
});

test("operation investigations cite real caller edges, keep siblings separate and disclose dispatch", () => {
  const p = coldWorkspace(files);
  const ask = (query:string) => p.ask({ operation:"investigate",query }) as unknown as ReturnType<typeof investigate>;
  try {
    for (const [verb, name] of [["sends", "sendParcel"], ["cancels", "cancelParcel"], ["retries", "retryParcel"], ["restores", "restoreParcel"], ["deletes", "deleteParcel"]]) {
      const result = ask(`What happens when a user ${verb} a parcel request?`);
      assert.equal(result.kind, "architecture");
      if (result.kind !== "architecture") continue;
      assert.equal(result.answer.workflow[0].operation, name);
      assert.ok(result.answer.answerClaims.every(claim => claim.evidence.length));
      if (verb === "cancels" || verb === "deletes") assert.ok(!JSON.stringify(result.answer.workflow).includes("sendParcel"));
      const stages = new Set(result.answer.workflow.map(stage => stage.symbolId));
      for (const stage of result.answer.workflow.filter(stage => stage.parent)) {
        assert.ok(stages.has(stage.parent!));
        assert.ok(result.answer.edges.some(edge => edge.kind === "calls" && edge.from === stage.parent && edge.to === stage.symbolId));
      }
    }
    const send = ask("What happens when a user sends a parcel?");
    if (send.kind !== "architecture") throw new Error("Expected workflow");
    const siblings = send.answer.workflow.filter(stage => /prepareParcel|saveParcel|respond/.test(stage.operation));
    assert.equal(siblings.length, 3);
    assert.equal(new Set(siblings.map(stage => stage.parent)).size, 1);
    assert.ok(!send.answer.directAnswer.includes(" -> "));
    const ambiguous = ask("What happens when a parcel is invoked?");
    if (ambiguous.kind !== "architecture") throw new Error("Expected workflow");
    assert.ok(ambiguous.answer.workflow.some(stage => stage.unresolved?.some(gap => gap.includes("candidate implementations"))));
    assert.ok(!ambiguous.answer.workflow.some(stage => /NorthParcelPort|SouthParcelPort/.test(stage.actor)));
    const lifecycle = ask("How is a parcel service started and stopped?");
    if (lifecycle.kind !== "architecture") throw new Error("Expected lifecycle investigation");
    assert.equal(lifecycle.answer.intent,"lifecycle");
    assert.ok(lifecycle.answer.workflow.some(stage => stage.operation === "startParcel"));
    assert.ok(lifecycle.answer.workflow.some(stage => stage.operation === "stopParcel"));
    assert.ok(lifecycle.answer.gaps.some(gap => gap.includes("relative execution order is not established")));
  } finally { p.dispose(); }
});

test("ordinary empty-action and punctuation queries never produce SQL syntax errors", () => {
  const p = coldWorkspace(files);
  try {
    const queries = ["What happens when a parcel exists?", "What happens if a parcel transport disconnects during a request?",
      "What happens when a parcel is enqueued?", "What happens if (parcel) [fails] during 'request' invocation?!", "()", "'", "💬", "how", "what", "show", "'; DROP TABLE intel_symbols; --"];
    const count = p.store.get("SELECT count(*) AS n FROM intel_symbols")?.n;
    for (const query of queries) assert.doesNotThrow(() => p.ask({ operation:"investigate",query }),query);
    const injection = p.ask({operation:"investigate",query:"'; DROP TABLE intel_symbols; --"}) as {kind:string;symbols?:unknown[];entryPoints?:unknown[];noEvidence?:string};
    assert.equal(injection.kind,"research");
    assert.deepEqual(injection.symbols,[]);
    assert.deepEqual(injection.entryPoints,[]);
    assert.ok(injection.noEvidence);
    assert.equal(p.store.get("SELECT count(*) AS n FROM intel_symbols")?.n,count);
    for (const query of ["", " ", "\t\n"]) assert.throws(() => p.ask({operation:"investigate",query}));
  } finally { p.dispose(); }
});

test("operation objects remain relevant within the same subsystem and through retrieval aliases", () => {
  const p = coldWorkspace({
    "src/chat/model.ts": `export class ChatResponseModel {
      usage = 0;
      restoreUsage(usage:number) { this.usage = usage; }
    }`,
    "src/chat/session.ts": `export class ChatSessionStore {
      private saved = new Map<string,string>();
      readSession(sessionId:string) { return this.saved.get(sessionId); }
    }
    export class ChatService {
      private store = new ChatSessionStore();
      loadSessionFromData(data:{sessionId:string}) { return data; }
      acquireOrLoadSession(sessionId:string) { return this.acquireOrRestoreLocalSession(sessionId); }
      private acquireOrRestoreLocalSession(sessionId:string) { return this.store.readSession(sessionId); }
      restoreSession(sessionId:string) { return this.acquireOrLoadSession(sessionId); }
    }`,
    "src/chat/view.ts": `export class ChatWidget {
      state = '';
      restoreViewState(state:string) { this.state = state; }
    }`,
  });
  try {
    for (const object of ["conversation", "session"]) {
      const result = p.ask({operation:"investigate",query:`Trace restoring a saved chat ${object}`}) as unknown as ReturnType<typeof investigate>;
      assert.equal(result.kind,"architecture");
      if(result.kind !== "architecture") continue;
      assert.equal(result.answer.workflow[0]?.symbolId,"src/chat/session.ts#ChatService.restoreSession");
      assert.ok(result.answer.edges.some(edge => edge.from.endsWith("#ChatService.restoreSession") && edge.to.endsWith("#ChatService.acquireOrLoadSession") && edge.kind === "calls"));
      assert.ok(result.answer.workflow.some(stage => stage.symbolId.endsWith("#ChatService.acquireOrRestoreLocalSession")));
      assert.ok(result.answer.workflow.some(stage => stage.symbolId.endsWith("#ChatSessionStore.readSession")));
      assert.ok(!result.answer.workflow.some(stage => /loadSessionFromData|restoreUsage|restoreViewState/.test(stage.operation)));
    }
    const usage = p.ask({operation:"investigate",query:"Trace restoring chat usage"}) as unknown as ReturnType<typeof investigate>;
    assert.equal(usage.kind,"architecture");
    if(usage.kind === "architecture") assert.equal(usage.answer.workflow[0]?.operation,"restoreUsage");
  } finally { p.dispose(); }
});

test("restoration retains opposite source branches and keeps supplied-data loading distinct", () => {
  const p = coldWorkspace({
    "src/parcel/store.ts": `export class ParcelStore {
      readTransferredParcel(id:string) { return { id, source: 'transfer' }; }
      readParcel(id:string) { return { id, source: 'saved' }; }
    }`,
    "src/parcel/service.ts": `import {ParcelStore} from './store';
      export class ParcelService {
        store = new ParcelStore();
        restoreSavedParcel(id:string, transferred:boolean) {
          let parcel;
          if (transferred) { parcel = this.store.readTransferredParcel(id); } else { parcel = this.store.readParcel(id); }
          return this.loadParcelFromData(parcel);
        }
        loadParcelFromData(data:unknown) { return {value:data}; }
      }`,
  });
  try {
    const result = p.ask({operation:"investigate",query:"Trace restoring a saved parcel"}) as unknown as ReturnType<typeof investigate>;
    assert.equal(result.kind,"architecture");
    if(result.kind !== "architecture") return;
    const root = result.answer.workflow[0];
    assert.equal(root.operation,"restoreSavedParcel");
    const reads = result.answer.workflow.filter(stage => /read(?:Transferred)?Parcel/.test(stage.operation));
    assert.equal(reads.length,2);
    assert.ok(reads.every(stage => stage.parent === root.symbolId && stage.conditional));
    for (const read of reads) {
      assert.ok(result.answer.edges.some(edge => edge.from === root.symbolId && edge.to === read.symbolId));
      assert.match(read.transition!,/transferred/);
      assert.ok(read.evidence.some(source => source.path === 'src/parcel/service.ts' && source.line === 6));
    }
    assert.match(root.summary,/Alternative branches/);
    assert.match(root.summary,/readTransferredParcel/);
    assert.match(root.summary,/readParcel/);
    assert.match(root.summary,/not successive steps/);
    const supplied=p.ask({operation:"investigate",query:"Trace loading parcel from data"}) as unknown as ReturnType<typeof investigate>;
    assert.equal(supplied.kind,"architecture");
    if(supplied.kind==="architecture") {
      assert.equal(supplied.answer.workflow[0].operation,"loadParcelFromData", JSON.stringify({goal:supplied.answer.goal,work:supplied.answer.work}));
      assert.ok(!supplied.answer.workflow.some(stage=>/^read/.test(stage.operation)));
    }
  } finally { p.dispose(); }
});

test("investigation identity and cached conclusions follow the published source revision", () => {
  const p = coldWorkspace(files);
  const query = "What happens when a user cancels a parcel?";
  try {
    const first = p.ask({operation:"investigate",query});
    assert.deepEqual(first.investigation, {workspace:p.workspace,query,sourceRevision:first.sourceRevision,generation:first.generation});
    assert.equal((p.ask({operation:"investigate",query}).answer as {knowledgeStatus:string}).knowledgeStatus,"reused");
    writeFileSync(join(p.root,"src/parcel/controller.ts"), files["src/parcel/controller.ts"].replace("cancelParcel", "withdrawParcel").replace("this.cancelParcel", "this.withdrawParcel"));
    syncRepo(p.store,p.workspace); finishIntelligence(p.store,p.workspace);
    const next = p.ask({operation:"investigate",query});
    assert.notEqual(next.sourceRevision,first.sourceRevision);
    assert.equal((next.answer as {knowledgeStatus:string}).knowledgeStatus,"computed");
    assert.equal((next.answer as {status:string}).status,"insufficient");
  } finally { p.dispose(); }
});

test("repository-wide, state, relationship and inventory questions use bounded structural evidence", () => {
  const p = coldWorkspace({
    "src/orders.ts": `export class OrderStore {
      private orders = new Map<string,string>();
      saveOrder(id:string) { this.orders.set(id,id); }
      loadOrder(id:string) { return this.orders.get(id); }
    }
    export class OrderService {
      constructor(private readonly store:OrderStore) {}
      submitOrder(id:string) { this.store.saveOrder(id); return id; }
    }
    const app = { post(path:string, handler:Function) {} };
    export function mountOrders() { app.post('/orders', (req:any) => new OrderService(new OrderStore()).submitOrder(req.id)); }`,
    "src/auth.ts": `export class CredentialService { verifyCredential(id:string) { if (!id) throw new Error('missing'); return id; } }`,
  });
  try {
    const ask = (query:string) => p.ask({operation:"investigate",query}) as unknown as ReturnType<typeof investigate>;
    const architecture = ask("How does this application work?");
    assert.equal(architecture.kind,"architecture");
    if (architecture.kind === "architecture") {
      assert.equal(architecture.answer.goal.repositoryWide,true);
      assert.ok(architecture.answer.components.some(component => component.name === "OrderService"));
      assert.ok(architecture.answer.roots.length > 0);
    }
    const state = ask("Where is application state stored?");
    assert.equal(state.kind,"architecture");
    if (state.kind === "architecture") assert.equal(state.answer.goal.repositoryWide,true);
    const dependencies = ask("What depends on OrderStore?");
    assert.equal(dependencies.kind,"architecture");
    if (dependencies.kind === "architecture") assert.ok(dependencies.answer.answerClaims.some(claim => claim.statement.includes("OrderService") && claim.statement.includes("OrderStore")));
    const namedFlow = ask("How does data move between submitOrder and saveOrder?");
    assert.equal(namedFlow.kind,"architecture");
    if (namedFlow.kind === "architecture") assert.ok(namedFlow.answer.answerClaims.some(claim => claim.statement.includes("submitOrder") && claim.statement.includes("saveOrder")));
    const entries = ask("Identify application entry points.");
    assert.equal(entries.kind,"inventory");
    if (entries.kind === "inventory") assert.equal(entries.category,"entry-points");
  } finally { p.dispose(); }
});

test("topic discovery can seed from declarations and declared imports without path centrality", () => {
  const p = coldWorkspace({
    "src/core.ts": `import { identity } from "@acme/credential-client";
      export class CredentialVault { verifyCredential(value:string) { return identity(value); } }
      export class SessionStore { restoreSession(id:string) { return id; } }`,
    "src/routes.ts": `const app = { get(path:string, handler:Function) {} };
      export function mountRoutes() { app.get('/status', () => 'ok'); }`,
  });
  try {
    const ask = (query:string) => p.ask({operation:"investigate",query}) as unknown as ReturnType<typeof investigate>;
    const auth = ask("How does authentication work?");
    assert.equal(auth.kind,"architecture");
    if(auth.kind === "architecture") {
      assert.ok(auth.answer.components.some(component => component.name === "CredentialVault"));
      assert.ok(auth.answer.roots.some(root => root.path === "src"));
    }
    const route = ask("List all HTTP routes.");
    assert.equal(route.kind,"inventory");
    if(route.kind === "inventory") assert.ok(route.items.some(item => item.name === "GET /status"));
    const imports = ask("Identify external integrations.");
    assert.equal(imports.kind,"inventory");
    if(imports.kind === "inventory") {
      assert.ok(imports.items.some(item => item.name === "@acme/credential-client"));
      assert.ok(imports.items.every(item => item.evidence.blob));
    }
    const absent = ask("How does a lunar ephemeris scheduler work?");
    assert.equal(absent.kind,"architecture");
    if(absent.kind === "architecture") assert.equal(absent.answer.status,"insufficient");
  } finally { p.dispose(); }
});

test("Express routes registered through a local callback factory retain the callback body and factory evidence", () => {
  const p = coldWorkspace({
    "examples/content-negotiation/index.js": `const express = require('express');
      const app = express();
      const users = [{name:'Ada'}];
      function format(path) {
        const representations = require(path);
        return function(req, res) { res.format(representations); };
      }
      app.get('/users', format('./users'));
      app.get('/', function(req, res) { res.format({json: () => res.json(users)}); });`,
    "examples/content-negotiation/users.js": `exports.html = function(req, res) { res.send('<ul></ul>'); };
      exports.json = function(req, res) { res.json([{name:'Ada'}]); };`,
  });
  try {
    const result = p.ask({ operation: "investigate", query: "How does content negotiation work?" }) as unknown as ReturnType<typeof investigate>;
    assert.equal(result.kind, "architecture");
    if (result.kind !== "architecture") return;
    const route = result.answer.entries.find(item => item.name === "GET /users");
    assert.ok(route, JSON.stringify({ entries: result.answer.entries, roots: result.answer.roots, gaps: result.answer.gaps }));
    assert.equal(route.handlerFactory, "format");
    assert.equal(route.handler, "examples/content-negotiation/index.js#GET /users");
    assert.ok(route.handlerCalls?.includes("res.format"));
    assert.match(result.answer.directAnswer, /GET \/users is registered with the callback directly returned by local factory format/);
    const claim = result.answer.answerClaims.find(item => item.statement.includes("GET /users") && item.statement.includes("format"));
    assert.ok(claim);
    assert.ok(claim.evidence.some(source => source.path === route.source.path && source.line === route.source.line));
    assert.ok(claim.evidence.every(source => source.blob));
    const callbackCalls = p.store.all("SELECT target,kind,resolution,detail FROM intel_edges WHERE workspace_id=? AND path=? AND source=?",
      p.workspace, "examples/content-negotiation/index.js", "GET /users");
    assert.ok(callbackCalls.some(edge => String(edge.detail ?? "").includes("res.format") && edge.resolution === "unresolved"), JSON.stringify(callbackCalls));

    const branched = coldWorkspace({
      "src/routes.ts": `const app = { get(path:string, handler:Function) {} };
        function maybeHandler(flag:boolean) { if (flag) return () => 1; return () => 2; }
        app.get('/ambiguous', maybeHandler(true));`,
    });
    try {
      const analyzed = analyzeSource("src/routes.ts", `const app = { get(path:string, handler:Function) {} };
        function maybeHandler(flag:boolean) { if (flag) return () => 1; return () => 2; }
        app.get('/ambiguous', maybeHandler(true));`);
      assert.equal(analyzed.entries.some(item => item.name === "GET /ambiguous" && item.handlerFactory), false);
      assert.equal((branched.ask({ operation: "entry-points", type: "http-route" }) as { items: unknown[] }).items.length, 0);
    } finally { branched.dispose(); }
  } finally { p.dispose(); }
});

test("registered callbacks use exact callable spans, including same-line and factory callbacks", () => {
  const p = coldWorkspace({
    "src/routes.ts": `const app = { get(path:string, handler:Function) {} };
      function format() { return (req:any,res:any) => { if (req.accepted) return res.json('accepted'); return res.end(); }; }
      app.get('/first', (req:any,res:any) => res.send('first')); app.get('/second', (req:any,res:any) => res.send('second'));
      app.get('/factory', format());`,
  });
  try {
    const intel = new Intelligence(p.store,p.workspace), reader = new InvestigationEvidence(intel);
    const first = reader.inspect({path:'src/routes.ts',name:'GET /first'});
    const second = reader.inspect({path:'src/routes.ts',name:'GET /second'});
    assert.deepEqual(first.filter(item=>item.expression==='res.send').map(item=>item.arguments),[["'first'"]]);
    assert.deepEqual(second.filter(item=>item.expression==='res.send').map(item=>item.arguments),[["'second'"]]);
    const factory = reader.inspect({path:'src/routes.ts',name:'GET /factory'});
    assert.ok(factory.some(item=>item.expression==='res.json' && item.conditions.some(guard=>guard.expression==='req.accepted' && guard.truthy)));
    assert.ok(factory.some(item=>item.expression==='res.end' && item.conditions.some(guard=>guard.expression==='req.accepted' && !guard.truthy)));
    assert.ok(factory.every(item=>!item.callback && item.source.blob));
    assert.ok(intel.symbol({path:'src/routes.ts',name:'GET /first'})!.callableSpan);
    const base = intel.symbol.bind(intel);
    intel.symbol = ref => { const symbol=base(ref); return symbol && {...symbol, callableSpan:{start:1,end:1}}; };
    assert.deepEqual(new InvestigationEvidence(intel).inspect({path:'src/routes.ts',name:'GET /first'}),[],
      'an invalid exact span must not silently select a nearby callable');
  } finally { p.dispose(); }
});

test("local callback factories abstain on mutable, asynchronous, ambiguous and unavailable bindings", () => {
  const prelude = `const app = { get(path:string, handler:Function) {} }; `;
  for (const source of [
    `async function createHandler() { return () => 1; } app.get('/x',createHandler());`,
    `function* createHandler() { return () => 1; } app.get('/x',createHandler());`,
    `function createHandler() { return () => 1; } createHandler = replacement; app.get('/x',createHandler());`,
    `function createHandler() { return () => 1; } function createHandler() { return () => 2; } app.get('/x',createHandler());`,
    `app.get('/x',createHandler()); const createHandler = () => () => 1;`,
    `function createHandler() { return callback; const callback = () => 1; } app.get('/x',createHandler());`,
    `function createHandler(flag:boolean) { if(flag) return () => 1; return () => 2; } app.get('/x',createHandler(true));`,
    `import {createHandler} from './plugin'; app.get('/x',createHandler());`,
    `function createHandler() { return () => 1; } export function register(createHandler:Function) { app.get('/x',createHandler()); }`,
  ]) {
    const result = analyzeSource('src/routes.ts', prelude + source);
    assert.equal(result.entries.some(item=>item.handlerFactory),false,source);
  }
  const stable = analyzeSource('src/routes.ts',prelude +
    `const createHandler = () => { const callback = () => 1; return callback; }; app.get('/x',createHandler());`);
  assert.ok(stable.entries.some(item=>item.handlerFactory==='createHandler'));
});

test("failure workflows recover an exact catch caller without promoting unrelated conditional calls", () => {
  const p = coldWorkspace({
    'src/billing.ts': `export class BillingService {
      chargeInvoice(id:string) { try { return this.sendCharge(id); } catch (err) { return this.handleGatewayTimeout(id,err); } }
      sendCharge(id:string) { return id; }
      handleGatewayTimeout(id:string,err:unknown) { throw new Error('Gateway failed: '+id+String(err)); }
      renderInvoice(id:string,flag:boolean) { if (flag) return this.handleGatewayTimeout(id,'display'); return id; }
      watchInvoice(id:string) { register(() => this.handleGatewayTimeout(id,'event')); }
    } export function register(callback:Function) { return callback; }`,
  });
  try {
    const answer = p.ask({operation:'investigate',query:'What happens when the billing gateway times out?'}).answer as import('../core/architecture-investigation.ts').ArchitectureAnswer;
    assert.ok(answer.workflow.some(stage=>stage.symbolId.endsWith('#BillingService.chargeInvoice')),JSON.stringify(answer.workflow));
    const recovery = answer.edges.find(edge=>edge.from.endsWith('#BillingService.chargeInvoice') && edge.to.endsWith('#BillingService.handleGatewayTimeout'));
    assert.ok(recovery);
    const charge = answer.workflow.find(stage => stage.symbolId.endsWith('#BillingService.chargeInvoice'));
    assert.ok(charge?.summary.includes("handleGatewayTimeout"), JSON.stringify(charge));
    assert.ok(!charge?.summary.includes("sendCharge"), "failure-focused source inspection should omit the ordinary try-path call");
    assert.equal(recovery.conditional,true);
    assert.equal(recovery.resolution,'resolved');
    assert.ok(answer.workflow.find(stage=>stage.symbolId.endsWith('#BillingService.handleGatewayTimeout'))?.transition?.includes('catch handler'));
    assert.ok(answer.gaps.some(gap=>gap.includes('does not establish that only the requested failure type')));
    assert.ok(!answer.workflow.some(stage=>/renderInvoice|watchInvoice/.test(stage.symbolId)));
    assert.ok(answer.workflow.every(stage=>stage.evidence.every(source=>source.blob)));
  } finally {p.dispose();}
});

test("cancellation during an asynchronous delay follows the registered abort callback without asserting delivery", () => {
  const p = coldWorkspace({
    "src/retry.ts": `export function delayForRetry(options: { signal: AbortSignal }, delay: number) {
      return new Promise((resolve, reject) => {
        const onAbort = () => { clearTimeout(timer); reject(options.signal.reason); };
        const timer = setTimeout(resolve, delay);
        options.signal.addEventListener('abort', onAbort, { once: true });
      });
    }`,
  });
  try {
    const answer = p.ask({ operation: "investigate", query: "What happens if an AbortSignal aborts during a retry delay?" }).answer as import("../core/architecture-investigation.ts").ArchitectureAnswer;
    assert.notEqual(answer.status, "insufficient", JSON.stringify(answer.gaps));
    const delay = answer.workflow.find(stage => stage.symbolId.endsWith("#delayForRetry"));
    assert.ok(delay, JSON.stringify(answer.workflow));
    assert.match(delay.summary, /passes nested callback onAbort.*addEventListener.*abort/i);
    assert.match(delay.summary, /If invoked, its source body.*clearTimeout.*reject/i);
    assert.equal((delay.summary.match(/Nested callback onAbort:/g) ?? []).length,0,"the same callback should not appear a second time as an unrelated appendix");
    assert.ok(answer.gaps.some(gap => /event fires|event delivery|callback completes/i.test(gap)));
    assert.ok(delay.evidence.some(source => source.line === 5));
    assert.ok(delay.evidence.some(source => source.line === 3));
  } finally { p.dispose(); }
});

test("application shutdown uses the operation alias for a compound lifecycle lead", () => {
  const p = coldWorkspace({
    "src/application.ts": `export class Application {
      shutdownApplication(runtime: { runner: { shutdown(): Promise<void> }; plugins: { deactivateAll(): Promise<void> }; store: { close(): void } }) {
        return this.stop(runtime);
      }
      private stop(runtime: { runner: { shutdown(): Promise<void> }; plugins: { deactivateAll(): Promise<void> }; store: { close(): void } }) {
        return shutdownRuntime(runtime);
      }
    }
    export async function shutdownRuntime(runtime: { runner: { shutdown(): Promise<void> }; plugins: { deactivateAll(): Promise<void> }; store: { close(): void } }) {
      await runtime.runner.shutdown();
      await runtime.plugins.deactivateAll();
      runtime.store.close();
    }`,
  });
  try {
    const answer = p.ask({operation:"investigate",query:"How does the application shut down?"}).answer as import('../core/architecture-investigation.ts').ArchitectureAnswer;
    assert.ok(answer.workflow.some(stage=>stage.symbolId.endsWith('#Application.shutdownApplication')),JSON.stringify({goal:answer.goal,workflow:answer.workflow,gaps:answer.gaps}));
    assert.ok(answer.workflow.some(stage=>stage.symbolId.endsWith('#shutdownRuntime')));
    assert.match(answer.directAnswer,/shutdownApplication/);
    assert.match(answer.directAnswer,/deactivateAll/);
    assert.match(answer.directAnswer,/store\.close/);
    assert.ok(answer.workflow.every(stage=>stage.evidence.every(source=>source.blob)));
  } finally {p.dispose();}
});

test("architecture answers lead with distinct component behavior instead of constructor inventories", () => {
  const p = coldWorkspace({
    "src/parcel/discovery.ts": `export class ParcelDiscoveryService {
      private started = false;
      constructor(private registry: ParcelRegistryService, private cache: ParcelCache, private logger: ParcelLogger) {
        this.started = true;
        this.logger.initialize();
        this.registry.warm();
        this.cache.clearExpired();
      }
      discoverParcelDefinition(name:string) {
        const definition = this.registry.findDefinition(name);
        if (!definition) return undefined;
        this.cache.remember(name, definition);
        return definition;
      }
    }
    export class ParcelRegistryService {
      constructor(private connector: ParcelGatewayService, private logger: ParcelLogger) {
        this.logger.initialize(); this.logger.initialize(); this.logger.initialize();
      }
      findDefinition(name:string) { return this.definitions.get(name); }
      resolveParcel(name:string) { const definition = this.findDefinition(name); return definition; }
      warm() { return this.definitions.size; }
      private definitions = new Map<string, unknown>();
    }
    export class ParcelGatewayService {
      private connected = false;
      constructor(private transport: ParcelTransport, private logger: ParcelLogger) {
        this.logger.initialize(); this.logger.initialize(); this.logger.initialize(); this.logger.initialize();
      }
      connectParcel(name:string) {
        const connection = this.transport.open(name);
        this.connected = true;
        return connection;
      }
    }
    export class ParcelCache { remember(name:string, value:unknown) { return value; } clearExpired() { return 0; } }
    export class ParcelLogger { initialize() { return true; } }
    export class ParcelTransport { open(name:string) { return name; } }`,
  });
  try {
    const answer = p.ask({operation:"investigate",query:"How does parcel work?"}).answer as import('../core/architecture-investigation.ts').ArchitectureAnswer;
    const names = ["ParcelDiscoveryService", "ParcelRegistryService", "ParcelGatewayService"];
    const selected = answer.components.filter(component => names.includes(component.name));
    assert.ok(selected.length >= 2, JSON.stringify({components:answer.components.map(component=>component.name),gaps:answer.gaps}));
    assert.ok(selected.every(component => component.responsibilityEvidence.every(claim => claim.method !== "constructor")));
    for (const {name} of selected) {
      assert.ok(answer.directAnswer.includes(name), `direct answer omitted ${name}: ${answer.directAnswer}`);
      assert.ok(answer.answerClaims.some(claim => claim.statement.includes(name) && claim.evidence.length > 0),
        `no cited component lead for ${name}`);
    }
    assert.doesNotMatch(answer.directAnswer, /constructor accepts/i);
    assert.doesNotMatch(answer.directAnswer, / -> /, "component calls must not be rendered as a proven sequence");
  } finally { p.dispose(); }
});

test("failure guards exclude subsystem nouns and retain retries guarded by the failure state", () => {
  const p = coldWorkspace({
    "src/parcel/service.ts": `export class ParcelGallery {
      queryParcelCatalog(parcelUrl:string) {
        if (!parcelUrl) throw new Error('no endpoint');
        return parcelUrl;
      }
    }
    export class ParcelTransport {
      invokeParcelTool(tool:string, disconnected:boolean) {
        try { return this.callTool(tool); } catch (error) {
          if (disconnected) return this.retryParcelTool(tool);
          throw error;
        }
      }
      callTool(tool:string) { return tool; }
      retryParcelTool(tool:string) { return this.callTool(tool); }
    }`,
  });
  try {
    const reader = new InvestigationEvidence(new Intelligence(p.store,p.workspace));
    const terms = ["disconnect", "disconnected"];
    const gallery = failureObservations(reader.inspect({path:"src/parcel/service.ts",name:"ParcelGallery.queryParcelCatalog"}),terms);
    assert.equal(gallery.length,0,"an unrelated subsystem guard is not disconnect evidence");
    const outcomes = failureObservations(reader.inspect({path:"src/parcel/service.ts",name:"ParcelTransport.invokeParcelTool"}),terms);
    assert.ok(outcomes.some(item=>item.invocation?.includes("retryParcelTool")),JSON.stringify(outcomes));
    const answer = p.ask({operation:"investigate",query:"What happens if a parcel transport disconnects during a tool invocation?"}).answer as import('../core/architecture-investigation.ts').ArchitectureAnswer;
    assert.ok(answer.workflow.some(stage=>stage.symbolId.endsWith("#ParcelTransport.invokeParcelTool")),JSON.stringify(answer.workflow));
    assert.ok(!answer.workflow.some(stage=>stage.symbolId.includes("ParcelGallery")));
    assert.ok(answer.gaps.some(gap=>gap.includes("not been proven")));
  } finally {p.dispose();}
});
