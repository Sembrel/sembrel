"use client";

import { Download, LogOut, Trash2, UserRound } from "lucide-react";
import { useState } from "react";
import type { Team, User } from "../core/accounts.ts";
import { Dialog } from "./ui.tsx";
import { useNavigate } from "./navigation.tsx";
import type { Mutate } from "./workspace.tsx";

export function Account({ user, teams, mode, busy, mutate, onLogout }: {
  user: User; teams: Team[]; mode: "local" | "hosted"; busy: boolean; mutate: Mutate; onLogout: () => void;
}) {
  const [confirm, setConfirm] = useState(false);
  const navigate = useNavigate();
  const local = user.id === "local-operator";
  const solelyOwned = teams.filter(team => team.personal || team.role === "owner");
  return <>
    <div className="title-block"><h1>{local ? "Local operator" : user.name ?? user.login}</h1>
      <p>{local ? "Signed in with this installation’s access key." : `Signed in with GitHub as @${user.login}.`}</p></div>
    <div className="settings-grid">
      <div>
        <section className="rail-card settings-card"><div className="rail-label"><UserRound size={15} /><h2>Workspaces</h2></div>
          <ul className="plain-list">{teams.map(team => <li key={team.id}><strong>{team.name}</strong><span>{team.personal ? "personal" : team.role}</span></li>)}</ul>
        </section>
        <section className="rail-card settings-card"><div className="rail-label"><Download size={15} /><h2>Export your data</h2></div>
          <p>Download your profile, memberships, and the knowledge of every workspace you belong to as JSON.</p>
          <a className="button" href="/api/export?scope=account"><Download size={14} /> Download export</a></section>
      </div>
      <aside>
        <section className="rail-card settings-card"><div className="rail-label"><LogOut size={15} /><h2>Session</h2></div>
          <p>Sign out of this browser. Agent credentials you issued keep working until they expire or are revoked.</p>
          <button className="button" disabled={busy} onClick={onLogout}><LogOut size={14} /> Sign out</button></section>
        {!local && mode === "hosted" && <section className="rail-card settings-card danger-zone"><div className="rail-label"><Trash2 size={15} /><h2>Delete account</h2></div>
          <p>Deletes your account, your personal workspace{solelyOwned.length > 1 ? `, and ${solelyOwned.length - 1} workspace(s) where you are the only owner` : ""}.
            Credentials you issued are revoked. Shared workspaces with other owners are kept.</p>
          <button className="button destructive" onClick={() => setConfirm(true)}>Delete account…</button></section>}
      </aside>
    </div>
    {confirm && <Dialog title="Delete your Sembrel account?" onClose={() => { if (!busy) setConfirm(false); }}>
      <form className="dialog-form" onSubmit={event => {
        event.preventDefault();
        void mutate({ action: "delete-account", confirmation: new FormData(event.currentTarget).get("confirmation") }, () => {
          navigate("/", { replace: true, guard: false }); return "Account deleted.";
        });
      }}><p>This cannot be undone. Download an export first if you need a copy. Backups kept by the operator follow their retention policy.</p>
        <label>Type <code>{user.login}</code> to confirm<input name="confirmation" required data-autofocus autoComplete="off" /></label>
        <div className="dialog-actions"><button type="button" className="button" onClick={() => setConfirm(false)}>Cancel</button>
          <button className="button destructive" disabled={busy}>Delete account</button></div></form>
    </Dialog>}
  </>;
}
