import { useEffect, useState } from "react";
import { request } from "./request.ts";

export function useViewDetails<T>(workspace: string, view: "coverage" | "maintenance", revision: number, enabled = true) {
  const [result, setResult] = useState<T>();
  const [error, setError] = useState("");
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    if (!enabled) return;
    const controller = new AbortController();
    void request<T>({ action: "view-details", workspace, view }, controller.signal).then(data => {
      if (!controller.signal.aborted) { setResult(data); setError(""); }
    }).catch(failure => {
      if (!controller.signal.aborted) setError(String(failure.message));
    });
    return () => controller.abort();
  }, [workspace, view, revision, attempt, enabled]);
  return { result, error, retry: () => { setError(""); setAttempt(value => value + 1); } };
}

export function ViewDetailsStatus({ report, label }: { report: { result?: unknown; error: string; retry: () => void }; label: string }) {
  if (report.error) return <div className="route-loading" role="alert">{report.error}<button className="button" onClick={report.retry}>Retry</button></div>;
  return report.result ? null : <div className="route-loading" role="status"><span className="spinner" /> {label}</div>;
}
