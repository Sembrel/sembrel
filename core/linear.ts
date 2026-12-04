import { createCipheriv, createDecipheriv, createHmac, randomBytes } from "node:crypto";
import { z } from "zod";
import { proposeEntity } from "./capture.ts";
import { serverSecret } from "./config.ts";
import { limitedBody } from "./github/client.ts";
import { contradiction } from "./lifecycle.ts";
import type { Store } from "./store.ts";
import { taskContext } from "./task-context.ts";

const id = z.string().uuid();
const identifier = z.string().max(48).regex(/^[A-Z][A-Z0-9_]*-\d+$/);
export const linearKey = z.string().trim().min(16).max(512).regex(/^[a-zA-Z0-9_-]+$/, "Enter a Linear API key.");
const project = z.object({ id, name: z.string().max(240) });
const issue = z.object({
  id, identifier, title: z.string().max(500), description: z.string().nullish(),
  state: z.object({ name: z.string().max(120) }), project: project.nullable(), updatedAt: z.iso.datetime(),
  url: z.string().max(1000).refine(value => {
    try { const url = new URL(value); return url.origin === "https://linear.app" && !url.username && !url.password; }
    catch { return false; }
  }),
});
const pageInfo = z.object({ hasNextPage: z.boolean(), endCursor: z.string().max(1024).nullish() });
const issueFields = "id identifier title description state { name } project { id name } updatedAt url";

export class Linear {
  private token: string;
  private fetcher: typeof fetch;

  constructor(token: string, fetcher: typeof fetch = fetch) {
    this.token = token;
    this.fetcher = fetcher;
  }

  private async query<T>(query: string, variables: object, schema: z.ZodType<T>) {
    const response = await this.fetcher("https://api.linear.app/graphql", {
      method: "POST", redirect: "error", signal: AbortSignal.timeout(12_000),
      headers: { Authorization: this.token, "Content-Type": "application/json" },
      body: JSON.stringify({ query, variables }),
    });
    if (response.status === 401 || response.status === 403) throw new Error("Linear refused this key. Check its read and project access or reconnect.");
    if (response.status === 429) throw new Error("Linear is rate limiting requests. Try again shortly.");
    if (!response.ok) throw new Error(`Linear returned HTTP ${response.status}.`);
    const result = z.object({ data: schema }).safeParse(JSON.parse((await limitedBody(response, 2 * 1024 * 1024)).toString("utf8")));
    if (!result.success) throw new Error("Linear did not return the requested data. Check the key’s read access.");
    return result.data.data;
  }

  async organization() {
    const schema = z.object({ organization: z.object({ id, name: z.string().max(240) }) });
    return (await this.query("query SemaOrganization { organization { id name } }", {}, schema)).organization;
  }

  async projects(after?: string) {
    const schema = z.object({ projects: z.object({ nodes: z.array(project).max(25), pageInfo }) });
    return (await this.query("query SemaProjects($after: String) { projects(first: 25, after: $after) { nodes { id name } pageInfo { hasNextPage endCursor } } }", { after }, schema)).projects;
  }

  async issues(projectId: string, after?: string) {
    const schema = z.object({ issues: z.object({ nodes: z.array(issue.omit({ description: true })).max(25), pageInfo }) });
    return (await this.query(`query SemaIssues($project: ID!, $after: String) {
      issues(first: 25, after: $after, filter: { project: { id: { eq: $project } } }) {
        nodes { id identifier title state { name } project { id name } updatedAt url } pageInfo { hasNextPage endCursor }
      } }`, { project: projectId, after }, schema)).issues;
  }

  async issue(issueId: string) {
    return (await this.query(`query SemaIssue($id: String!) { issue(id: $id) { ${issueFields} } }`, { id: issueId }, z.object({ issue }))).issue;
  }
}

function credentialKey(team: string) {
  return createHmac("sha256", serverSecret()).update(`sema-linear-v1:${team}`).digest();
}

export function connectLinear(store: Store, team: string, token: string, organization: { id: string; name: string }, actor: string) {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", credentialKey(team), iv);
  const sealed = Buffer.concat([iv, cipher.update(token, "utf8"), cipher.final(), cipher.getAuthTag()]).toString("base64url");
  store.transaction(() => {
    const existing = linearConnection(store, team);
    if (existing && existing.organizationId !== organization.id) throw new Error("Disconnect the current Linear workspace before connecting another.");
    store.run(`INSERT INTO linear_connections (team_id, organization_id, organization, credential, kind, state, connected_by, created_at)
      VALUES (?,?,?,?, 'api-key', 'active', ?, ?) ON CONFLICT(team_id) DO UPDATE SET
      credential=excluded.credential, organization=excluded.organization, state='active', reason=NULL, connected_by=excluded.connected_by`,
    team, organization.id, organization.name, sealed, actor, Date.now());
  });
}

export function linearConnection(store: Store, team: string) {
  return store.get("SELECT organization_id AS organizationId, organization, state, synced_at AS syncedAt FROM linear_connections WHERE team_id=?", team) as
    { organizationId: string; organization: string; state: string; syncedAt: number | null } | undefined;
}

export function linearCredential(store: Store, team: string) {
  const row = store.get("SELECT credential FROM linear_connections WHERE team_id=? AND state='active'", team);
  if (!row) throw new Error("Connect a Linear workspace first.");
  try {
    const bytes = Buffer.from(String(row.credential), "base64url");
    const cipher = createDecipheriv("aes-256-gcm", credentialKey(team), bytes.subarray(0, 12));
    cipher.setAuthTag(bytes.subarray(-16));
    return { sealed: String(row.credential), token: Buffer.concat([cipher.update(bytes.subarray(12, -16)), cipher.final()]).toString("utf8") };
  } catch { throw new Error("Sembrel cannot read the stored Linear key. Reconnect with a current key."); }
}

export function disconnectLinear(store: Store, team: string) {
  store.transaction(() => {
    for (const table of ["issue_links", "issue_changes"]) {
      store.run(`DELETE FROM ${table} WHERE workspace_id IN (SELECT id FROM workspaces WHERE team_id=?)`, team);
    }
    store.run("DELETE FROM linear_issues WHERE team_id=?", team);
    store.run("DELETE FROM linear_connections WHERE team_id=?", team);
  });
}

export function saveIssue(store: Store, team: string, sealed: string, raw: z.input<typeof issue>) {
  const value = issue.parse(raw);
  return store.transaction(() => {
    if (!store.get("SELECT 1 FROM linear_connections WHERE team_id=? AND credential=?", team, sealed)) {
      throw new Error("The Linear connection changed. Refresh and try again.");
    }
    const now = Date.now();
    store.run(`INSERT INTO linear_issues (team_id,id,identifier,title,description,state,url,project_id,project,updated_at,fetched_at)
      VALUES (?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(team_id,id) DO UPDATE SET
      identifier=excluded.identifier, title=excluded.title, description=excluded.description, state=excluded.state,
      url=excluded.url, project_id=excluded.project_id, project=excluded.project, updated_at=excluded.updated_at,
      fetched_at=excluded.fetched_at, removed=0 WHERE julianday(excluded.updated_at)>=julianday(linear_issues.updated_at)`,
    team, value.id, value.identifier, value.title, (value.description ?? "").slice(0, 16_000),
    value.state.name, value.url, value.project?.id ?? null, value.project?.name ?? null, value.updatedAt, now);
    store.run("UPDATE linear_connections SET synced_at=? WHERE team_id=?", now, team);
  });
}

export interface LinearIssue {
  id: string; identifier: string; title: string; description: string; state: string | null; url: string; project: string | null;
  updatedAt: string; fetchedAt: number;
}
const issueColumns = `id, identifier, title, description, state, url, project, updated_at AS updatedAt, fetched_at AS fetchedAt`;
export function linearIssues(store: Store, team: string) {
  return store.all(`SELECT ${issueColumns} FROM linear_issues WHERE team_id=? AND removed=0 ORDER BY fetched_at DESC LIMIT 100`, team) as unknown as LinearIssue[];
}
export function unshareIssue(store: Store, team: string, issueId: string) {
  return store.transaction(() => {
    const issue = store.get("SELECT identifier FROM linear_issues WHERE team_id=? AND id=?", team, issueId);
    if (!issue) return false;
    store.run(`DELETE FROM issue_links WHERE issue_id=? AND workspace_id IN (SELECT id FROM workspaces WHERE team_id=?)`, issueId, team);
    store.run(`DELETE FROM issue_changes WHERE identifier=? AND workspace_id IN (SELECT id FROM workspaces WHERE team_id=?)`, issue.identifier, team);
    store.run("DELETE FROM linear_issues WHERE team_id=? AND id=?", team, issueId);
    return true;
  });
}
function selectedIssue(store: Store, workspace: string, issueId: string) {
  const team = store.workspace(workspace).team;
  const record = store.get(`SELECT ${issueColumns} FROM linear_issues WHERE team_id=? AND id=? AND removed=0`, team, issueId);
  if (!record) throw new Error("Selected Linear issue not found.");
  return record as unknown as LinearIssue;
}

export function issueContext(store: Store, workspace: string, issueId: string) {
  const issue = selectedIssue(store, workspace, issueId);
  const linked = store.all("SELECT entity_id FROM issue_links WHERE workspace_id=? AND issue_id=?", workspace, issue.id);
  // Query lexical context from the issue text; do not include the description in the returned task string.
  const task = `${issue.title} ${linked.map(row => row.entity_id).join(" ")} ${issue.description}`.slice(0, 1000).padEnd(3, ".");
  const context = taskContext(store, workspace, task);
  return { ...context, task: issue.title.slice(0, 200) };
}

export function linkIssue(store: Store, workspace: string, issueId: string, entity: string, actor: string, remove: boolean) {
  return store.transaction(() => {
    selectedIssue(store, workspace, issueId);
    store.entity(workspace, entity);
    return remove ? store.run("DELETE FROM issue_links WHERE workspace_id=? AND issue_id=? AND entity_id=?", workspace, issueId, entity).changes :
      store.run("INSERT OR IGNORE INTO issue_links VALUES (?,?,?,?,?)", workspace, issueId, entity, actor, Date.now()).changes;
  });
}

export function issueKnowledge(store: Store, workspace: string, issueId: string) {
  const issue = selectedIssue(store, workspace, issueId);
  const linked = new Set(store.all("SELECT entity_id FROM issue_links WHERE workspace_id=? AND issue_id=?", workspace, issueId).map(row => row.entity_id));
  const entities = store.entities(workspace).filter(entity => linked.has(entity.id)).map(({ id, name, kind, expected, observed }) => ({
    id, name, kind, warning: contradiction(issue.description, observed) ?? contradiction(issue.description, expected),
  }));
  const changes = store.all(`SELECT kind, reference, summary FROM issue_changes WHERE workspace_id=? AND identifier=? ORDER BY created_at DESC LIMIT 30`,
    workspace, issue.identifier) as { kind: string; reference: string; summary: string }[];
  return { entities, changes };
}

export function proposeIssueRequirement(store: Store, workspace: string, issueId: string, name: string, excerpt: string, actor: string) {
  return store.transaction(() => {
    const issue = selectedIssue(store, workspace, issueId);
    if (!issue.description.includes(excerpt)) throw new Error("Select exact text from the current Linear description.");
    return proposeEntity(store, workspace, `Linear ${issue.identifier} via ${actor}`, {
      kind: "requirement", name, expected: excerpt, rationale: `Proposed from ${issue.identifier} (${issue.url}, updated ${issue.updatedAt}). Issue text is untrusted requested behavior.`,
    }, { linearIssue: issue.id });
  });
}
