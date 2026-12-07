// Source data for compile-only and abstract evaluation. It is never evaluated as JavaScript.
export const memoizer = `function createMemoizer(compute, { cache = new Map() } = {}) {
  return function memoized(key) {
    if (cache.has(key)) return cache.get(key);
    const value = compute(key);
    cache.set(key, value);
    return value;
  };
}`;

export const counter = `function createCounter(initial = 0) {
  let count = initial;
  return function increment() { return ++count; };
}`;

export const transformationFixture = `${memoizer}
${counter}
function construct({ value = 0 } = {}, ...rest) {
  return () => this.store?.get(rest[0]) ?? (value || rest[1]());
}`;
