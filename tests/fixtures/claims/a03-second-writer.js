function makeModal(observer) {
  let mode = "view";
  const api = {
    edit() { mode = "edit"; },
    current() { observer(); return mode; },
  };
  return api;
}
