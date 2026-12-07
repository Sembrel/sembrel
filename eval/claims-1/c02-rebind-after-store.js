function makeRotating(compute) {
  let table = new Map();
  return function rotating(key) {
    const current = table;
    if (current.has(key)) return current.get(key);
    const value = compute(key);
    current.set(key, value);
    table = new Map();
    return value;
  };
}
