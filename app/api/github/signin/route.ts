import { NextResponse } from "next/server";
import { hostAllowed, publicOrigin } from "../../../../core/config.ts";
import { GitHub, githubAvailable, githubConfig } from "../../../../core/github/client.ts";
import { beginOAuth, flowCookie, flowLifetime } from "../../../../core/github/oauth.ts";
import { clientAddress, cookieOptions } from "../../../../core/http.ts";
import { allow } from "../../../../core/rate-limit.ts";
import { withStore } from "../../../../core/store.ts";

/** Starts "Sign in with GitHub". The result is a new Sembrel session, created in the callback. */
export async function GET(request: Request) {
  const host = request.headers.get("host");
  if (!hostAllowed(host)) return new Response("Not found", { status: 404 });
  const origin = publicOrigin() ?? `http://${host}`;
  if (!githubAvailable()) return NextResponse.redirect(`${origin}/?signin=unavailable`, 303);
  if (!allow(`signin:${clientAddress(request)}`, 20)) return new Response("Too many sign-in attempts. Wait a minute.", { status: 429 });
  const next = new URL(request.url).searchParams.get("next") ?? undefined;
  const github = new GitHub(githubConfig());
  const flow = withStore(store => beginOAuth(store, null, next));
  const response = NextResponse.redirect(github.authorizationUrl(flow.state, flow.verifier), 303);
  response.headers.set("Cache-Control", "no-store");
  response.cookies.set(flowCookie, flow.cookie, cookieOptions(flowLifetime));
  return response;
}
