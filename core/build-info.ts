/** The build this server runs, as recorded by next.config.ts when it was compiled. Empty fields mean "not recorded". */
export function buildInfo() {
  const commit = process.env.SEMBREL_BUILD_COMMIT ?? "";
  const dirty = process.env.SEMBREL_BUILD_DIRTY;
  return {
    version: process.env.SEMBREL_BUILD_VERSION ?? "",
    commit,
    short: commit.slice(0, 12),
    dirty: dirty === "true" ? true : dirty === "false" ? false : undefined,
    builtAt: process.env.SEMBREL_BUILD_TIME ?? "",
  };
}
