import { useEffect, useState } from "react";
import type { ReactNode } from "react";
import { request } from "./request.ts";
import { Problem, Skeleton } from "./loading-ui.tsx";

/**
 * Loads a view's expensive details after its shell. A newer revision keeps the previous result on screen and reports
 * `refreshing` until the replacement arrives; responses for a superseded revision or repository are dropped.
 */
export function useViewDetails<T>(workspace: string, view: "coverage" | "maintenance", revision: number, enabled = true) {
  const key = `${workspace}:${view}:${revision}`;
  const [answer, setAnswer] = useState<{ key: string; workspace: string; result?: T; error?: string }>();
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    if (!enabled) return;
    const controller = new AbortController();
    void request<T>({ action: "view-details", workspace, view }, controller.signal).then(data => {
      if (!controller.signal.aborted) setAnswer({ key, workspace, result: data });
    }).catch(failure => {
      if (!controller.signal.aborted) setAnswer(previous => ({ key, workspace, result: previous?.workspace === workspace ? previous.result : undefined,
        error: String(failure.message) }));
    });
    return () => controller.abort();
  }, [workspace, view, revision, attempt, enabled, key]);
  // Never show another repository's result, even for a moment.
  const own = answer?.workspace === workspace ? answer : undefined;
  return { result: own?.result, error: own?.key === key ? own.error ?? "" : "", refreshing: Boolean(enabled && own?.result && own.key !== key),
    retry: () => { setAnswer(previous => previous && { ...previous, error: undefined, key: "" }); setAttempt(value => value + 1); } };
}

export function ViewDetailsStatus({ report, label, skeleton }: {
  report: { result?: unknown; error: string; retry: () => void }; label: string; skeleton?: ReactNode;
}) {
  if (report.error) return <Problem title={report.result ? "Could not refresh these results" : "Could not load these results"} onRetry={report.retry}>
    {report.error}{report.result ? " The previous results are still shown." : ""}</Problem>;
  if (report.result) return null;
  return <Skeleton label={label}>{skeleton ?? <p className="activity"><span className="spinner" aria-hidden="true" />{label}</p>}</Skeleton>;
}
