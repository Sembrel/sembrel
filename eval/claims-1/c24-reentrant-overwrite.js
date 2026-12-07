function makeEcho(callback) {
  let last = null;
  return function echo(value) {
    last = value;
    callback(value);
    return last === value ? "same" : "changed";
  };
}
