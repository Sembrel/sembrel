function makeLimiter(report) {
  let limit = 3;
  return function check(value) {
    report(value);
    return limit;
  };
}
