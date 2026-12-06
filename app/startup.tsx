"use client";

import { useEffect, useState } from "react";
import { Logo } from "./ui.tsx";
import { Activity, Problem } from "./loading-ui.tsx";

type Health = { status: string; checks: Record<string, { ok: boolean; detail?: string }> };
export type Diagnosis = { state: "checking" | "ready" | "database" | "configuration" | "unreachable"; detail?: string };

/** Reads the installation's own readiness report: no tenant data, only whether the database and configuration are usable. */
export function useDiagnosis(enabled: boolean, attempt = 0): Diagnosis {
  const [diagnosis, setDiagnosis] = useState<{ attempt: number; value: Diagnosis }>();
  useEffect(() => {
    if (!enabled) return;
    const controller = new AbortController();
    fetch("/api/health", { cache: "no-store", signal: controller.signal }).then(response => response.json() as Promise<Health>).then(health => {
      const value: Diagnosis = !health.checks.database?.ok ? { state: "database", detail: health.checks.database?.detail }
        : !health.checks.configuration?.ok ? { state: "configuration", detail: health.checks.configuration?.detail } : { state: "ready" };
      setDiagnosis({ attempt, value });
    }).catch(() => { if (!controller.signal.aborted) setDiagnosis({ attempt, value: { state: "unreachable" } }); });
    return () => controller.abort();
  }, [enabled, attempt]);
  return diagnosis?.attempt === attempt ? diagnosis.value : { state: "checking" };
}

export function diagnosisText(diagnosis: Diagnosis) {
  switch (diagnosis.state) {
    case "database": return { title: "Sembrel cannot open its database", detail: `The local database reports ${diagnosis.detail ?? "a problem"}. If another Sembrel process is migrating or backing it up, wait for it to finish, then retry.` };
    case "configuration": return { title: "Configuration needs attention", detail: `${diagnosis.detail ?? "A setting is invalid"}.` };
    case "unreachable": return { title: "The Sembrel server is not responding", detail: "Check that the process started with npm run local or npm start is still running, then retry." };
    default: return null;
  }
}

/**
 * Streamed while the first workspace render reads the database. It says what is happening and, if that takes
 * longer than a moment, checks readiness so a genuine failure is reported instead of an endless spinner.
 */
export function Startup() {
  const [slow, setSlow] = useState(false);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    const timer = setTimeout(() => setSlow(true), 2_500);
    return () => clearTimeout(timer);
  }, []);
  const diagnosis = useDiagnosis(slow, attempt);
  const problem = diagnosisText(diagnosis);
  return <main className="startup" id="main" aria-busy={!problem}>
    <Logo size={32} className="startup-mark" animatedFaces />
    <h1>Opening Sembrel</h1>
    <div className="startup-status">
      {problem ? <Problem title={problem.title} onRetry={() => window.location.reload()} actions={
        <button type="button" className="text-button" onClick={() => setAttempt(value => value + 1)}>Check again</button>}>{problem.detail}</Problem>
        : <Activity quiet>{!slow ? "Reading your workspace" : diagnosis.state === "ready" ? "Database ready. Preparing the workspace" : "Checking the local database"}</Activity>}
    </div>
  </main>;
}
