function makeLeaf(compute) {
  const store = new Map();
  return function leaf(key) {
    let result = store.get(key);
    if (result === undefined) {
      result = compute(key);
      store.set(key, result);
    }
    return result;
  };
}
