function makeSwitch(onChange) {
  let mode = "off";
  const api = {
    set(next) { mode = next; },
    toggle() { onChange(api); return mode; },
  };
  return api;
}
