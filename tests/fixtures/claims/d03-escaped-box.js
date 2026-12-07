function measure(hook) {
  const box = { count: 0 };
  hook(box);
  return box.count === 0 ? "empty" : "filled";
}
