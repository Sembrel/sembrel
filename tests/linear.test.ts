import assert from "node:assert/strict";
import test from "node:test";
import { createTeam, signInWithGitHub } from "../core/accounts.ts";
import { reviewCapture } from "../core/capture.ts";
import { connectRepository } from "../core/github/repositories.ts";
import { handleDelivery } from "../core/github/webhook.ts";
import { connectLinear, disconnectLinear, issueContext, issueKnowledge, Linear, linearCredential, linearIssues, linkIssue,
  proposeIssueRequirement, saveIssue, unshareIssue } from "../core/linear.ts";
import { seedDemo } from "../core/service.ts";
import { Store } from "../core/store.ts";
import { randomUUID } from "node:crypto";

test("Linear selection, credential rotation, proposal review and merged PR links are workspace-scoped", async t => {
  const previous = { ...process.env };
  process.env.SEMA_MODE = "hosted";
  process.env.SEMA_SECRET = "fixture-only-linear-installation-credential-key";
  const store = new Store(":memory:");
  t.after(() => {
    store.close();
    for (const key of ["SEMA_MODE", "SEMA_SECRET"]) {
      if (previous[key] === undefined) delete process.env[key]; else process.env[key] = previous[key];
    }
  });
  const org = { id: randomUUID(), name: "Fieldnotes Product" };
  const project = { id: randomUUID(), name: "Editing" };
  const issue = { id: randomUUID(), identifier: "FIELD-14", title: "Keep new notes private",
    description: "Creating a note must keep the new note private.", state: { name: "In Progress" },
    url: "https://linear.app/fieldnotes/issue/FIELD-14", updatedAt: "2026-10-12T12:00:00Z", project };
  const token = "lin_api_example_fixture";
  const client = new Linear(token, async (url, init) => {
    assert.equal(url, "https://api.linear.app/graphql");
    assert.equal(new Headers(init?.headers).get("authorization"), token);
    assert.equal(init?.redirect, "error");
    const { query, variables } = JSON.parse(String(init?.body));
    const pageInfo = { hasNextPage: false, endCursor: null };
    if (query.includes("SemaOrganization")) return Response.json({ data: { organization: org } });
    if (query.includes("SemaProjects")) return Response.json({ data: { projects: { nodes: [project], pageInfo } } });
    if (query.includes("SemaIssues")) {
      assert.equal(variables.project, project.id);
      return Response.json({ data: { issues: { nodes: [issue], pageInfo } } });
    }
    assert.equal(variables.id, issue.id);
    return Response.json({ data: { issue } });
  });
  const owner = signInWithGitHub(store, { id: 1910, login: "linear-owner" });
  const team = createTeam(store, owner, "Other workspace");
  const sample = seedDemo(store);
  const requirement = store.entities(sample.id).find(entity => entity.kind === "requirement")!;
  const outsiderRepository = seedDemo(store, team.id);
  connectLinear(store, "local", token, await client.organization(), "local");
  const credential = linearCredential(store, "local");
  assert.equal(credential.token, token);
  assert.ok(!credential.sealed.includes(token));
  assert.equal((await client.projects()).nodes[0].id, project.id);
  assert.equal((await client.issues(project.id)).nodes[0].identifier, issue.identifier);
  saveIssue(store, "local", credential.sealed, await client.issue(issue.id));
  assert.deepEqual(linearIssues(store, team.id), []);
  assert.throws(() => issueContext(store, outsiderRepository.id, issue.id), /not found/);
  assert.throws(() => linkIssue(store, sample.id, issue.id, store.entities(outsiderRepository.id)[0].id, "local", false), /not found/);
  linkIssue(store, sample.id, issue.id, requirement.id, "local", false);
  assert.ok(issueContext(store, sample.id, issue.id).requirements.some(entity => entity.id === requirement.id));
  assert.equal(issueKnowledge(store, sample.id, issue.id).entities[0].id, requirement.id);
  const proposal = proposeIssueRequirement(store, sample.id, issue.id, "Default note visibility", issue.description, "local");
  assert.equal(proposal.status, "pending");
  const reviewed = reviewCapture(store, sample.id, "local", proposal.id, true);
  assert.equal(store.entity(sample.id, reviewed.resultId!).verification, "unverified");
  assert.ok(issueKnowledge(store, sample.id, issue.id).entities.some(entity => entity.id === reviewed.resultId));

  const repo = { id: 222, full_name: "fieldnotes/private", private: true, default_branch: "main" };
  const connected = connectRepository(store, repo, 122, "main", "local");
  const foreign = connectRepository(store, repo, 122, "main", "other", team.id);
  handleDelivery(store, randomUUID(), "pull_request", Buffer.from(JSON.stringify({
    action: "closed", installation: { id: 122 }, repository: { id: 222 }, number: 41,
    pull_request: { merged: true, base: { ref: "main" }, title: "FIELD-14 default visibility" },
  })));
  assert.equal(issueKnowledge(store, connected.id, issue.id).changes[0].reference, "41");
  assert.equal(store.get("SELECT 1 FROM issue_changes WHERE workspace_id=?", foreign.id), undefined);
  connectLinear(store, "local", "lin_api_rotated_fixture", org, "local");
  assert.throws(() => saveIssue(store, "local", credential.sealed, issue), /connection changed/);
  assert.equal(unshareIssue(store, team.id, issue.id), false);
  assert.equal(unshareIssue(store, "local", issue.id), true);
  assert.equal(store.get("SELECT 1 FROM issue_links WHERE issue_id=?", issue.id), undefined);
  assert.equal(store.get("SELECT 1 FROM issue_changes WHERE identifier=?", issue.identifier), undefined);
  assert.equal(store.entity(sample.id, reviewed.resultId!).verification, "unverified", "unsharing preserves reviewed knowledge");
  disconnectLinear(store, "local");
  assert.deepEqual(linearIssues(store, "local"), []);
  assert.throws(() => linearCredential(store, "local"), /Connect/);
});
