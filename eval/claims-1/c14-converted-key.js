function makeLabelled(compute) {
  const entries = new Map();
  return function labelled(key) {
    if (entries.has(key)) return entries.get(key);
    const value = compute(key);
    entries.set(String(key), value);
    return value;
  };
}
