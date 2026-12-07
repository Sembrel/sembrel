function makeSpread(compute) {
  const entries = new Map();
  return function spread(key, ...rest) {
    if (entries.has(key)) return entries.get(key);
    const value = compute(key, ...rest);
    entries.set(key, value);
    return value;
  };
}
