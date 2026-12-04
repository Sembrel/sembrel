import { audit, authorizeRepository, authorizeTeam, sessionUser } from "../../../core/accounts.ts";
import { hostAllowed } from "../../../core/config.ts";
import { errorResponse, failure, sessionToken } from "../../../core/http.ts";
import { exportAccount, exportTeam } from "../../../core/portable.ts";
import { withStore } from "../../../core/store.ts";

/** Downloads a JSON export of a workspace, one repository, or the signed-in account. */
export function GET(request: Request) {
  if (!hostAllowed(request.headers.get("host"))) return new Response("Not found", { status: 404 });
  // Downloads are navigations, so require same-origin fetch metadata when the browser provides it.
  const site = request.headers.get("sec-fetch-site");
  if (site && !["same-origin", "none"].includes(site)) return failure("Start exports from Sembrel.", 403);
  try {
    const url = new URL(request.url);
    const { body, name } = withStore(store => {
      const principal = sessionUser(store, sessionToken(request));
      if (!principal) throw Object.assign(new Error("Sign in first."), { status: 401 });
      const team = url.searchParams.get("team");
      const repository = url.searchParams.get("repository");
      if (url.searchParams.get("scope") === "account") {
        audit(store, null, principal.login, "account.exported", principal.id);
        return { body: exportAccount(store, principal), name: `sembrel-account-${principal.login}` };
      }
      if (repository) {
        const { team: owner } = authorizeRepository(store, principal, repository, "member");
        audit(store, owner, principal.login, "repository.exported", repository);
        return { body: exportTeam(store, owner, repository), name: `sembrel-repository-${repository.slice(0, 8)}` };
      }
      if (!team) throw new Error("Choose a workspace to export.");
      authorizeTeam(store, principal, team, "member");
      audit(store, team, principal.login, "workspace.exported", team);
      return { body: exportTeam(store, team), name: `sembrel-workspace-${team.slice(0, 8)}` };
    });
    return new Response(JSON.stringify(body, null, 1), { headers: {
      "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store",
      "Content-Disposition": `attachment; filename="${name}-${new Date().toISOString().slice(0, 10)}.json"`,
    } });
  } catch (error) {
    if ((error as { status?: number }).status === 401) return failure("Sign in first.", 401);
    return errorResponse(error, "export");
  }
}
