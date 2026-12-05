import { createHash, randomBytes, randomUUID } from "node:crypto";
import { z } from "zod";
import { sessionLifetime } from "./auth.ts";
import type { Store } from "./store.ts";

export const roles = ["viewer", "member", "admin", "owner"] as const;
export type Role = (typeof roles)[number];
export const localOperatorId = "local-operator";
export const localTeamId = "local";

export interface User { id: string; login: string; name: string | null; githubId: number | null }
export interface Team { id: string; name: string; role: Role; personal: boolean }
export interface Member { userId: string; login: string; name: string | null; role: Role; since: number }
export interface Invitation { id: string; role: Role; createdAt: number; expiresAt: number; createdBy: string | null; acceptedBy: string | null; revoked: boolean }

/** An expected access failure. Non-members receive "not found" so team and repository IDs cannot be probed. */
export class AccessError extends Error {
  status: 401 | 403 | 404 | 409;
  constructor(message: string, status: AccessError["status"] = 403) {
    super(message);
    this.status = status;
  }
}

const rank = (role: Role) => roles.indexOf(role);
export const atLeast = (role: Role | null, minimum: Role) => role !== null && rank(role) >= rank(minimum);
const digest = (value: string) => createHash("sha256").update(value).digest("hex");
const now = () => Date.now();
export const teamName = z.string().trim().min(1).max(80);

const userQuery = "SELECT id, login, name, github_id AS githubId FROM users";

export function user(store: Store, id: string) {
  return store.get(`${userQuery} WHERE id=?`, id) as unknown as User | undefined;
}

export function createSession(store: Store, userId: string) {
  const token = `s_${randomBytes(32).toString("base64url")}`;
  store.run("DELETE FROM sessions WHERE expires_at<=?", now());
  store.run("INSERT INTO sessions VALUES (?,?,?,?)", digest(token), userId, now(), now() + sessionLifetime * 1000);
  return token;
}

export function sessionUser(store: Store, token: string | undefined | null) {
  if (!token || !/^s_[A-Za-z0-9_-]{43}$/.test(token)) return null;
  const row = store.get(`SELECT user_id FROM sessions WHERE digest=? AND expires_at>?`, digest(token), now());
  return row ? user(store, String(row.user_id)) ?? null : null;
}

export function endSession(store: Store, token: string | undefined | null) {
  if (token) store.run("DELETE FROM sessions WHERE digest=?", digest(token));
}

export function audit(store: Store, team: string | null, actor: string, action: string, target?: string | null, detail?: object) {
  store.run("INSERT INTO audit_events (team_id, actor, action, target, detail, created_at) VALUES (?,?,?,?,?,?)",
    team, actor.slice(0, 160), action, target ?? null, detail ? JSON.stringify(detail).slice(0, 2_000) : null, now());
}

export interface AuditEntry { id: number; actor: string; action: string; target: string | null; detail: string | null; createdAt: number }

export function auditLog(store: Store, team: string, limit = 50) {
  return store.all(`SELECT id, actor, action, target, detail, created_at AS createdAt FROM audit_events
    WHERE team_id=? ORDER BY id DESC LIMIT ?`, team, limit) as unknown as AuditEntry[];
}

function insertTeam(store: Store, name: string, owner: string, personal: boolean) {
  const id = randomUUID();
  store.run("INSERT INTO teams VALUES (?,?,?,?)", id, teamName.parse(name), personal ? owner : null, now());
  store.run("INSERT INTO memberships VALUES (?,?, 'owner', ?)", id, owner, now());
  return id;
}

/** Signs in a GitHub user, creating the account and its personal workspace the first time. */
export function signInWithGitHub(store: Store, identity: { id: number; login: string; name?: string | null }) {
  return store.transaction(() => {
    const existing = store.get(`${userQuery} WHERE github_id=?`, identity.id) as unknown as User | undefined;
    if (existing) {
      store.run("UPDATE users SET login=?, name=COALESCE(?, name) WHERE id=?", identity.login, identity.name ?? null, existing.id);
      return user(store, existing.id)!;
    }
    const id = randomUUID();
    store.run("INSERT INTO users VALUES (?,?,?,?,?)", id, identity.id, identity.login, identity.name ?? null, now());
    const team = insertTeam(store, identity.login, id, true);
    audit(store, team, identity.login, "account.created");
    return user(store, id)!;
  });
}

export function teamsFor(store: Store, userId: string) {
  return store.all(`SELECT team.id, team.name, membership.role, team.personal_owner IS NOT NULL AS personal
    FROM memberships membership JOIN teams team ON team.id = membership.team_id
    WHERE membership.user_id=? ORDER BY team.personal_owner IS NULL, team.name COLLATE NOCASE`, userId)
    .map(row => ({ ...row, personal: Boolean(row.personal) })) as unknown as Team[];
}

export function roleIn(store: Store, userId: string, team: string) {
  return (store.get("SELECT role FROM memberships WHERE team_id=? AND user_id=?", team, userId)?.role ?? null) as Role | null;
}

export function authorizeTeam(store: Store, principal: User, team: string, minimum: Role) {
  const role = roleIn(store, principal.id, team);
  if (!role) throw new AccessError("Workspace not found.", 404);
  if (!atLeast(role, minimum)) throw new AccessError(`This action requires the ${minimum} role or higher.`);
  return role;
}

export function authorizeRepository(store: Store, principal: User, repository: string, minimum: Role) {
  // A staging row is a new project still being published in short transactions; it does not exist yet for anyone.
  const row = store.get("SELECT team_id FROM workspaces WHERE id=? AND staging=0", repository);
  const role = row?.team_id ? roleIn(store, principal.id, String(row.team_id)) : null;
  if (!row || !role) throw new AccessError("Repository not found.", 404);
  if (!atLeast(role, minimum)) throw new AccessError(`This action requires the ${minimum} role or higher.`);
  return { team: String(row.team_id), role };
}

export function createTeam(store: Store, principal: User, name: string) {
  return store.transaction(() => {
    const id = insertTeam(store, name, principal.id, false);
    audit(store, id, principal.login, "workspace.created", id);
    return teamsFor(store, principal.id).find(team => team.id === id)!;
  });
}

export function renameTeam(store: Store, principal: User, team: string, name: string) {
  return store.transaction(() => {
    authorizeTeam(store, principal, team, "admin");
    store.run("UPDATE teams SET name=? WHERE id=?", teamName.parse(name), team);
    audit(store, team, principal.login, "workspace.renamed", team, { name });
  });
}

export function members(store: Store, team: string) {
  return store.all(`SELECT user.id AS userId, user.login, user.name, membership.role, membership.created_at AS since
    FROM memberships membership JOIN users user ON user.id = membership.user_id WHERE membership.team_id=?
    ORDER BY CASE membership.role WHEN 'owner' THEN 0 WHEN 'admin' THEN 1 WHEN 'member' THEN 2 ELSE 3 END, user.login`, team) as unknown as Member[];
}

export function invitations(store: Store, team: string) {
  return store.all(`SELECT invitation.id, invitation.role, invitation.created_at AS createdAt, invitation.expires_at AS expiresAt,
    creator.login AS createdBy, acceptor.login AS acceptedBy, invitation.revoked_at IS NOT NULL AS revoked
    FROM invitations invitation LEFT JOIN users creator ON creator.id = invitation.created_by
    LEFT JOIN users acceptor ON acceptor.id = invitation.accepted_by WHERE invitation.team_id=?
    ORDER BY invitation.created_at DESC LIMIT 30`, team).map(row => ({ ...row, revoked: Boolean(row.revoked) })) as unknown as Invitation[];
}

export function invite(store: Store, principal: User, team: string, role: Exclude<Role, "owner">, days = 7) {
  return store.transaction(() => {
    const actor = authorizeTeam(store, principal, team, "admin");
    if (store.get("SELECT 1 FROM teams WHERE id=? AND personal_owner IS NOT NULL", team)) {
      throw new AccessError("Personal workspaces cannot have members. Create a team workspace to collaborate.");
    }
    if (role === "admin" && actor !== "owner") throw new AccessError("Only an owner can invite administrators.");
    const token = `inv_${randomBytes(24).toString("base64url")}`;
    const id = randomUUID();
    store.run("INSERT INTO invitations (id, team_id, digest, role, created_by, created_at, expires_at) VALUES (?,?,?,?,?,?,?)",
      id, team, digest(token), role, principal.id, now(), now() + z.number().int().min(1).max(30).parse(days) * 86_400_000);
    audit(store, team, principal.login, "invitation.created", id, { role });
    return { token, invitation: invitations(store, team).find(item => item.id === id)! };
  });
}

export function revokeInvitation(store: Store, principal: User, team: string, id: string) {
  store.transaction(() => {
    authorizeTeam(store, principal, team, "admin");
    const result = store.run("UPDATE invitations SET revoked_at=? WHERE id=? AND team_id=? AND accepted_at IS NULL AND revoked_at IS NULL", now(), id, team);
    if (!result.changes) throw new AccessError("That invitation is no longer pending.", 404);
    audit(store, team, principal.login, "invitation.revoked", id);
  });
}

export function acceptInvitation(store: Store, principal: User, token: string) {
  return store.transaction(() => {
    if (!/^inv_[A-Za-z0-9_-]{32}$/.test(token)) throw new AccessError("This invitation link is invalid.", 404);
    const row = store.get(`SELECT id, team_id, role, created_by FROM invitations WHERE digest=? AND accepted_at IS NULL
      AND revoked_at IS NULL AND expires_at>?`, digest(token), now());
    if (!row) throw new AccessError("This invitation has expired, been used, or been revoked.", 404);
    const team = String(row.team_id);
    // An invitation is only as good as its creator's current authority.
    const creator = row.created_by ? roleIn(store, String(row.created_by), team) : null;
    if (!creator || !atLeast(creator, row.role === "admin" ? "owner" : "admin")) {
      store.run("UPDATE invitations SET revoked_at=? WHERE id=?", now(), row.id);
      throw new AccessError("This invitation is no longer valid. Ask a workspace admin for a new one.", 404);
    }
    const existing = roleIn(store, principal.id, team);
    if (!existing) store.run("INSERT INTO memberships VALUES (?,?,?,?)", team, principal.id, row.role, now());
    store.run("UPDATE invitations SET accepted_at=?, accepted_by=? WHERE id=?", now(), principal.id, row.id);
    audit(store, team, principal.login, "member.joined", principal.id, { role: existing ?? row.role });
    return teamsFor(store, principal.id).find(item => item.id === team)!;
  });
}

function owners(store: Store, team: string) {
  return Number(store.get("SELECT COUNT(*) AS total FROM memberships WHERE team_id=? AND role='owner'", team)?.total ?? 0);
}

export function setRole(store: Store, principal: User, team: string, target: string, role: Role) {
  store.transaction(() => {
    const actor = authorizeTeam(store, principal, team, "admin");
    const current = roleIn(store, target, team);
    if (!current) throw new AccessError("That person is not a member.", 404);
    if (actor !== "owner" && (atLeast(current, "admin") || atLeast(role, "admin"))) {
      throw new AccessError("Only an owner can change administrator or owner roles.");
    }
    if (current === "owner" && role !== "owner" && owners(store, team) <= 1) throw new AccessError("A workspace needs at least one owner.");
    store.run("UPDATE memberships SET role=? WHERE team_id=? AND user_id=?", role, team, target);
    if (!atLeast(role, "admin")) revokeInvitationsBy(store, team, target);
    else if (role !== "owner") revokeInvitationsBy(store, team, target, "admin");
    audit(store, team, principal.login, "member.role_changed", target, { from: current, to: role });
  });
}

export function removeMember(store: Store, principal: User, team: string, target: string) {
  store.transaction(() => {
    const self = target === principal.id;
    const actor = authorizeTeam(store, principal, team, self ? "viewer" : "admin");
    const current = roleIn(store, target, team);
    if (!current) throw new AccessError("That person is not a member.", 404);
    if (!self && actor !== "owner" && atLeast(current, "admin")) throw new AccessError("Only an owner can remove administrators.");
    if (current === "owner" && owners(store, team) <= 1) throw new AccessError("Transfer ownership before the last owner leaves.");
    if (store.get("SELECT 1 FROM teams WHERE id=? AND personal_owner=?", team, target)) throw new AccessError("A personal workspace owner cannot leave it.");
    store.run("DELETE FROM memberships WHERE team_id=? AND user_id=?", team, target);
    revokeInvitationsBy(store, team, target);
    audit(store, team, principal.login, self ? "member.left" : "member.removed", target);
  });
}

function revokeInvitationsBy(store: Store, team: string, user: string, role?: string) {
  store.run(`UPDATE invitations SET revoked_at=? WHERE team_id=? AND created_by=? AND accepted_at IS NULL AND revoked_at IS NULL
    ${role ? "AND role=?" : ""}`, ...(role ? [now(), team, user, role] : [now(), team, user]));
}

/** Deletes every product model in the team. Callers authorize and confirm first. */
export function purgeTeam(store: Store, team: string, purgeRepository: (store: Store, id: string) => void) {
  for (const row of store.all("SELECT id FROM workspaces WHERE team_id=?", team)) purgeRepository(store, String(row.id));
  store.run("DELETE FROM usage_events WHERE team_id=?", team);
  store.run("DELETE FROM audit_events WHERE team_id=?", team);
  store.run("DELETE FROM linear_connections WHERE team_id=?", team);
  store.run("DELETE FROM linear_issues WHERE team_id=?", team);
  store.run("DELETE FROM feedback WHERE team_id=?", team);
  store.run("DELETE FROM teams WHERE id=?", team);
}

export function deleteTeam(store: Store, principal: User, team: string, confirmation: string, purgeRepository: (store: Store, id: string) => void) {
  store.transaction(() => {
    authorizeTeam(store, principal, team, "owner");
    const row = store.get("SELECT name, personal_owner FROM teams WHERE id=?", team)!;
    if (row.personal_owner) throw new AccessError("Delete your account to remove a personal workspace.");
    if (team === localTeamId) throw new AccessError("The local workspace cannot be deleted.");
    if (confirmation !== row.name) throw new Error("Enter the workspace name exactly to confirm deletion.");
    store.run("PRAGMA secure_delete=ON");
    purgeTeam(store, team, purgeRepository);
    audit(store, null, principal.login, "workspace.deleted", team, { name: row.name });
  });
}

/**
 * Deletes the account, its sessions and memberships, and its personal workspace, and every team workspace it alone
 * belongs to. A sole owner of a workspace that has other members must transfer ownership first, so deleting one
 * account never deletes colleagues' knowledge. The login is replaced in remaining attribution fields.
 */
export function deleteAccount(store: Store, principal: User, confirmation: string, purgeRepository: (store: Store, id: string) => void) {
  store.transaction(() => {
    if (principal.id === localOperatorId) throw new AccessError("The local operator account cannot be deleted. Remove the database instead.");
    if (confirmation !== principal.login) throw new Error("Enter your GitHub login exactly to confirm account deletion.");
    const teams = teamsFor(store, principal.id);
    const blocked = teams.filter(team => !team.personal && team.role === "owner" && owners(store, team.id) <= 1 &&
      Number(store.get("SELECT COUNT(*) AS total FROM memberships WHERE team_id=?", team.id)?.total ?? 0) > 1);
    if (blocked.length) {
      throw new AccessError(`Make another member an owner of ${blocked.map(team => `“${team.name}”`).join(", ")} first, or delete ${blocked.length === 1 ? "that workspace" : "those workspaces"}.`, 409);
    }
    store.run("PRAGMA secure_delete=ON");
    for (const team of teams) {
      if (team.personal || (team.role === "owner" && owners(store, team.id) <= 1)) purgeTeam(store, team.id, purgeRepository);
    }
    store.run("UPDATE mcp_credentials SET revoked_at=COALESCE(revoked_at, ?) WHERE created_by=?", now(), principal.id);
    const pseudonym = "deleted user";
    for (const [table, column] of [["audit_events", "actor"], ["capture_proposals", "actor"], ["capture_proposals", "reviewed_by"],
      ["work_records", "actor"], ["semantic_claims", "actor"], ["github_repositories", "connected_by"], ["verification_records", "actor"],
      ["issue_links", "actor"], ["linear_connections", "connected_by"], ["proposal_reviews", "reviewer"], ["proposals", "agent_actor"]]) {
      store.run(`UPDATE ${table} SET ${column}=? WHERE ${column}=?`, pseudonym, principal.login);
    }
    store.run("DELETE FROM feedback WHERE user_id=?", principal.id);
    store.run("DELETE FROM users WHERE id=?", principal.id);
    audit(store, null, pseudonym, "account.deleted", principal.id);
  });
}
