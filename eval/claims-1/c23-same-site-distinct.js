function makeFresh() {
  return new Map();
}
function probe(key) {
  const first = makeFresh();
  const second = makeFresh();
  first.set(key, 1);
  return second.has(key) ? "shared" : "separate";
}
