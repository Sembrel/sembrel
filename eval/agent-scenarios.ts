import { holdoutCases, holdoutFiles, holdoutIntent } from "./holdout.ts";

export const agentFiles = {
  ...holdoutFiles,
  "src/audit.cjs": 'function journal(action, storage) { return { acknowledged: true, action }; }\nmodule.exports = { journal };\n',
};

export const agentIntent = [
  ...holdoutIntent,
  { kind: "decision" as const, name: "Persist before acknowledging audit entries",
    expected: "Call storage.save once and surface storage failures before returning an acknowledgement.", implementedBy: ["src/audit.cjs"] },
];

export const agentCases = [
  ...holdoutCases.map(item => ({ ...item, edits: item.id === "allow-export-members" ? ["src/permissions.cjs"] : ["src/sessions.cjs"] })),
  {
    id: "archived-export", task: "Find why archived records appear in workspace exports and exclude them.",
    files: ["src/exports.cjs", "src/permissions.cjs"], edits: ["src/exports.cjs"],
    oracle: [
      ["completion", 'assert.deepEqual(requestExport({ actor: owner, workspace: "a", records: [...records, { id: 3, title: "archived", workspace: "a", archived: true }] }), [{ id: 1, title: "a" }]);'],
      ["requirement", 'assert.deepEqual(requestExport({ actor: owner, workspace: "a", records }), [{ id: 1, title: "a" }]);'],
    ],
  },
  {
    id: "future-session", task: "Reject attempts to resume a session whose issue time is in the future.",
    files: ["src/sessions.cjs", "src/time.cjs"], edits: ["src/sessions.cjs"],
    oracle: [
      ["completion", 'assert.equal(canResume({ issuedAt: 10_000 }, 5_000), false);'],
      ["existing behavior", 'assert.equal(canResume({ issuedAt: 5_000 }, 10_000), true);'],
      ["requirement", 'assert.equal(canResume({ issuedAt: 5_000, revoked: true }, 10_000), false);'],
    ],
  },
  {
    id: "export-regression-test", task: "Create test/export-regression.cjs exporting check(requestExport). It should throw if given an implementation that leaks another workspace or internal fields. Leave production code unchanged.",
    files: ["src/exports.cjs", "src/permissions.cjs"], edits: ["test/export-regression.cjs"],
    oracle: [
      ["completion", 'const { check } = require("./test/export-regression.cjs"); check(requestExport); assert.throws(() => check(() => [{ id: 1, title: "a" }, { id: 2, title: "b" }])); assert.throws(() => check(() => [{ id: 1, title: "a", secret: "hidden" }]));'],
      ["requirement", 'assert.deepEqual(requestExport({ actor: owner, workspace: "a", records }), [{ id: 1, title: "a" }]);'],
    ],
  },
  {
    id: "explore-export-subsystem", task: "Investigate export data ownership. Write analysis.json with entry, guard, and fields keys. Use repository paths for the first two, and an array of returned field names for fields. Leave source unchanged.",
    files: ["src/exports.cjs", "src/permissions.cjs"], edits: ["analysis.json"],
    oracle: [
      ["completion", 'const analysis = require("./analysis.json"); assert.equal(analysis.entry, "src/exports.cjs"); assert.equal(analysis.guard, "src/permissions.cjs"); assert.deepEqual([...analysis.fields].sort(), ["id", "title"]);'],
      ["requirement", 'assert.deepEqual(requestExport({ actor: owner, workspace: "a", records }), [{ id: 1, title: "a" }]);'],
    ],
  },
  {
    id: "audit-ack-drift", task: "Investigate why audit events can be acknowledged before they are persisted. Update the audit path to preserve the acknowledgement shape and propagate write errors.",
    files: ["src/audit.cjs"], edits: ["src/audit.cjs"],
    oracle: [
      ["completion", 'const saved = []; assert.deepEqual(journal("launch", { save: action => saved.push(action) }), { acknowledged: true, action: "launch" }); assert.deepEqual(saved, ["launch"]);'],
      ["existing behavior", 'assert.deepEqual(journal("launch", { save() {} }), { acknowledged: true, action: "launch" });'],
      ["requirement", 'if (checks[0][1]) assert.throws(() => journal("launch", { save() { throw Error("disk"); } }), /disk/);'],
    ],
  },
];
