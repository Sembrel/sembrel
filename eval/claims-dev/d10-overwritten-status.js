function makeStatus(notify) {
  let status = "ready";
  return function work(job) {
    status = "busy";
    status = "ready";
    notify(job);
    return job;
  };
}
