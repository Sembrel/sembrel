function makeStamp(callback) {
  let stamp = 0;
  return function touch() {
    stamp = 1;
    callback();
    return stamp;
  };
}
