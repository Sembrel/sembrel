function makeRecent(compute) {
  let table = new Map();
  return function recent(key) {
    if (table.has(key)) return table.get(key);
    table = new Map();
    const value = compute(key);
    table.set(key, value);
    return value;
  };
}
