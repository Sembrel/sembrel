import { z } from "zod";
import { audit, authorizeRepository, authorizeTeam, sessionUser } from "../../../core/accounts.ts";
import { branchName, GitHub, githubConfig, githubId } from "../../../core/github/client.ts";
import { beginOAuth, flowCookie, flowLifetime, githubIdentity, identityCookie } from "../../../core/github/oauth.ts";
import { connectRepository, connection, diagnoseConnection, jobHistory, manageConnection } from "../../../core/github/repositories.ts";
import { cookie, cookieOptions, errorResponse, failure, guardMutation, json, readJson, sessionToken, setCookie } from "../../../core/http.ts";
import { allow } from "../../../core/rate-limit.ts";
import { idInput } from "../../../core/service.ts";
import { Store, withStore } from "../../../core/store.ts";

const page = z.number().int().min(1).max(20);
const schema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("authorize") }),
  z.object({ action: z.literal("forget") }),
  z.object({ action: z.literal("installations"), page }),
  z.object({ action: z.literal("repositories"), installation: githubId, page }),
  z.object({ action: z.literal("connect"), team: idInput, installation: githubId, repository: githubId, branch: branchName }),
  z.object({ action: z.literal("status"), workspace: idInput }),
  z.object({ action: z.literal("diagnose"), workspace: idInput }),
  z.object({ action: z.literal("manage"), workspace: idInput, operation: z.enum(["pause", "sync", "resume", "delete", "branch", "disconnect"]),
    confirmation: z.string().max(240).optional() }),
]);

export async function POST(request: Request) {
  const rejected = guardMutation(request);
  if (rejected) return rejected;
  const session = sessionToken(request);
  try {
    const principal = withStore(store => sessionUser(store, session));
    if (!session || !principal) return failure("Sign in first.", 401);
    const body = schema.parse(await readJson(request, 4096));
    if (body.action === "status") {
      return json({ result: withStore(store => {
        authorizeRepository(store, principal, body.workspace, "viewer");
        return { connection: connection(store, body.workspace) ?? null, jobs: jobHistory(store, body.workspace) };
      }) });
    }
    if (body.action === "manage") {
      withStore(store => store.transaction(() => {
        const { team } = authorizeRepository(store, principal, body.workspace, ["sync", "resume"].includes(body.operation) ? "member" : "admin");
        const name = connection(store, body.workspace)?.fullName;
        manageConnection(store, body.workspace, body.operation, body.confirmation);
        if (body.operation !== "sync") audit(store, team, principal.login, `github.${body.operation}`, body.workspace, { repository: name, value: body.operation === "branch" ? body.confirmation : undefined });
      }));
      return json({ result: true });
    }
    if (body.action === "forget") {
      const response = json({ result: true });
      response.headers.append("Set-Cookie", `${identityCookie}=; Path=/; Max-Age=0`);
      response.headers.append("Set-Cookie", `${flowCookie}=; Path=/; Max-Age=0`);
      return response;
    }
    const github = new GitHub(githubConfig());
    if (body.action === "diagnose") {
      const store = new Store();
      try {
        authorizeRepository(store, principal, body.workspace, "viewer");
        if (!allow(`github-diagnose:${principal.id}`, 10)) return failure("Too many diagnostic requests. Try again in a minute.", 429);
        const result = await diagnoseConnection(github, store, body.workspace);
        authorizeRepository(store, principal, body.workspace, "viewer");
        return json({ result });
      } finally { store.close(); }
    }
    if (body.action === "authorize") {
      const flow = withStore(store => beginOAuth(store, session));
      return setCookie(json({ result: github.authorizationUrl(flow.state, flow.verifier).href }), flowCookie, flow.cookie, cookieOptions(flowLifetime));
    }
    const identity = githubIdentity(cookie(request, identityCookie), session);
    if (!identity) return failure("Authorize your GitHub account to select a repository.", 401);
    if (body.action === "installations") return json({ result: await github.installations(identity.token, body.page) });
    if (body.action === "repositories") return json({ result: await github.repositories(identity.token, body.installation, body.page) });
    withStore(store => authorizeTeam(store, principal, body.team, "admin"));
    // Selection is verified with the person's own token: the repository must be visible to them through this installation.
    const repo = await github.select(identity.token, body.installation, body.repository);
    const result = withStore(store => {
      authorizeTeam(store, principal, body.team, "admin");
      const workspace = connectRepository(store, repo, body.installation, body.branch, identity.login, body.team);
      audit(store, body.team, principal.login, "github.connected", workspace.id, { repository: repo.full_name, branch: body.branch });
      return workspace;
    });
    return json({ result }, 202);
  } catch (error) {
    return errorResponse(error, "github");
  }
}
