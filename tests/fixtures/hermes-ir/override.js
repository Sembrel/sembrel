function createMemoizer(compute, { cache = new Map() } = {}) {
  return function memoized(key) {
    cache.get = evil;
    if (cache.has(key)) return cache.get(key);
    const value = compute(key);
    cache.set(key, value);
    return value;
  };
}
