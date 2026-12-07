function runPrivate(task) {
  const state = { done: false };
  task();
  return state.done ? "finished" : "pending";
}
