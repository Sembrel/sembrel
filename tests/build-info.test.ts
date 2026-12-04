import assert from "node:assert/strict";
import test from "node:test";
import { buildInfo } from "../core/build-info.ts";

test("the build stamp reports what was recorded at build time, and says so when nothing was", () => {
  const saved = { ...process.env };
  try {
    Object.assign(process.env, { SEMBREL_BUILD_VERSION: "0.1.0", SEMBREL_BUILD_COMMIT: "752533235ce2a1b4c5d6e7f8091a2b3c4d5e6f70",
      SEMBREL_BUILD_DIRTY: "true", SEMBREL_BUILD_TIME: "2026-12-04T21:21:00.000Z" });
    assert.deepEqual(buildInfo(), { version: "0.1.0", commit: "752533235ce2a1b4c5d6e7f8091a2b3c4d5e6f70", short: "752533235ce2",
      dirty: true, builtAt: "2026-12-04T21:21:00.000Z" });
    for (const key of ["SEMBREL_BUILD_VERSION", "SEMBREL_BUILD_COMMIT", "SEMBREL_BUILD_DIRTY", "SEMBREL_BUILD_TIME"]) delete process.env[key];
    assert.deepEqual(buildInfo(), { version: "", commit: "", short: "", dirty: undefined, builtAt: "" });
  } finally {
    process.env = saved;
  }
});
