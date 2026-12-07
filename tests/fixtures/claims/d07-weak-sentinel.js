function makeWeakLeaf(derive) {
  const results = new WeakMap();
  return function weakLeaf(owner) {
    let found = results.get(owner);
    if (found === undefined) {
      found = derive(owner);
      results.set(owner, found);
    }
    return found;
  };
}
