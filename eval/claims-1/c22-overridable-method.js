function makeApi() {
  const api = {
    describe() { return "counter"; },
    label() { return api.describe(); },
  };
  return api;
}
