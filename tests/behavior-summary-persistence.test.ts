import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { evaluatePersistence } from "../eval/cognition-summary-persistence.ts";
import { coldWorkspace } from "../eval/cold-start.ts";

test("published summary artifacts survive processes, track semantic dependencies and reject partial revisions", async () => {
  await evaluatePersistence();
});

test("identical source evidence cannot share a summary across repositories in one database", () => {
  const parent = mkdtempSync(join(tmpdir(), "sembrel-summary-isolation-"));
  const files = { "entry.js": "export function entry(o) { return o; }" };
  const db = join(parent, "isolation.sqlite");
  try {
    const left = coldWorkspace(files, db);
    try {
      const right = coldWorkspace(files, db);
      try {
        const request = { operation: "summary", from: "entry.js#entry" } as const;
        for (const repo of [left, right]) assert.equal((repo.ask(request).persistence as { status: string }).status, "stored");
        for (const repo of [left, right]) assert.equal((repo.ask(request).persistence as { status: string }).status, "reused");
      } finally { right.dispose(); }
    } finally { left.dispose(); }
  } finally { rmSync(parent, { recursive: true, force: true }); }
});
