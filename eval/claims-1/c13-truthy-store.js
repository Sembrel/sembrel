function makeTruthy(compute) {
  const entries = new WeakMap();
  return function truthy(key) {
    if (entries.has(key)) return entries.get(key);
    const value = compute(key);
    if (value) entries.set(key, value);
    return value;
  };
}
