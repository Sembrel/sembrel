function makeAnnouncer(listener) {
  let phase = "idle";
  return function announce(message) {
    phase = "announcing";
    phase = "idle";
    listener(message);
    return message;
  };
}
