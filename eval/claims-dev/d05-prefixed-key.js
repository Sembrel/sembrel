function makePrefixed(load) {
  const seen = new Map();
  return function prefixed(name) {
    if (seen.has("k:" + name)) return seen.get("k:" + name);
    const result = load(name);
    seen.set("k:" + name, result);
    return result;
  };
}
