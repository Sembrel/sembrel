import assert from "node:assert/strict";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

type HandoffFixture = { id: string; task: string; files: string[] };
type Handoff = {
  id: string; sessionId: string; status: string; data: { objective: string };
  sourceRefs: { path: string }[];
  freshness: { snapshotChanged: boolean; checkedRefs: number; staleRefCount: number };
};

function parseToolResult<T>(result: Awaited<ReturnType<Client["callTool"]>>, name: string): T {
  if (result.isError) throw new Error(`${name} returned an MCP error: ${JSON.stringify(result.content)}`);
  const text = (result.content as { type: string; text: string }[]).find(item => item.type === "text")?.text;
  if (!text) throw new Error(`${name} returned no text content.`);
  return JSON.parse(text) as T;
}

/** Seed a deterministic fixture handoff and exercise both public MCP session operations. */
export async function seedAndVerifyHandoff(input: {
  command: string; args: string[]; cwd: string; env?: Record<string, string>;
  scenario: HandoffFixture;
}) {
  const client = new Client({ name: "sembrel-eval-handoff-seed", version: "1" });
  try {
    await client.connect(new StdioClientTransport({
      command: input.command, args: input.args, cwd: input.cwd, env: input.env, stderr: "pipe",
    }));
    const call = async <T>(name: string, args: Record<string, unknown>) =>
      parseToolResult<T>(await client.callTool({ name, arguments: args }), name);

    const session = await call<{ id: string }>("manage_session", { change: {
      operation: "start", title: `Evaluation handoff: ${input.scenario.id}`,
      objective: input.scenario.task, task: input.scenario.id,
    } });
    assert.equal(typeof session.id, "string", "manage_session start returns a session id");

    const handoff = await call<Handoff>("manage_session", { change: {
      operation: "save-handoff", sessionId: session.id, paths: input.scenario.files,
      data: {
        progress: "Deterministic evaluator fixture; no agent authored or verified this handoff.",
        investigated: ["The fixture task and cited paths were seeded from the evaluation case."],
        discoveries: ["No implementation claim is asserted; verify the cited source before relying on it."],
        implemented: [], decisions: [], attempted: [],
        remaining: ["Inspect the current source and complete the stated objective."],
        tests: ["No agent tests were run; the evaluator applies the scenario oracle separately."],
        uncertainties: ["This is reproducible seed data, not a prior-agent transcript or finding."],
        nextActions: ["Retrieve this handoff by id, verify the cited source, then continue the objective."],
      },
    } });
    assert.equal(handoff.sessionId, session.id);
    assert.equal(handoff.status, "open");
    assert.equal(handoff.data.objective, input.scenario.task);

    const open = await call<{ handoffs: { id: string }[] }>("get_session_context", { handoffStatus: "open", limit: 10 });
    assert.ok(open.handoffs.some((item: { id: string }) => item.id === handoff.id),
      "get_session_context lists the open handoff");

    const resumed = await call<{ basis: string; handoff: Handoff }>("get_session_context", { handoffId: handoff.id });
    assert.match(resumed.basis, /unverified/i);
    assert.equal(resumed.handoff.id, handoff.id);
    assert.equal(resumed.handoff.data.objective, input.scenario.task);
    const cited = new Set(resumed.handoff.sourceRefs.map((ref: { path: string }) => ref.path));
    for (const path of input.scenario.files) assert.ok(cited.has(path), `handoff omitted source evidence ${path}`);
    assert.equal(resumed.handoff.freshness.snapshotChanged, false);
    assert.ok(resumed.handoff.freshness.checkedRefs >= input.scenario.files.length);
    assert.equal(resumed.handoff.freshness.staleRefCount, 0);
    return { sessionId: session.id as string, handoffId: handoff.id as string };
  } finally {
    await client.close();
  }
}
