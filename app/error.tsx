"use client";

import Link from "next/link";
import { useState } from "react";
import { Logo } from "./ui.tsx";
import { Activity, Problem } from "./loading-ui.tsx";
import { diagnosisText, useDiagnosis } from "./startup.tsx";

/**
 * A failed page render. Server errors arrive redacted, so the boundary asks the installation's readiness report
 * whether the cause is the database or configuration, and otherwise offers a retry with the error identifier.
 */
export default function RouteError({ error, retry }: { error: Error & { digest?: string }; retry: () => void }) {
  const [attempt, setAttempt] = useState(0);
  const diagnosis = useDiagnosis(true, attempt);
  const known = diagnosisText(diagnosis);
  return <main className="startup route-error" id="main">
    <Logo size={28} />
    <h1>This view could not load</h1>
    {diagnosis.state === "checking" ? <Activity quiet>Checking the installation</Activity>
      : <Problem title={known?.title ?? "The request failed"} onRetry={() => { setAttempt(value => value + 1); retry(); }} actions={
        <Link className="text-button" href="/">Open the workspace home</Link>}>
        {known?.detail ?? <>The database and configuration are healthy, so this may be temporary contention while background analysis writes.
          Retrying is safe.{error.digest && <> Reference <code>{error.digest}</code> in the server log.</>}</>}
      </Problem>}
  </main>;
}
