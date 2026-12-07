function measurePrivate(hook) {
  const box = { count: 0 };
  hook();
  return box.count === 0 ? "empty" : "filled";
}
