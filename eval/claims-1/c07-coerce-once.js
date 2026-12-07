function makeKeyedOnce(compute) {
  const entries = new Map();
  return function keyedOnce(input) {
    const key = "" + input;
    if (entries.has(key)) return entries.get(key);
    const value = compute(input);
    entries.set(key, value);
    return value;
  };
}
