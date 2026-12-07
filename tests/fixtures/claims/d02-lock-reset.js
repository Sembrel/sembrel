function makeExclusive(task) {
  let locked = false;
  return function exclusive(input) {
    if (locked) throw new Error("reentered");
    locked = true;
    task(input);
    locked = false;
    return input;
  };
}
