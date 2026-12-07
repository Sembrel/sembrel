function runTask(task) {
  const state = { done: false };
  task(state);
  return state.done ? "finished" : "pending";
}
