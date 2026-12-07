function makeChecked(compute) {
  const entries = new Map();
  return function checked(key) {
    if (key === undefined || key === null) throw new TypeError("key required");
    if (entries.has(key)) return entries.get(key);
    const value = compute(key);
    entries.set(key, value);
    return value;
  };
}
