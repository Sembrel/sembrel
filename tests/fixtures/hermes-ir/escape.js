function createMemoizer(compute, { cache = new Map() } = {}) {
  return function memoized(key) {
    escape(cache);
    if (cache.has(key)) return cache.get(key);
    const value = compute(key);
    cache.set(key, value);
    return value;
  };
}
