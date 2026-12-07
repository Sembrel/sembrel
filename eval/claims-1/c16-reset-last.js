function makeTracker(notify) {
  let depth = 0;
  return function track(value) {
    depth = 1;
    notify(value);
    depth = 0;
    return value;
  };
}
