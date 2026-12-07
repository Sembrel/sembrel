function createMemoizer(compute, { cache = new Map() } = {}) {
  return function memoized(key) {
    if (cache.has(key)) return cache.get(key);
    cache = new Map();
    const value = compute(key);
    cache.set(key, value);
    return value;
  };
}
