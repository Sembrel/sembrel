function makeNested(compute, onCreate) {
  const outer = new Map();
  return function nested(a, b) {
    let inner = outer.get(a);
    if (inner === undefined) {
      inner = new Map();
      outer.set(a, inner);
      onCreate(a);
    }
    if (inner.has(b)) return inner.get(b);
    const value = compute(a, b);
    inner.set(b, value);
    return value;
  };
}
