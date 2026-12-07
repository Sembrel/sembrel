function makeRunner(work) {
  let busy = false;
  return function run() {
    if (busy) return false;
    busy = true;
    work();
    busy = false;
    return true;
  };
}
