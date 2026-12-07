function makeClearing(compute, beforeRead) {
  const entries = new Map();
  const api = {
    forget(key) { entries.delete(key); },
    read(key) {
      if (entries.has(key)) {
        beforeRead(api);
        return entries.get(key);
      }
      const value = compute(key);
      entries.set(key, value);
      return value;
    },
  };
  return api;
}
