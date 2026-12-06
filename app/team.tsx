"use client";

import { Copy, Gauge, History, Link2, Trash2, UserMinus } from "lucide-react";
import { useState } from "react";
import type { AuditEntry, Invitation, Member, Role, Team, User } from "../core/accounts.ts";
import type { usageSummary } from "../core/usage.ts";
import { dateLabel, Dialog } from "./ui.tsx";
import { useNavigate } from "./navigation.tsx";
import type { Mutate } from "./workspace.tsx";

export interface TeamDetails {
  members: Member[];
  invitations: Invitation[];
  audit: AuditEntry[];
}

const time = (value: number) => dateLabel(new Date(value).toISOString());
const roleHelp: Record<Role, string> = {
  owner: "Everything, including deleting the workspace and managing administrators.",
  admin: "Connect and delete repositories, invite people, manage roles below admin.",
  member: "Edit and verify knowledge, review proposals, issue agent credentials.",
  viewer: "Read knowledge and use read-only agent access.",
};

export function Members({ team, user, details, mode, busy, mutate, asOf }: {
  team: Team; user: User; details: TeamDetails; mode: "local" | "hosted"; busy: boolean; mutate: Mutate; asOf: number;
}) {
  const navigate = useNavigate();
  const admin = team.role === "owner" || team.role === "admin";
  const [link, setLink] = useState("");
  const [copied, setCopied] = useState("");
  const [confirm, setConfirm] = useState(false);
  const pending = details.invitations.filter(item => !item.acceptedBy && !item.revoked && item.expiresAt > asOf);
  return <>
    <div className="title-block with-action"><div><h1>Members</h1>
      <p>{team.personal ? "A personal workspace belongs to you alone. Create a team workspace to collaborate."
        : mode === "local" ? "This local installation has a single operator. Team invitations require a hosted installation with GitHub sign-in."
          : "People who can see and curate this workspace’s repositories."}</p></div>
      {admin && !team.personal && <form className="rename-form" onSubmit={event => {
        event.preventDefault();
        void mutate({ action: "rename-team", team: team.id, name: new FormData(event.currentTarget).get("name") }, () => "Workspace renamed.");
      }}><label className="sr-only" htmlFor="team-name">Workspace name</label><input id="team-name" name="name" defaultValue={team.name} maxLength={80} required />
        <button className="button" disabled={busy}>Rename</button></form>}
    </div>
    <div className="settings-grid">
      <div>
        <section className="outlined member-list" aria-label="Members">
          {details.members.map(member => <div key={member.userId} className="member-row">
            <span className="avatar small">{member.login.slice(0, 1).toUpperCase()}</span>
            <div><strong>{member.name ?? member.login}{member.userId === user.id && <small> · you</small>}</strong><small>@{member.login} · since {time(member.since).slice(0, 10)}</small></div>
            {admin && member.userId !== user.id && !team.personal ? <select aria-label={`Role for ${member.login}`} value={member.role} disabled={busy}
              onChange={event => void mutate({ action: "set-role", team: team.id, user: member.userId, role: event.target.value }, () => "Role updated.")}>
              {(team.role === "owner" ? ["owner", "admin", "member", "viewer"] : ["member", "viewer"]).map(role => <option key={role} value={role}>{role}</option>)}
              {team.role !== "owner" && ["owner", "admin"].includes(member.role) && <option value={member.role}>{member.role}</option>}
            </select> : <span className="role-pill">{member.role}</span>}
            {!team.personal && (member.userId === user.id || admin) && <button className="icon-button" disabled={busy}
              aria-label={member.userId === user.id ? "Leave workspace" : `Remove ${member.login}`} title={member.userId === user.id ? "Leave" : "Remove"}
              onClick={() => void mutate({ action: "remove-member", team: team.id, user: member.userId }, () => {
                if (member.userId === user.id) navigate("/", { guard: false });
                return member.userId === user.id ? "You left the workspace." : "Member removed.";
              })}><UserMinus size={14} /></button>}
          </div>)}
        </section>
        <dl className="role-legend">{(Object.keys(roleHelp) as Role[]).map(role => <div key={role}><dt>{role}</dt><dd>{roleHelp[role]}</dd></div>)}</dl>
        {admin && details.audit.length > 0 && <section className="recent-section"><div className="section-heading"><div><h2><History size={15} /> Audit log</h2>
          <p>Security-relevant changes in this workspace.</p></div></div>
          <div className="outlined audit-list">{details.audit.map(entry => <div key={String(entry.id)}>
            <code>{String(entry.action)}</code><span>{String(entry.actor)}</span><time>{time(Number(entry.createdAt))}</time></div>)}</div></section>}
      </div>
      <aside>
        {admin && mode === "hosted" && !team.personal && <section className="rail-card settings-card"><div className="rail-label"><Link2 size={15} /><h2>Invite people</h2></div>
          <p>Create a single-use link. Whoever opens it while signed in with GitHub joins with this role.</p>
          <form className="invite-form" onSubmit={event => {
            event.preventDefault();
            const values = new FormData(event.currentTarget);
            void mutate<{ token: string }>({ action: "invite", team: team.id, role: values.get("role"), days: Number(values.get("days")) }, result => {
              setLink(`${window.location.origin}/?invite=${result.token}`); setCopied(""); return "Invitation created.";
            });
          }}><label>Role<select name="role" defaultValue="member">
            {team.role === "owner" && <option value="admin">Admin</option>}<option value="member">Member</option><option value="viewer">Viewer</option></select></label>
            <label>Expires<select name="days" defaultValue="7"><option value="1">1 day</option><option value="7">7 days</option><option value="30">30 days</option></select></label>
            <button className="button primary" disabled={busy}>Create link</button></form>
          {link && <div className="invite-link"><code>{link}</code><button className="button" onClick={async () => {
            try { await navigator.clipboard.writeText(link); setCopied("Copied. It is shown only once."); } catch { setCopied("Select and copy the link manually."); }
          }}><Copy size={13} /> Copy</button><small role="status">{copied || "Shown once. Share it privately."}</small></div>}
          {pending.length > 0 && <div className="pending-invites"><h3>Pending</h3>{pending.map(item => <div key={item.id}>
            <span>{item.role} · expires {time(item.expiresAt).slice(0, 10)}</span>
            <button className="text-button" disabled={busy} onClick={() => void mutate({ action: "revoke-invitation", team: team.id, id: item.id }, () => "Invitation revoked.")}>Revoke</button>
          </div>)}</div>}
        </section>}
        {team.role === "owner" && !team.personal && team.id !== "local" && <section className="rail-card settings-card danger-zone">
          <div className="rail-label"><Trash2 size={15} /><h2>Delete workspace</h2></div>
          <p>Removes every repository, its knowledge and history, and all memberships. Export first if you need a copy.</p>
          <button className="button destructive" onClick={() => setConfirm(true)}>Delete workspace…</button></section>}
      </aside>
    </div>
    {confirm && <Dialog title={`Delete ${team.name}?`} onClose={() => { if (!busy) setConfirm(false); }}>
      <form className="dialog-form" onSubmit={event => {
        event.preventDefault();
        void mutate({ action: "delete-team", team: team.id, confirmation: new FormData(event.currentTarget).get("confirmation") }, () => {
          setConfirm(false); navigate("/", { guard: false }); return "Workspace deleted.";
        });
      }}><p>This cannot be undone.</p><label>Type <code>{team.name}</code> to confirm<input name="confirmation" required data-autofocus /></label>
        <div className="dialog-actions"><button type="button" className="button" onClick={() => setConfirm(false)}>Cancel</button>
          <button className="button destructive" disabled={busy}>Delete workspace</button></div></form>
    </Dialog>}
  </>;
}

const number = new Intl.NumberFormat("en-US");

export function UsagePanel({ usage }: { usage: ReturnType<typeof usageSummary> }) {
  return <section className="rail-card settings-card"><div className="rail-label"><Gauge size={15} /><h2>Usage today</h2></div>
    <p>UTC day {usage.day}. Limits are set by the operator of this installation.</p>
    <div className="usage-list">{usage.metrics.map(item => {
      const ratio = item.limit ? Math.min(1, item.used / item.limit) : 0;
      const shown = item.metric === "semantic.micros" ? `$${(item.used / 1e6).toFixed(4)}` : number.format(item.used);
      const cap = item.limit === null ? "no limit" : item.metric === "semantic.micros" ? `$${(item.limit / 1e6).toFixed(2)}` : number.format(item.limit);
      return <div key={item.metric}><span>{item.label}</span><span className="usage-value">{shown} <small>/ {cap}</small></span>
        {item.limit !== null && <span className="meter" role="meter" aria-label={item.label} aria-valuemin={0} aria-valuemax={item.limit} aria-valuenow={item.used}>
          <span style={{ width: `${Math.round(ratio * 100)}%` }} className={ratio > 0.9 ? "hot" : ""} /></span>}</div>;
    })}</div>
    <dl className="facts"><dt>Entities</dt><dd>{number.format(usage.storage.entities)}</dd><dt>Revisions</dt><dd>{number.format(usage.storage.revisions)}</dd>
      <dt>Index size</dt><dd>{(usage.storage.indexBytes / 1024).toFixed(0)} KiB</dd></dl>
  </section>;
}
