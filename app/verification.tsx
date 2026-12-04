import { FileCheck2, Plus } from "lucide-react";
import { useState } from "react";
import type { RequirementCoverage } from "../core/coverage.ts";
import type { VerificationState } from "../core/verification.ts";
import { dateLabel, Dialog } from "./ui.tsx";
import type { Mutate } from "./workspace.tsx";

export const resultLabels: Record<VerificationState, string> = {
  untested: "No test evidence", associated: "Tests associated", stale: "Results stale",
  failing: "Failing", passing: "Passing evidence", verified: "Verified at indexed source",
};

export function Verification({ coverage, workspace, canWrite, busy, mutate, error }: {
  coverage: RequirementCoverage; workspace: string; canWrite: boolean; busy: boolean; mutate: Mutate; error: string;
}) {
  const [open, setOpen] = useState(false);
  const { verification } = coverage;
  return <section className="detail-section" aria-labelledby="verification-heading">
    <div className="section-heading">
      <h2 id="verification-heading"><FileCheck2 size={16} /> Verification</h2>
      {canWrite && <button className="button" onClick={() => setOpen(true)}><Plus size={14} /> Record check</button>}
    </div>
    <p className="section-note"><strong>{resultLabels[verification.state]}</strong> · Human approval applies to the requirement’s wording. Results record what was checked.</p>
    {verification.latest.length > 0 && <ul className="outlined result-list">
      {verification.latest.map(record => <li key={record.id}>
        <div><strong>{record.test ?? "Manual check"}</strong><p>{record.note}</p>
          <small>{record.source} · {record.actor} · {dateLabel(new Date(record.recordedAt).toISOString())}
            {record.snapshot ? <> · <code>Snapshot {record.snapshot.slice(7, 19)}</code></>
              : record.commit && <> · <code>{record.commit.slice(0, 12)}</code></>}
            {record.runUrl && <> · <a href={record.runUrl} target="_blank" rel="noreferrer">Open run</a></>}</small>
        </div>
        <span className={`status ${record.stale || record.outcome !== "passed" ? "unverified" : "verified"}`}>
          {record.outcome}{record.stale ? " · stale" : ""}
        </span>
      </li>)}
    </ul>}
    {open && <Dialog title="Record a manual check" onClose={() => { if (!busy) setOpen(false); }}>
      <form className="dialog-form" onSubmit={event => {
        event.preventDefault();
        const fields = new FormData(event.currentTarget);
        void mutate({ action: "record-verification", workspace, fields: { requirement: coverage.id,
          outcome: fields.get("outcome"), note: fields.get("note"), runUrl: fields.get("runUrl") || undefined } },
        () => { setOpen(false); return "Verification evidence recorded."; });
      }}>
        <p>The result will be attached to the indexed snapshot of this repository.</p>
        {error && <p className="error" role="alert">{error}</p>}
        <label>Outcome<select name="outcome"><option value="passed">Passed</option><option value="failed">Failed</option><option value="skipped">Skipped</option></select></label>
        <label>What did you check?<textarea name="note" required minLength={8} maxLength={1000} rows={3} data-autofocus /></label>
        <label>Run link (optional)<input name="runUrl" type="url" maxLength={500} /></label>
        <div className="dialog-actions"><button className="button primary" disabled={busy}>Save result</button></div>
      </form>
    </Dialog>}
  </section>;
}
