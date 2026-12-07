// Independent reproduction of the Checkpoint 4 case 15 shape: the miss rebinds the cache before the producer runs.
function memoizeLatest(func) {
  let cache = new WeakMap();
  return function memoized(arg) {
    if (cache.has(arg)) return cache.get(arg);
    cache = new WeakMap();
    let ret = func(arg);
    cache.set(arg, ret);
    return ret;
  };
}
