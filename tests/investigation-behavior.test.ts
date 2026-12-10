import assert from "node:assert/strict";
import test from "node:test";
import { coldWorkspace } from "../eval/cold-start.ts";
import { accuracyFiles } from "../eval/accuracy-cases.ts";
import { Intelligence } from "../core/intelligence.ts";
import { InvestigationEvidence } from "../core/investigation-evidence.ts";
import { behaviorClaims, behaviorAlternatives, callbackInvocationClaims } from "../core/investigation-behavior.ts";
import type { ArchitectureAnswer } from "../core/architecture-investigation.ts";

test("alternative results require one lexical binding and converging calls keep each source edge", () => {
  const p = coldWorkspace({
    "src/parcel.ts": `export class ParcelService {
      restoreParcel(id:string, transferred:boolean) { let parcel; if (transferred) { parcel=this.readTransferredParcel(id); } else { parcel=this.readParcel(id); } return parcel; }
      readTransferredParcel(id:string) { return this.readParcelFromLocation(id); }
      readParcel(id:string) { return this.readParcelFromLocation(id); }
      readParcelFromLocation(id:string) { return {id}; }
      shadowed(transferred:boolean) { if (transferred) { let parcel=this.readTransferredParcel('a'); } else { let parcel=this.readParcel('b'); } }
      repeated(transferred:boolean) { if (transferred) return this.readParcel('a'); else return this.readParcel('b'); }
    }`,
  });
  try {
    const reader = new InvestigationEvidence(new Intelligence(p.store,p.workspace));
    assert.equal(behaviorAlternatives(reader.inspect({path:"src/parcel.ts",name:"ParcelService.shadowed"}),"shadowed").length,0);
    assert.equal(behaviorAlternatives(reader.inspect({path:"src/parcel.ts",name:"ParcelService.restoreParcel"}),"restoreParcel").length,1);
    const answer = p.ask({operation:"investigate",query:"Trace restoring a saved parcel"}).answer as ArchitectureAnswer;
    const shared=answer.workflow.find(stage=>stage.operation==="readParcelFromLocation")!;
    assert.ok(shared);
    for (const caller of ["readTransferredParcel","readParcel"]) {
      const edge=answer.edges.find(edge=>edge.from.endsWith(`#ParcelService.${caller}`) && edge.to===shared.symbolId);
      assert.ok(edge,caller);
      assert.ok(edge.callSite);
      assert.ok(shared.evidence.some(source=>source.path===edge.source.path && source.line===edge.source.line));
    }
  } finally { p.dispose(); }
});

test("returned APIs retain operation ownership, state effects and cache branch conditions", () => {
  const p = coldWorkspace(accuracyFiles);
  try {
    const intel = new Intelligence(p.store,p.workspace), reader = new InvestigationEvidence(intel);
    const factory = {path:"src/index.ts",name:"createParcelChannel"};
    assert.deepEqual(reader.describe(factory).filter(scope => scope.relation === "returned").map(scope => scope.name),
      ["subscribeParcel","unsubscribeParcel","publishParcel","closeParcel"]);
    const publication = behaviorClaims(reader,factory,{operation:"publishParcel"});
    assert.match(publication.map(claim => claim.statement).join(" "),/returned operation publishParcel/);
    assert.match(publication.map(claim => claim.statement).join(" "),/listener\(parcel\)/);
    assert.ok(!publication.some(claim => /unsubscribeParcel|group.splice/.test(claim.statement)));
    const cache = reader.inspect({path:"src/cache.ts",name:"memoizeParcel"});
    assert.ok(cache.find(item => item.expression === "cache.get")?.conditions.some(guard => guard.expression === "cache.has(key)" && guard.truthy));
    assert.ok(cache.find(item => item.expression === "cache.set")?.conditions.some(guard => guard.expression === "cache.has(key)" && !guard.truthy));
    assert.ok(cache.find(item => item.expression === "fn")?.conditions.some(guard => guard.expression === "cache.has(key)" && !guard.truthy));
    const closed = reader.inspect(factory).find(item => item.kind === "write" && item.expression === "closed = true")!;
    assert.equal(closed.callable,"closeParcel");
    assert.ok(closed.callback);
  } finally { p.dispose(); }
});

test("direct answers explain returned behavior and input-to-effect composition with evidence", () => {
  const p = coldWorkspace(accuracyFiles);
  try {
    const ask = (query:string) => p.ask({operation:"investigate",query}).answer as ArchitectureAnswer;
    const memo = ask("How does parcel memoization work?");
    assert.match(memo.directAnswer,/memoizeParcel/);
    assert.match(memo.directAnswer,/cache.set\(key, value\)/);
    assert.match(memo.directAnswer,/binds value to fn\(key\)/);
    assert.ok(!memo.directAnswer.includes("createParcelChannel"));
    assert.ok(memo.answerClaims.every(claim => claim.evidence.length && claim.basis));
    const cacheClaims = behaviorClaims(new InvestigationEvidence(new Intelligence(p.store,p.workspace)), {path:"src/cache.ts",name:"memoizeParcel"});
    assert.ok(!cacheClaims.map(claim => claim.statement).join(" ").includes("returns cache.get(key); calls cache.get(key)"));
    const publish = ask("What happens when a parcel is published?");
    assert.equal(publish.workflow[0].operation,"publishParcel");
    assert.match(publish.directAnswer,/listener\(parcel\)/);
    assert.ok(publish.workflow.every(stage => stage.evidence.every(source => source.blob)));
    assert.ok(!publish.workflow.some(stage => /subscribeParcel|closeParcel/.test(stage.operation)));
    const unsubscribe = ask("What happens when a parcel listener is unsubscribed?");
    assert.equal(unsubscribe.workflow[0].operation,"unsubscribeParcel");
    assert.match(unsubscribe.directAnswer,/group\.splice\(index, 1\)/);
    assert.ok(unsubscribe.answerClaims.every(claim => claim.evidence.every(site => site.blob)));
    const channel = ask("How does the parcel channel work?");
    const failure = channel.sections.flatMap(section => section.claims).find(claim => claim.statement.includes("when closed"));
    assert.ok(failure);
    assert.match(failure.statement,/publishParcel: Inside a nested callable/);
    const negative = ask("How does parcel encryption work?");
    assert.equal(negative.status,"insufficient");
  } finally { p.dispose(); }
});

test("local data bindings respect lexical shadowing and mutable declarations", () => {
  const p = coldWorkspace({"src/transfers.ts": `export function transferParcel(input:unknown) {
    const output = prepareParcel(input);
    saveParcel(output);
    { const output = rejectParcel(input); saveParcel(output); }
    let mutable = prepareParcel(input); mutable = input; saveParcel(mutable);
    return () => saveParcel(output);
  }
  export function prepareParcel(input:unknown) { return input; }
  export function rejectParcel(input:unknown) { return input; }
  export function saveParcel(value:unknown) { return value; }`});
  try {
    const reader = new InvestigationEvidence(new Intelligence(p.store,p.workspace));
    const items = reader.inspect({path:"src/transfers.ts",name:"transferParcel"}).filter(item => item.expression === "saveParcel");
    assert.deepEqual(items.map(item => item.inputs?.map(input => input.initializer) ?? []),
      [["prepareParcel(input)"],["rejectParcel(input)"],[],[]]);
    assert.ok(items[3].callback);
    const claims = behaviorClaims(reader,{path:"src/transfers.ts",name:"transferParcel"});
    assert.ok(claims.some(claim => claim.basis === "derived" && claim.evidence.length >= 2 && /binds output to prepareParcel/.test(claim.statement)));
  } finally { p.dispose(); }
});

test("nested return declarations are not factory exports and comments cannot ground topics", () => {
  const p = coldWorkspace({"src/index.ts": `export function makeParcel() {
    function helper() { return function encryptParcel() { return 'secret'; }; }
    return { sendParcel(value:string) { return value; } };
  }
  // encryption quantum teleportation
  export function identity(value:string) { return value; }`});
  try {
    const reader = new InvestigationEvidence(new Intelligence(p.store,p.workspace));
    assert.deepEqual(reader.describe({path:"src/index.ts",name:"makeParcel"}).filter(scope => scope.relation === "returned").map(scope => scope.name),["sendParcel"]);
    const answer = p.ask({operation:"investigate",query:"How does quantum teleportation work?"}).answer as ArchitectureAnswer;
    assert.equal(answer.status,"insufficient");
  } finally { p.dispose(); }
});

test("comparison investigates the named object on both sides instead of unrelated same-owner methods", () => {
  const p = coldWorkspace({"src/parcel.ts": `export class ParcelSessions {
    getLocalCustomAgentFiles() { return ['agents']; }
    invokeRemoteAgent() { return 'agent'; }
    acquireLocalParcelSession(id:string) { const session = this.readSession(id); return session; }
    loadRemoteParcelSession(id:string) { return this.fetchSession(id); }
    readSession(id:string) { return {id, source:'disk'}; }
    fetchSession(id:string) { return {id, source:'network'}; }
  }`});
  try {
    const answer = p.ask({operation:"investigate",query:"How do local and remote parcel sessions differ?"}).answer as ArchitectureAnswer;
    assert.match(answer.directAnswer,/acquireLocalParcelSession/);
    assert.match(answer.directAnswer,/loadRemoteParcelSession/);
    assert.match(answer.directAnswer,/readSession/);
    assert.match(answer.directAnswer,/fetchSession/);
    assert.ok(!/CustomAgentFiles|invokeRemoteAgent/.test(answer.directAnswer));
    assert.ok(answer.sections.find(section => section.title === 'Compared source contracts')?.claims.every(claim => claim.evidence.length));
  } finally {p.dispose();}
});

test("function expressions and exported const closures keep their source identity", () => {
  const p = coldWorkspace({"src/factory.ts": `const parcelFactory = function () {
    const cache = new Map<string,string>();
    const readParcel = (key:string) => cache.get(key);
    return readParcel;
  };
  export default parcelFactory;`});
  try {
    const reader = new InvestigationEvidence(new Intelligence(p.store,p.workspace));
    const ref = {path:'src/factory.ts',name:'parcelFactory'};
    assert.equal(reader.describe(ref).find(scope => scope.relation === 'returned')?.name,'readParcel');
    assert.match(behaviorClaims(reader,ref).map(claim=>claim.statement).join(' '),/cache.get\(key\)/);
  } finally {p.dispose();}
});

test("iteration and catch bindings cannot inherit an outer local value claim", () => {
  const p = coldWorkspace({"src/parcel.ts": `export function storeParcel() {
    const value = prepareParcel();
    for (const value of ['other']) saveParcel(value);
    try { throw 'failure'; } catch(value) { saveParcel(value); }
    saveParcel(value);
  }
  export function prepareParcel() { return 'prepared'; }
  export function saveParcel(value:unknown) { return value; }`});
  try {
    const reader = new InvestigationEvidence(new Intelligence(p.store,p.workspace));
    const calls = reader.inspect({path:'src/parcel.ts',name:'storeParcel'}).filter(item=>item.expression==='saveParcel');
    assert.deepEqual(calls.map(call=>call.inputs?.map(input=>input.initializer)??[]),[[],[],['prepareParcel()']]);
  } finally {p.dispose();}
});

test("event callback composition follows stable local binding sites and rejects shadowed or mutable names", () => {
  const p = coldWorkspace({"src/callbacks.ts": `export function stable(signal:AbortSignal) {
    const onAbort = () => rejectOuter();
    { const onAbort = () => rejectInner(); signal.addEventListener('abort', onAbort); }
  }
  export function mutable(signal:AbortSignal) {
    let onAbort = () => rejectWrong();
    onAbort = () => ignoreAbort();
    signal.addEventListener('abort', onAbort);
  }
  export function shadowed(signal:AbortSignal) {
    const onAbort = () => rejectWrong();
    return (onAbort:() => void) => signal.addEventListener('abort', onAbort);
  }
  export function destructured(signal:AbortSignal, options:any) {
    const onAbort = () => rejectWrong();
    { const { onAbort } = options; signal.addEventListener('abort', onAbort); }
  }
  export function iterated(signal:AbortSignal, callbacks:any) {
    const onAbort = () => rejectWrong();
    for (const onAbort of callbacks) signal.addEventListener('abort', onAbort);
  }
  export function deferred(signal:AbortSignal) {
    signal.addEventListener('abort', onAbort);
    const onAbort = () => rejectWrong();
  }`});
  try {
    const reader = new InvestigationEvidence(new Intelligence(p.store,p.workspace));
    const claims = behaviorClaims(reader,{path:'src/callbacks.ts',name:'stable'},{registeredCallbacks:true});
    const registration = claims.find(claim=>claim.statement.includes('contains a registration call'))!;
    assert.ok(registration);
    assert.match(registration.statement,/rejectInner/);
    assert.ok(!registration.statement.includes('rejectOuter'));
    assert.match(registration.statement,/not that.*runs/);
    for (const name of ['mutable','shadowed','destructured','iterated','deferred']) {
      const ref = {path:'src/callbacks.ts',name};
      const registration = reader.inspect(ref).find(item=>item.expression==='signal.addEventListener')!;
      assert.ok(registration,name);
      assert.equal(registration.callbackTargetSite,undefined,name);
      assert.ok(!behaviorClaims(reader,ref,{registeredCallbacks:true}).some(claim=>claim.statement.includes('contains a registration call')),name);
    }
  } finally {p.dispose();}
});

test("higher-order callback composition requires an exact argument and a direct callee parameter invocation", () => {
  const p = coldWorkspace({"src/dispatch.ts": `export function submitParcel(id:string) {
    const request = async (value:string) => sendParcel(value);
    return invokeParcel(request, id);
  }
  export async function invokeParcel(task:(value:string)=>Promise<string>, value:string) {
    return await task(value);
  }
  export async function retainParcel(task:(value:string)=>Promise<string>, value:string) {
    return value;
  }
  export function sendParcel(value:string) { return value; }`});
  try {
    const reader = new InvestigationEvidence(new Intelligence(p.store,p.workspace));
    const caller = {path:"src/dispatch.ts",name:"submitParcel"}, callee = {path:"src/dispatch.ts",name:"invokeParcel"};
    const call = reader.inspect(caller).find(item => item.kind === "call" && item.expression === "invokeParcel")!;
    const linked = callbackInvocationClaims(reader,caller,call,callee,["send","parcel"]);
    assert.equal(linked.length,1,JSON.stringify({call,linked}));
    assert.match(linked[0].statement,/passes callback request as argument 1/);
    assert.match(linked[0].statement,/directly invokes the matching parameter task/);
    assert.match(linked[0].statement,/sendParcel\(value\)/);
    assert.ok(linked[0].evidence.every(source => source.blob));
    const ignored = {path:"src/dispatch.ts",name:"retainParcel"};
    assert.deepEqual(callbackInvocationClaims(reader,caller,call,ignored,["send","parcel"]),[]);
    const mutated = coldWorkspace({"src/dispatch.ts": `export function submitParcel(id:string) {
      const request = async (value:string) => sendParcel(value);
      return invokeParcel(request, id);
    }
    export async function invokeParcel(task:(value:string)=>Promise<string>, value:string) {
      task = async () => 'replacement';
      return await task(value);
    }
    export function sendParcel(value:string) { return value; }`});
    try {
      const mutationReader = new InvestigationEvidence(new Intelligence(mutated.store,mutated.workspace));
      const mutationCall = mutationReader.inspect(caller).find(item => item.kind === "call" && item.expression === "invokeParcel")!;
      assert.deepEqual(callbackInvocationClaims(mutationReader,caller,mutationCall,callee,["send","parcel"]),[]);
    } finally { mutated.dispose(); }
  } finally {p.dispose();}
});

test("callback composition preserves nested scope and refuses wrong-position, shadowed, or spread arguments", () => {
  const p = coldWorkspace({"src/dispatch.ts": `export function submitNested(value:string) {
    return invokeNested(async (item:string) => sendParcel(item), value);
  }
  export function invokeNested(task:(item:string)=>void, value:string) {
    queueMicrotask(() => task(value));
  }
  export function submitWrong(value:string, request:()=>void) { return invokeSecond(request, value); }
  export function invokeSecond(value:string, task:()=>void) { return task(); }
  export function submitShadow(value:string, request:()=>void) { return invokeShadow(request, value); }
  export function invokeShadow(task:()=>void, value:string) {
    const call = (task:()=>void) => task();
    return call(() => {});
  }
  export function submitSpread(request:()=>void) { return invokeSpread(...[request]); }
  export function invokeSpread(task:()=>void) { return task(); }
  export function sendParcel(value:string) { return value; }`});
  try {
    const reader = new InvestigationEvidence(new Intelligence(p.store,p.workspace));
    const callFor = (caller:string) => reader.inspect({path:"src/dispatch.ts",name:caller})
      .find(item=>item.kind==="call" && /^invoke/.test(item.expression))!;
    const nested = callbackInvocationClaims(reader,{path:"src/dispatch.ts",name:"submitNested"},callFor("submitNested"),
      {path:"src/dispatch.ts",name:"invokeNested"},["send","parcel"]);
    assert.equal(nested.length,1,JSON.stringify(nested));
    assert.match(nested[0].statement,/nested callback passed as argument 1 to queueMicrotask/);
    assert.match(nested[0].statement,/does not establish path execution, callback scheduling/);
    assert.deepEqual(callbackInvocationClaims(reader,{path:"src/dispatch.ts",name:"submitWrong"},callFor("submitWrong"),
      {path:"src/dispatch.ts",name:"invokeSecond"}),[]);
    assert.deepEqual(callbackInvocationClaims(reader,{path:"src/dispatch.ts",name:"submitShadow"},callFor("submitShadow"),
      {path:"src/dispatch.ts",name:"invokeShadow"}),[]);
    assert.deepEqual(callbackInvocationClaims(reader,{path:"src/dispatch.ts",name:"submitSpread"},callFor("submitSpread"),
      {path:"src/dispatch.ts",name:"invokeSpread"}),[]);
    const candidate = callbackInvocationClaims(reader,{path:"src/dispatch.ts",name:"submitNested"},callFor("submitNested"),
      {path:"src/dispatch.ts",name:"invokeNested"},["send","parcel"],true);
    assert.match(candidate[0].statement,/If candidate implementation invokeNested is the runtime target/);
  } finally {p.dispose();}
});

test("the full investigation exposes a supported callback bridge in its cited workflow", () => {
  const p = coldWorkspace({"src/parcel.ts": `export function submitParcel(value:string) {
    const request = async (item:string) => sendParcel(item);
    return invokeParcel(request, value);
  }
  export function invokeParcel(task:(item:string)=>Promise<string>, value:string) {
    return task(value);
  }
  export function sendParcel(value:string) { return value; }`});
  try {
    const result = p.ask({operation:"investigate",query:"Trace how a user submits a parcel request"}) as {kind:string;answer?:import("../core/architecture-investigation.ts").ArchitectureAnswer};
    assert.equal(result.kind,"architecture");
    const answer = result.answer!;
    const bridge = answer.workflow.find(stage=>stage.summary.includes("passes callback request as argument 1"));
    assert.ok(bridge,JSON.stringify({workflow:answer.workflow,gaps:answer.gaps}));
    assert.match(bridge.summary,/directly invokes the matching parameter task/);
    assert.match(bridge.summary,/sendParcel\(item\)/);
    assert.ok(bridge.evidence.some(source=>source.path==="src/parcel.ts" && source.blob));
    assert.match(answer.directAnswer,/submits|submit/i);
    assert.ok(!answer.directAnswer.includes(" -> "));
  } finally {p.dispose();}
});
