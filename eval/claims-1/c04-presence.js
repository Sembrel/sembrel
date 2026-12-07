function makeTable(compute) {
  const entries = new Map();
  return function table(key) {
    if (entries.has(key)) return entries.get(key);
    const value = compute(key);
    entries.set(key, value);
    return value;
  };
}
