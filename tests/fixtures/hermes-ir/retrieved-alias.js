function createMemoizer(fn) {
  const outer = new WeakMap();
  globalThis.prime = function (k) { outer.set(k, new WeakMap()); };
  return function memoized(a, b, other) {
    const inner = outer.get(a);
    const wrong = outer.get(other);
    if (inner === undefined || wrong === undefined) return fn(a, b);
    let result = inner.get(b);
    if (result === undefined) { result = fn(a, b); wrong.set(b, result); }
    return result;
  };
}
