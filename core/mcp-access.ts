import { setting } from "./env.ts";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { z } from "zod";
import { mode, publicOrigin } from "./config.ts";
import type { Store } from "./store.ts";

export interface RemoteCredential {
  id: string; name: string; scope: "read" | "propose"; createdBy: string | null; created: number; expires: number;
  lastUsed: number | null; revoked: number | null;
}

export function remoteMcpUrl() {
  if (mode() === "hosted") {
    const origin = publicOrigin();
    return origin ? `${origin}/api/mcp` : null;
  }
  const raw = setting("REMOTE_MCP_URL");
  if (!raw) return null;
  try {
    const url = new URL(raw);
    const loopback = url.protocol === "http:" && ["127.0.0.1", "localhost", "[::1]"].includes(url.hostname);
    return (url.protocol === "https:" || loopback) && !url.username && !url.password && !url.search &&
      !url.hash && url.pathname === "/api/mcp" ? url.href : null;
  } catch { return null; }
}

const digest = (key: string) => createHash("sha256").update(key).digest("hex");
const day = 86_400_000;
export const credentialName = z.string().trim().min(1).max(80);
export const credentialDays = z.number().int().min(1).max(90);
export const credentialScope = z.enum(["read", "propose"]);

export function credentials(store: Store, workspace: string) {
  return store.all(`SELECT credential.id, credential.name, credential.scope, user.login AS createdBy, credential.created_at AS created,
    credential.expires_at AS expires, credential.last_used_at AS lastUsed, credential.revoked_at AS revoked
    FROM mcp_credentials credential LEFT JOIN users user ON user.id = credential.created_by
    WHERE credential.workspace_id=? ORDER BY credential.created_at DESC, credential.id LIMIT 30`, workspace) as unknown as RemoteCredential[];
}

export function credentialOwner(store: Store, workspace: string, id: string) {
  const row = store.get("SELECT created_by FROM mcp_credentials WHERE workspace_id=? AND id=?", workspace, id);
  if (!row) throw new Error("Credential not found in this workspace.");
  return row.created_by === null ? null : String(row.created_by);
}

export function issueCredential(store: Store, workspace: string, input: string, days: number, scope: "read" | "propose" = "read",
  createdBy: string | null = null) {
  const name = credentialName.parse(input);
  const expiresIn = credentialDays.parse(days);
  return store.transaction(() => {
    if (!store.get("SELECT 1 FROM workspaces WHERE id=? AND staging=0", workspace)) throw new Error("Repository not found.");
    const now = Date.now();
    if (Number(store.get("SELECT COUNT(*) AS total FROM mcp_credentials WHERE workspace_id=? AND expires_at>? AND revoked_at IS NULL",
      workspace, now)?.total) >= 15) throw new Error("This repository already has 15 active credentials.");
    const token = `sembrel_${randomBytes(32).toString("base64url")}`;
    const id = randomUUID();
    store.run(`INSERT INTO mcp_credentials (id, workspace_id, name, digest, created_at, expires_at, scope, created_by)
      VALUES (?,?,?,?,?,?,?,?)`, id, workspace, name, digest(token), now, now + expiresIn * day, credentialScope.parse(scope), createdBy);
    return { token, credential: credentials(store, workspace).find(item => item.id === id)! };
  });
}

export function revokeCredential(store: Store, workspace: string, id: string) {
  const result = store.run("UPDATE mcp_credentials SET revoked_at=COALESCE(revoked_at,?) WHERE workspace_id=? AND id=?",
    Date.now(), workspace, id);
  if (!result.changes) throw new Error("Credential not found in this workspace.");
}

/**
 * Resolves a bearer token to its repository and scope. A credential issued by a person stops working when that person
 * no longer belongs to the repository's workspace, or loses write access for proposal scope.
 */
export function authenticateMcp(store: Store, authorization: string | null) {
  const token = /^Bearer ((?:sembrel|sema)_[A-Za-z0-9_-]{43})$/i.exec(authorization ?? "")?.[1];
  if (!token) return null;
  const now = Date.now();
  const row = store.get(`SELECT credential.id, credential.workspace_id, credential.last_used_at, credential.scope, credential.name,
    credential.created_by, user.login, membership.role FROM mcp_credentials credential
    JOIN workspaces workspace ON workspace.id = credential.workspace_id
    LEFT JOIN users user ON user.id = credential.created_by
    LEFT JOIN memberships membership ON membership.user_id = credential.created_by AND membership.team_id = workspace.team_id
    WHERE credential.digest=? AND credential.revoked_at IS NULL AND credential.expires_at>? AND workspace.staging=0`, digest(token), now);
  if (!row) return null;
  if (row.created_by !== null && !row.role) return null;
  const scope = row.scope === "propose" && (row.created_by === null || row.role !== "viewer") ? "propose" as const : "read" as const;
  if (Number(row.last_used_at ?? 0) < now - 60_000) store.run("UPDATE mcp_credentials SET last_used_at=? WHERE id=?", now, row.id);
  return { workspace: String(row.workspace_id), scope, actor: `Agent via ${row.name}${row.login ? ` (issued by ${row.login})` : ""}` };
}
