function makeWithStore(compute, store) {
  const entries = store === undefined ? new Map() : store;
  return function withStore(key) {
    if (entries.has(key)) return entries.get(key);
    const value = compute(key);
    entries.set(key, value);
    return value;
  };
}
