function makeRecorder(produce) {
  const log = new Map();
  return function record(id) {
    if (log.has(id)) throw new Error("seen");
    const entry = produce(id);
    log.set(id, entry);
    throw new Error("recorded");
  };
}
