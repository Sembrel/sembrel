import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import { z } from "zod";
import { githubId } from "./client.ts";
import { enqueue, stopConnection } from "./repositories.ts";
import type { Store } from "../store.ts";

const installation = z.object({ id: githubId });
const repository = z.object({ id: githubId });
const push = z.object({ installation, repository, ref: z.string().max(512) });
const pull = z.object({ action: z.string(), installation, repository, number: githubId,
  pull_request: z.object({ merged: z.boolean().nullable().optional(), base: z.object({ ref: z.string().max(240) }),
    title: z.string().max(1000).optional(), body: z.string().nullable().optional(), head: z.object({ ref: z.string().max(512) }).optional() }) });
const lifecycle = z.object({ action: z.string(), installation, repositories_removed: z.array(repository).optional() });

const suspended = "The GitHub App installation was suspended.";
const repositoryEvent = z.object({ action: z.string(), installation,
  repository: z.object({ id: githubId, full_name: z.string().max(180).regex(/^[A-Za-z0-9-]+\/[A-Za-z0-9_.-]+$/) }) });

export function verifyDelivery(body: Buffer, signature: string | null, secret: string) {
  if (!signature || !/^sha256=[a-f0-9]{64}$/.test(signature)) return false;
  const digest = createHmac("sha256", secret).update(body).digest();
  return timingSafeEqual(digest, Buffer.from(signature.slice(7), "hex"));
}

export function handleDelivery(store: Store, delivery: string, event: string, body: Buffer) {
  if (!/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(delivery)) throw new Error("Invalid GitHub delivery ID.");
  if (!["push", "pull_request", "installation", "installation_repositories", "repository"].includes(event)) return { duplicate: false, queued: 0 };
  const value: unknown = JSON.parse(body.toString("utf8"));
  const digest = createHash("sha256").update(body).digest("hex");
  return store.transaction(() => {
    const record = store.run("INSERT OR IGNORE INTO github_deliveries VALUES (?,?,?)", delivery.toLowerCase(), digest, Date.now());
    if (!record.changes) return { duplicate: true, queued: 0 };
    // GitHub redelivers for at most a few days; 30 days of IDs is ample for deduplication.
    store.run("DELETE FROM github_deliveries WHERE received_at<?", Date.now() - 30 * 86_400_000);
    store.run("INSERT INTO webhook_receipts VALUES ('github', ?, ?) ON CONFLICT(source) DO UPDATE SET at=excluded.at, event=excluded.event", Date.now(), event);
    let queued = 0;
    function sync(installation: number, repository: number, ref: string, trigger: string, pull?: number, change?: { references: string[]; title: string }) {
      if (!ref.startsWith("refs/heads/")) return;
      const targets = store.all(`SELECT workspace_id, team_id FROM github_repositories
        WHERE state='active' AND installation_id=? AND repository_id=? AND branch=?`, installation, repository, ref.slice(11));
      for (const target of targets) {
        enqueue(store, String(target.workspace_id), trigger, pull);
        for (const reference of change?.references ?? []) {
          store.run(`INSERT OR IGNORE INTO issue_changes
            SELECT ?, identifier, 'pull', ?, ?, ? FROM linear_issues WHERE team_id=? AND identifier=? AND removed=0`,
          target.workspace_id, String(pull), change!.title, Date.now(), target.team_id, reference);
        }
        queued += 1;
      }
    }
    if (event === "push") {
      const parsed = push.parse(value);
      sync(parsed.installation.id, parsed.repository.id, parsed.ref, "GitHub push");
    } else if (event === "pull_request") {
      const parsed = pull.parse(value);
      if (parsed.action === "closed" && parsed.pull_request.merged) {
        const pr = parsed.pull_request;
        const mentions = `${pr.title ?? ""} ${pr.head?.ref ?? ""} ${pr.body?.slice(0, 12_000) ?? ""}`;
        const references = [...new Set(mentions.toUpperCase().match(/\b[A-Z][A-Z0-9_]{0,30}-\d{1,12}\b/g))].slice(0, 20);
        sync(parsed.installation.id, parsed.repository.id, `refs/heads/${pr.base.ref}`, "Merged pull request", parsed.number,
          { references, title: pr.title?.slice(0, 300) ?? `Merged pull request #${parsed.number}` });
      }
    } else if (event === "repository") {
      const parsed = repositoryEvent.parse(value);
      const rows = store.all("SELECT workspace_id FROM github_repositories WHERE installation_id=? AND repository_id=?",
        parsed.installation.id, parsed.repository.id);
      if (["renamed", "transferred"].includes(parsed.action)) {
        // Sync addresses repositories by numeric ID, so a rename only updates display names and links.
        store.run("UPDATE github_repositories SET full_name=? WHERE repository_id=?", parsed.repository.full_name, parsed.repository.id);
      } else if (parsed.action === "deleted") {
        for (const row of rows) stopConnection(store, String(row.workspace_id), "revoked", "The repository was deleted on GitHub. Its knowledge is retained until you delete it.");
      } else if (parsed.action === "privatized" || parsed.action === "publicized") {
        store.run("UPDATE github_repositories SET private=? WHERE repository_id=?", Number(parsed.action === "privatized"), parsed.repository.id);
      }
    } else if (event === "installation" || event === "installation_repositories") {
      const parsed = lifecycle.parse(value);
      const rows = store.all("SELECT workspace_id, repository_id, state, reason FROM github_repositories WHERE installation_id=?", parsed.installation.id);
      if (event === "installation" && parsed.action === "unsuspend") {
        for (const row of rows) {
          if (row.state === "revoked" && row.reason === suspended) {
            store.run("UPDATE github_repositories SET state='paused', reason='The installation was restored. Resume sync to continue.' WHERE workspace_id=?", row.workspace_id);
          }
        }
      }
      const reason = event === "installation" && parsed.action === "suspend" ? suspended
        : event === "installation" && parsed.action === "deleted" ? "The GitHub App was uninstalled from this account."
          : "The repository was removed from the GitHub App installation.";
      const affected = event === "installation" && ["deleted", "suspend"].includes(parsed.action);
      const removed = new Set(event === "installation_repositories" ? parsed.repositories_removed?.map(item => item.id) : []);
      if (affected || removed.size) {
        for (const row of rows) {
          if (affected || removed.has(Number(row.repository_id))) stopConnection(store, String(row.workspace_id), "revoked", reason);
        }
      }
    }
    return { duplicate: false, queued };
  });
}
