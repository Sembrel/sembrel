import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { credentials, issueCredential, revokeCredential } from "../core/mcp-access.ts";
import { handleMcpHttp } from "../core/mcp-http.ts";
import type { McpServerInfo } from "../core/mcp.ts";
import { createWorkspace, seedDemo } from "../core/service.ts";
import { withStore } from "../core/store.ts";
import { handleVerificationUpload } from "../core/verification-http.ts";
import { requirementCoverage } from "../core/coverage.ts";

test("Streamable HTTP authenticates each request, scopes reads, and denies writes and revoked credentials", async t => {
  const folder = mkdtempSync(join(tmpdir(), "sema-remote-mcp-"));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  const db = join(folder, "sema.sqlite");
  const { demo, other, issued, legacy } = withStore(store => {
    const demo = seedDemo(store);
    const other = createWorkspace(store, "Private workspace", "C:/path-prefix/should-not-leak");
    const issued = issueCredential(store, demo.id, "Integration test", 7);
    assert.match(issued.token, /^sembrel_/);
    const legacy = `sema_${"a".repeat(43)}`;
    const fixture = issueCredential(store, demo.id, "Legacy integration", 7);
    store.run("UPDATE mcp_credentials SET digest=? WHERE id=?", createHash("sha256").update(legacy).digest("hex"), fixture.credential.id);
    assert.equal(credentials(store, other.id).length, 0);
    assert.throws(() => revokeCredential(store, other.id, issued.credential.id), /not found/);
    assert.notEqual(store.get("SELECT digest FROM mcp_credentials WHERE id=?", issued.credential.id)?.digest, issued.token);
    return { demo, other, issued, legacy };
  }, db);
  const address = new URL("https://sema.example.invalid/api/mcp");
  const transport = new StreamableHTTPClientTransport(address, {
    requestInit: { headers: { Authorization: `Bearer ${issued.token}` } },
    fetch: (input, init) => handleMcpHttp(new Request(input, init), db),
  });
  const client = new Client({ name: "sema-http-test", version: "1.0.0" });
  try {
    await client.connect(transport);
    assert.equal(client.getServerVersion()?.name, "sembrel");
    const info = (await client.callTool({ name: "get_server_info" })).structuredContent as McpServerInfo;
    assert.deepEqual(info?.workspace, { id: demo.id, name: demo.name });
    assert.equal(info?.scope, "read");
    assert.equal(info?.transport, "streamable-http");
    assert.ok(!JSON.stringify(info).includes(issued.token));
    assert.ok(!JSON.stringify(info).includes(other.id));
    const { tools } = await client.listTools();
    for (const name of ["get_project_briefing", "get_session_context"]) assert.ok(tools.some(tool => tool.name === name));
    assert.ok(!tools.some(tool => tool.name === "manage_session"));
    assert.ok(tools.every(tool => !tool.name.startsWith("propose_")));
    const response = await client.callTool({ name: "get_product_overview", arguments: {} });
    const body = JSON.parse((response.content as { text: string }[])[0].text);
    assert.equal(body.workspace.id, demo.id);
    assert.notEqual(body.workspace.id, other.id);
    assert.equal(body.workspace.repo, null);
    const briefing = await client.callTool({ name: "get_project_briefing", arguments: {} });
    assert.equal(briefing.isError, undefined);
    assert.equal(JSON.parse((briefing.content as { text: string }[])[0].text).project.id, demo.id);
    const context = await client.callTool({ name: "get_task_context", arguments: { task: "keep new notes as drafts" } });
    assert.match(JSON.stringify(context), /New notes start as drafts/);
  } finally { await client.close(); }
  const legacyClient = new Client({ name: "legacy-config-test", version: "1.0.0" });
  try {
    await legacyClient.connect(new StreamableHTTPClientTransport(address, {
      requestInit: { headers: { Authorization: `Bearer ${legacy}` } },
      fetch: (input, init) => handleMcpHttp(new Request(input, init), db),
    }));
    assert.ok((await legacyClient.listTools()).tools.some(tool => tool.name === "get_task_context"));
  } finally { await legacyClient.close(); }
  assert.equal((await handleMcpHttp(new Request(address, { method: "POST" }), db)).status, 401);
  assert.equal((await handleMcpHttp(new Request(address, { method: "POST", headers: {
    Origin: "https://random.example.invalid", Authorization: `Bearer ${issued.token}`,
  } }), db)).status, 403);
  withStore(store => {
    assert.ok(credentials(store, demo.id).find(item => item.id === issued.credential.id)?.lastUsed);
    revokeCredential(store, demo.id, issued.credential.id);
  }, db);
  const authorized = new Request(address, { method: "POST", headers: { Authorization: `Bearer ${issued.token}` } });
  assert.equal((await handleMcpHttp(authorized, db)).status, 401);
});

test("CI uploads require an active submit credential and a full commit, and are repository scoped", async t => {
  const folder = mkdtempSync(join(tmpdir(), "sema-ci-report-"));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  const db = join(folder, "sema.sqlite");
  const commit = "a".repeat(40);
  const { sample, requirement, read, submit } = withStore(store => {
    const sample = seedDemo(store);
    const requirement = store.entities(sample.id).find(item => item.kind === "requirement")!;
    store.run("UPDATE workspaces SET commit_id=? WHERE id=?", commit, sample.id);
    const read = issueCredential(store, sample.id, "Read", 7, "read");
    const submit = issueCredential(store, sample.id, "Build CI", 7, "propose");
    return { sample, requirement, read, submit };
  }, db);
  const report = JSON.stringify({ results: [{ name: "Creates a draft", requirement: requirement.id, outcome: "passed" }] });
  const upload = (token: string, revision: string, origin?: string) => handleVerificationUpload(
    new Request("https://sema.example.invalid/api/verification", {
      method: "POST", headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}`, ...(origin ? { Origin: origin } : {}) },
      body: JSON.stringify({ format: "json", report, commit: revision }),
    }), db);
  assert.equal((await upload(read.token, commit)).status, 403);
  assert.equal((await upload(submit.token, "bad")).status, 400);
  assert.equal((await upload(submit.token, commit, "https://other.example")).status, 403);
  assert.equal((await upload(submit.token, commit)).status, 201);
  withStore(store => {
    const result = requirementCoverage(store, sample.id).requirements[0];
    assert.equal(result.verification.state, "verified");
    assert.equal(result.verification.latest[0].source, "ci");
    assert.match(result.verification.latest[0].actor, /Build CI/);
    revokeCredential(store, sample.id, submit.credential.id);
  }, db);
  assert.equal((await upload(submit.token, commit)).status, 401);
});
