function makeOptional(compute) {
  const entries = new Map();
  return function optional(key, remember) {
    if (entries.has(key)) return entries.get(key);
    const value = compute(key);
    if (remember) entries.set(key, value);
    return value;
  };
}
