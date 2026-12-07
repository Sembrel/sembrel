function createMemoizer(compute, { cache = new Map() } = {}) {
  return function memoized(key) {
    if (cache.has(key)) return cache.get(key);
    const value = compute(key);
    if (value) cache.set(key, value);
    return value;
  };
}
