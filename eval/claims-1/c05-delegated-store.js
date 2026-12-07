function makeDelegated(compute, persist) {
  const entries = new Map();
  return function delegated(key) {
    if (entries.has(key)) return entries.get(key);
    const value = compute(key);
    persist(entries, key, value);
    return value;
  };
}
