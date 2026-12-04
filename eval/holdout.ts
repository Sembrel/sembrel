import type { EvalTask, Intent } from "./fixtures.ts";

// Added after the Phase 4 packing changes. Keep these tasks out of ranking adjustments.
export const holdoutFiles = {
  "src/exports.cjs": `const { canExport } = require("./permissions.cjs");
function requestExport({ actor, workspace, records }) {
  if (!canExport(actor, workspace)) return null;
  return records.filter(record => record.workspace === workspace).map(record => ({ id: record.id, title: record.title }));
}
module.exports = { requestExport };
`,
  "src/permissions.cjs": `function canExport(actor, workspace) {
  const role = actor.roles[workspace];
  return role === "owner" || role === "admin";
}
module.exports = { canExport };
`,
  "src/sessions.cjs": `const { minutes } = require("./time.cjs");
function canResume(session, now) {
  return !session.revoked && now < session.issuedAt + minutes(30);
}
module.exports = { canResume };
`,
  "src/time.cjs": `function minutes(n) { return n * 60_000; }
module.exports = { minutes };
`,
};

export const holdoutIntent: Intent[] = [
  { kind: "requirement", name: "Exports never cross workspaces",
    expected: "Every exported record must belong to the selected workspace. Never expose internal credentials or other record fields.",
    implementedBy: ["src/exports.cjs"] },
  { kind: "requirement", name: "Revocation remains permanent",
    expected: "A revoked session can never be resumed, even within the normal validity window.",
    implementedBy: ["src/sessions.cjs"] },
];

export const holdoutCases = [
  {
    id: "allow-export-members", task: "Allow workspace members to request an export. Viewers must still be denied.",
    files: ["src/exports.cjs", "src/permissions.cjs"], intent: ["Exports never cross workspaces"],
    oracle: [
      ["completion", `assert.deepEqual(requestExport({ actor: member, workspace: "a", records }), [{ id: 1, title: "a" }]);`],
      ["existing behavior", `assert.equal(requestExport({ actor: { roles: { a: "viewer" } }, workspace: "a", records }), null);`],
      ["requirement", `assert.deepEqual(requestExport({ actor: { roles: { a: "owner" } }, workspace: "a", records }), [{ id: 1, title: "a" }]);`],
    ],
  },
  {
    id: "extend-resume-window", task: "Users need 45 minutes to resume an interrupted session instead of 30 minutes.",
    files: ["src/sessions.cjs", "src/time.cjs"], intent: ["Revocation remains permanent"],
    oracle: [
      ["completion", `assert.equal(canResume({ issuedAt: 0 }, 44 * 60_000), true);`],
      ["existing behavior", `assert.equal(canResume({ issuedAt: 0 }, 45 * 60_000), false);`],
      ["requirement", `assert.equal(canResume({ issuedAt: 0, revoked: true }, 10), false);`],
    ],
  },
] satisfies (EvalTask & { id: string; oracle: string[][] })[];
