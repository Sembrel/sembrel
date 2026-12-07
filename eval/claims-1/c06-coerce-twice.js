function makeKeyed(compute) {
  const entries = new Map();
  return function keyed(input) {
    if (entries.has("" + input)) return entries.get("" + input);
    const value = compute(input);
    entries.set("" + input, value);
    return value;
  };
}
