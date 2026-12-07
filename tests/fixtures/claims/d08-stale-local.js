function makeStale(fetch) {
  let pool = new Map();
  return function stale(key) {
    const local = pool;
    if (local.has(key)) return local.get(key);
    pool = new Map();
    const value = fetch(key);
    local.set(key, value);
    return value;
  };
}
