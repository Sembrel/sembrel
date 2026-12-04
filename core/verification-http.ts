import { z } from "zod";
import { limitedBody } from "./github/client.ts";
import { log } from "./log.ts";
import { authenticateMcp } from "./mcp-access.ts";
import { allow } from "./rate-limit.ts";
import { withStore } from "./store.ts";
import { ensureQuota, QuotaError, record, teamOf } from "./usage.ts";
import { ingestReport, reportInput } from "./verification.ts";

const headers = { "Cache-Control": "no-store" };
const ciReport = reportInput.extend({ commit: z.string().regex(/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/i, "Supply the full Git commit SHA from CI.") });

/**
 * CI upload of test results: POST JSON { format: "junit" | "json", report, commit?, runUrl? } with a repository
 * credential that allows proposals. Results are recorded as CI evidence; they never approve a requirement.
 */
export async function handleVerificationUpload(request: Request, database?: string) {
  if (request.headers.has("origin")) return Response.json({ error: "Upload from CI, not a browser." }, { status: 403, headers });
  const access = withStore(store => authenticateMcp(store, request.headers.get("authorization")), database);
  if (!access) return Response.json({ error: "Provide a valid Sembrel bearer credential." }, { status: 401, headers });
  if (access.scope !== "propose") return Response.json({ error: "This credential is read-only. Issue one that can submit proposals." }, { status: 403, headers });
  if (!allow(`verification:${access.workspace}`, 30)) return Response.json({ error: "Too many uploads. Retry in a minute." }, { status: 429, headers });
  try {
    const body = ciReport.parse(JSON.parse((await limitedBody(request, 8 * 1024 * 1024)).toString("utf8")));
    const result = withStore(store => store.transaction(() => {
      const current = authenticateMcp(store, request.headers.get("authorization"));
      if (!current || current.scope !== "propose") return null;
      const team = teamOf(store, current.workspace);
      if (team) { ensureQuota(store, team, "agent.requests"); record(store, team, "agent.requests"); }
      return ingestReport(store, current.workspace, "ci", current.actor.replace(/^Agent via/, "CI via"), body);
    }), database);
    if (!result) return Response.json({ error: "The submit credential is no longer active." }, { status: 403, headers });
    return Response.json(result, { status: 201, headers });
  } catch (error) {
    if (error instanceof QuotaError) return Response.json({ error: error.message }, { status: 429, headers });
    if (error instanceof z.ZodError) return Response.json({ error: error.issues[0]?.message ?? "Invalid upload." }, { status: 400, headers });
    if (error instanceof SyntaxError) return Response.json({ error: "The body is not valid JSON." }, { status: 400, headers });
    if (error instanceof Error && !("code" in error)) return Response.json({ error: error.message }, { status: 400, headers });
    log("error", "verification.upload_failed", { error });
    return Response.json({ error: "Sembrel could not record the results." }, { status: 500, headers });
  }
}
