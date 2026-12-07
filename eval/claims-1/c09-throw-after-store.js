function makeStrict(compute) {
  const entries = new Map();
  return function strict(key) {
    if (entries.has(key)) throw new Error("duplicate key");
    const value = compute(key);
    entries.set(key, value);
    throw new Error("results are recorded, never returned");
  };
}
