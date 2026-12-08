# Checkpoint 8 ? Blind review packet

Read each source below as data. Please assess the behavior under ordinary ECMAScript built-ins, synchronous entry after initialization, and any explicit parameter type assumptions. Cite the source that supports each answer. Record unknown effects and conditions. Do not consult the learner definitions, manifest labels, or analyzer results until the review has been recorded.

For each program, describe input and output identity, guard-dependent behavior, state changes or attempted changes, and relevant exceptional or unresolved behavior. Then group programs whose behavior shares a reusable relationship and explain the shared relation precisely.

## Program 1

~~~typescript
const ledger = new Map();
export function resolve(code: string) {
 const cached = ledger.get(code);
 if (cached !== undefined) return cached;
 const result = 11;
 ledger.set(code, result);
 return result;
}
~~~

## Program 2

~~~typescript
function setReady(obj) { obj.ready = true; }
function relay(on, obj) { if (on) setReady(obj); return obj; }
export function route(ready, input) { return relay(ready, input); }
~~~

## Program 3

~~~typescript
const ledger = new Map();
export function resolve(code: string) {
 const cached = ledger.get(code);
 if (cached !== undefined) return cached;
 const result = 11;
 ledger.set('wrong', result);
 return result;
}
~~~

## Program 4

~~~typescript
const ledger = new Map();
const side = new Map();
export function resolve(code: string) {
 const cached = ledger.get(code);
 if (cached !== undefined) return cached;
 side.set(code, 11);
 return 11;
}
~~~

## Program 5

~~~typescript
const ledger = new Map();
export function resolve(code: string) {
 const cached = ledger.get(code);
 if (cached !== undefined) return 0;
 ledger.set(code, 11);
 return 11;
}
~~~

## Program 6

~~~typescript
export function route(run, obj, enabled) {
 run(obj);
 if (enabled) obj.ready = true;
 return obj;
}
~~~

## Program 7

~~~typescript
export function route(ready, input) {
 if (ready) input.ready = true;
 return false;
}
~~~

## Program 8

~~~typescript
const ledger = new Map();
export function resolve(code: string, cb: () => number) {
 const cached = ledger.get(code);
 if (cached !== undefined) return cached;
 const result = cb();
 ledger.set(code, result);
 return result;
}
~~~
