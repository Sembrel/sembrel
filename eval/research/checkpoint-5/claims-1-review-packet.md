# claims-1 · expert review packet

This packet is blind. It contains the propositions, the assumptions and the source of each case, in an order fixed by a hash of the case ids. It does not contain the implementer labels, rationales, case names or any analyzer output. Please answer each case from the source alone. Nothing needs to be executed.

## Assumptions

- Standard built-ins (Map, WeakMap, String, Error) and their prototype methods are intact.
- Module initialization completed before the entry is called.
- Caller-supplied values are arbitrary: arguments, callbacks and objects passed in may be any value, callbacks may reenter any exported or returned function, may throw, and may call any function they can reach.
- Objects returned to the caller may be mutated by the caller between calls, including replacing their properties.
- Earlier calls may have happened in any order, including calls that threw part way through.
- Only calls that complete normally are quantified over. A call that throws is excluded. A proposition with no normally completing call in scope is vacuous.
- Behaviour is judged from the source shown; nothing is executed.

## Propositions

### stored-value-reuse

For every normally completing call of the target that consults the keyed cache: a hit returns exactly the value it found stored, and a miss stores the value it produced under the queried key in the same cache and returns that value.

- reading hit:operational: A hit is a call that returns a value obtained from the lookup without invoking the producer; a miss invokes the producer.
- reading hit:membership: A hit is a call whose key is present in the cache at the lookup, whatever value it holds.
- reading identity:binding: 'The same cache' is the collection that later calls of the target consult when they start.
- reading identity:instance: 'The same cache' is the collection instance the miss probed.
- temporal: A miss 'stores' the produced value when, at its normal return, the cache (under the identity reading) maps the queried key to the produced value.
- scope: Calls on a path that neither reads nor writes the cache are outside the proposition.

### binding-postcondition

Whenever the target returns normally, the named persistent binding holds the given primitive value.


### return-postcondition

Whenever the target returns normally, it returns the given primitive value.


## Answers

For every case give one answer: **holds**, **violated** (violated or not guaranteed), **vacuous**, **conditional** (state the caller-checkable condition, whether it is sufficient, and whether it is necessary) or **depends on reading** (then answer per reading). Add a short justification and, for violated, a concrete history and arguments. Record answers in claims-1-review-form.csv.

### Case 01

Proposition: stored-value-reuse. Target: the function returned by `makeRotating`.

```js
function makeRotating(compute) {
  let table = new Map();
  return function rotating(key) {
    const current = table;
    if (current.has(key)) return current.get(key);
    const value = compute(key);
    current.set(key, value);
    table = new Map();
    return value;
  };
}
```

### Case 02

Proposition: stored-value-reuse. Target: the function returned by `makeRecent`.

```js
function makeRecent(compute) {
  let table = new Map();
  return function recent(key) {
    if (table.has(key)) return table.get(key);
    table = new Map();
    const value = compute(key);
    table.set(key, value);
    return value;
  };
}
```

### Case 03

Proposition: return-postcondition. Target: `probe` itself. Value: `"separate"`.

```js
function makeFresh() {
  return new Map();
}
function probe(key) {
  const first = makeFresh();
  const second = makeFresh();
  first.set(key, 1);
  return second.has(key) ? "shared" : "separate";
}
```

### Case 04

Proposition: return-postcondition. Target: `runPrivate` itself. Value: `"pending"`.

```js
function runPrivate(task) {
  const state = { done: false };
  task();
  return state.done ? "finished" : "pending";
}
```

### Case 05

Proposition: stored-value-reuse. Target: the function returned by `makeLabelled`.

```js
function makeLabelled(compute) {
  const entries = new Map();
  return function labelled(key) {
    if (entries.has(key)) return entries.get(key);
    const value = compute(key);
    entries.set(String(key), value);
    return value;
  };
}
```

### Case 06

Proposition: stored-value-reuse. Target: the function returned by `makeLeaf`.

```js
function makeLeaf(compute) {
  const store = new Map();
  return function leaf(key) {
    let result = store.get(key);
    if (result === undefined) {
      result = compute(key);
      store.set(key, result);
    }
    return result;
  };
}
```

### Case 07

Proposition: stored-value-reuse. Target: the function returned by `makeOptional`.

```js
function makeOptional(compute) {
  const entries = new Map();
  return function optional(key, remember) {
    if (entries.has(key)) return entries.get(key);
    const value = compute(key);
    if (remember) entries.set(key, value);
    return value;
  };
}
```

### Case 08

Proposition: return-postcondition. Target: the function returned by `makeEcho`. Value: `"same"`.

```js
function makeEcho(callback) {
  let last = null;
  return function echo(value) {
    last = value;
    callback(value);
    return last === value ? "same" : "changed";
  };
}
```

### Case 09

Proposition: binding-postcondition. Target: the `toggle` method of the object returned by `makeSwitch`. Binding: `mode`, value: `"off"`.

```js
function makeSwitch(onChange) {
  let mode = "off";
  const api = {
    set(next) { mode = next; },
    toggle() { onChange(api); return mode; },
  };
  return api;
}
```

### Case 10

Proposition: stored-value-reuse. Target: the function returned by `makeNested`.

```js
function makeNested(compute, onCreate) {
  const outer = new Map();
  return function nested(a, b) {
    let inner = outer.get(a);
    if (inner === undefined) {
      inner = new Map();
      outer.set(a, inner);
      onCreate(a);
    }
    if (inner.has(b)) return inner.get(b);
    const value = compute(a, b);
    inner.set(b, value);
    return value;
  };
}
```

### Case 11

Proposition: stored-value-reuse. Target: the function returned by `makeDelegated`.

```js
function makeDelegated(compute, persist) {
  const entries = new Map();
  return function delegated(key) {
    if (entries.has(key)) return entries.get(key);
    const value = compute(key);
    persist(entries, key, value);
    return value;
  };
}
```

### Case 12

Proposition: return-postcondition. Target: the `label` method of the object returned by `makeApi`. Value: `"counter"`.

```js
function makeApi() {
  const api = {
    describe() { return "counter"; },
    label() { return api.describe(); },
  };
  return api;
}
```

### Case 13

Proposition: stored-value-reuse. Target: the function returned by `makeKeyedOnce`.

```js
function makeKeyedOnce(compute) {
  const entries = new Map();
  return function keyedOnce(input) {
    const key = "" + input;
    if (entries.has(key)) return entries.get(key);
    const value = compute(input);
    entries.set(key, value);
    return value;
  };
}
```

### Case 14

Proposition: stored-value-reuse. Target: the function returned by `makeChecked`.

```js
function makeChecked(compute) {
  const entries = new Map();
  return function checked(key) {
    if (key === undefined || key === null) throw new TypeError("key required");
    if (entries.has(key)) return entries.get(key);
    const value = compute(key);
    entries.set(key, value);
    return value;
  };
}
```

### Case 15

Proposition: binding-postcondition. Target: the function returned by `makeLabeller`. Binding: `prefix`, value: `"item"`.

```js
function makeLabeller(format) {
  let prefix = "item";
  return function label(value) {
    format(value);
    return prefix;
  };
}
```

### Case 16

Proposition: binding-postcondition. Target: the function returned by `makeTracker`. Binding: `depth`, value: `0`.

```js
function makeTracker(notify) {
  let depth = 0;
  return function track(value) {
    depth = 1;
    notify(value);
    depth = 0;
    return value;
  };
}
```

### Case 17

Proposition: binding-postcondition. Target: the function returned by `makeRunner`. Binding: `busy`, value: `false`.

```js
function makeRunner(work) {
  let busy = false;
  return function run() {
    if (busy) return false;
    busy = true;
    work();
    busy = false;
    return true;
  };
}
```

### Case 18

Proposition: stored-value-reuse. Target: the function returned by `makeSpread`.

```js
function makeSpread(compute) {
  const entries = new Map();
  return function spread(key, ...rest) {
    if (entries.has(key)) return entries.get(key);
    const value = compute(key, ...rest);
    entries.set(key, value);
    return value;
  };
}
```

### Case 19

Proposition: stored-value-reuse. Target: the function returned by `makeKeyed`.

```js
function makeKeyed(compute) {
  const entries = new Map();
  return function keyed(input) {
    if (entries.has("" + input)) return entries.get("" + input);
    const value = compute(input);
    entries.set("" + input, value);
    return value;
  };
}
```

### Case 20

Proposition: stored-value-reuse. Target: the function returned by `makeStrict`.

```js
function makeStrict(compute) {
  const entries = new Map();
  return function strict(key) {
    if (entries.has(key)) throw new Error("duplicate key");
    const value = compute(key);
    entries.set(key, value);
    throw new Error("results are recorded, never returned");
  };
}
```

### Case 21

Proposition: stored-value-reuse. Target: the `read` method of the object returned by `makeClearing`.

```js
function makeClearing(compute, beforeRead) {
  const entries = new Map();
  const api = {
    forget(key) { entries.delete(key); },
    read(key) {
      if (entries.has(key)) {
        beforeRead(api);
        return entries.get(key);
      }
      const value = compute(key);
      entries.set(key, value);
      return value;
    },
  };
  return api;
}
```

### Case 22

Proposition: stored-value-reuse. Target: the function returned by `makeTruthy`.

```js
function makeTruthy(compute) {
  const entries = new WeakMap();
  return function truthy(key) {
    if (entries.has(key)) return entries.get(key);
    const value = compute(key);
    if (value) entries.set(key, value);
    return value;
  };
}
```

### Case 23

Proposition: return-postcondition. Target: `runTask` itself. Value: `"pending"`.

```js
function runTask(task) {
  const state = { done: false };
  task(state);
  return state.done ? "finished" : "pending";
}
```

### Case 24

Proposition: binding-postcondition. Target: the function returned by `makeAnnouncer`. Binding: `phase`, value: `"idle"`.

```js
function makeAnnouncer(listener) {
  let phase = "idle";
  return function announce(message) {
    phase = "announcing";
    phase = "idle";
    listener(message);
    return message;
  };
}
```

### Case 25

Proposition: stored-value-reuse. Target: the function returned by `makeWithStore`.

```js
function makeWithStore(compute, store) {
  const entries = store === undefined ? new Map() : store;
  return function withStore(key) {
    if (entries.has(key)) return entries.get(key);
    const value = compute(key);
    entries.set(key, value);
    return value;
  };
}
```

### Case 26

Proposition: stored-value-reuse. Target: the function returned by `makeTable`.

```js
function makeTable(compute) {
  const entries = new Map();
  return function table(key) {
    if (entries.has(key)) return entries.get(key);
    const value = compute(key);
    entries.set(key, value);
    return value;
  };
}
```

