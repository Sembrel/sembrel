function makeGuarded(work) {
  let busy = false;
  return function guarded() {
    busy = true;
    try { work(); } finally { busy = false; }
    return busy;
  };
}
