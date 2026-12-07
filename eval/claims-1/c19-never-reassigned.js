function makeLabeller(format) {
  let prefix = "item";
  return function label(value) {
    format(value);
    return prefix;
  };
}
