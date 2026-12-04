import { NextResponse } from "next/server";
import { createSession, sessionUser, signInWithGitHub } from "../../../../core/accounts.ts";
import { sessionCookie } from "../../../../core/auth.ts";
import { hostAllowed, publicOrigin } from "../../../../core/config.ts";
import { GitHub, githubConfig } from "../../../../core/github/client.ts";
import { bindingFor, completeOAuth, flowCookie, identityCookie, sealIdentity, signInFlow } from "../../../../core/github/oauth.ts";
import { clientAddress, cookie, cookieOptions, sessionCookieOptions, sessionToken } from "../../../../core/http.ts";
import { log } from "../../../../core/log.ts";
import { allow } from "../../../../core/rate-limit.ts";
import { withStore } from "../../../../core/store.ts";

export async function GET(request: Request) {
  const host = request.headers.get("host");
  if (!hostAllowed(host)) return new Response("Not found", { status: 404 });
  const origin = publicOrigin() ?? `http://${host}`;
  const redirect = (path: string) => {
    const next = NextResponse.redirect(`${origin}${path}`, 303);
    next.headers.set("Cache-Control", "no-store");
    next.headers.set("Referrer-Policy", "no-referrer");
    next.cookies.delete(flowCookie);
    return next;
  };
  if (!allow(`callback:${clientAddress(request)}`, 30)) return new Response("Too many requests.", { status: 429 });
  try {
    const github = new GitHub(githubConfig());
    if (new URL(github.config.callback).host !== host) return redirect("/?github=expired");
    const url = new URL(request.url);
    const existing = sessionToken(request);
    const flow = withStore(store => completeOAuth(store, cookie(request, flowCookie), url.searchParams.get("state"), existing));
    if (!flow) return redirect("/?github=expired");
    const code = url.searchParams.get("code");
    if (!code || !/^[A-Za-z0-9_-]{1,256}$/.test(code)) return redirect("/?github=denied");
    const token = await github.authorize(code, flow.verifier);
    const profile = await github.user(token.access_token);
    if (flow.session === signInFlow) {
      const session = withStore(store => {
        const account = signInWithGitHub(store, profile);
        return createSession(store, account.id);
      });
      const identity = sealIdentity(token.access_token, profile.login, bindingFor(session), token.expires_in);
      const next = redirect(flow.next ?? "/");
      next.cookies.set(sessionCookie, session, sessionCookieOptions());
      next.cookies.set(identityCookie, identity.cookie, cookieOptions(identity.lifetime));
      log("info", "account.signed_in", { login: profile.login });
      return next;
    }
    if (!withStore(store => sessionUser(store, existing))) return redirect("/?github=expired");
    const identity = sealIdentity(token.access_token, profile.login, flow.session, token.expires_in);
    const next = redirect("/?v=github&github=authorized");
    next.cookies.set(identityCookie, identity.cookie, cookieOptions(identity.lifetime));
    return next;
  } catch (error) {
    log("warn", "github.callback_failed", { error });
    return redirect("/?github=failed");
  }
}
