import { setting } from "./env.ts";
import { z } from "zod";
import { isIP } from "node:net";
import { AccessError } from "./accounts.ts";
import { sessionCookie, sessionLifetime } from "./auth.ts";
import { expectedOrigin, hostAllowed, secureCookies, trustProxy } from "./config.ts";
import { limitedBody } from "./github/client.ts";
import { log } from "./log.ts";
import { allow } from "./rate-limit.ts";
import { QuotaError } from "./usage.ts";

export const noStore = { "Cache-Control": "no-store" };

export function json(value: unknown, status = 200, headers: Record<string, string> = {}) {
  return Response.json(value, { status, headers: { ...noStore, ...headers } });
}

export function failure(error: string, status: number) {
  return json({ error }, status);
}

export function cookie(request: Request, name: string) {
  for (const part of (request.headers.get("cookie") ?? "").split(";")) {
    const [key, ...value] = part.trim().split("=");
    if (key === name) {
      try { return decodeURIComponent(value.join("=")); } catch { return undefined; }
    }
  }
  return undefined;
}

export function cookieOptions(maxAge: number, sameSite: "lax" | "strict" = "lax") {
  return { httpOnly: true, sameSite, path: "/", maxAge, secure: secureCookies() };
}

export const sessionCookieOptions = () => cookieOptions(sessionLifetime);

/** Appends a Set-Cookie header. A null value expires the cookie. */
export function setCookie(response: Response, name: string, value: string | null, options = cookieOptions(0)) {
  const parts = [`${name}=${value === null ? "" : encodeURIComponent(value)}`, `Path=${options.path}`,
    `Max-Age=${value === null ? 0 : options.maxAge}`, `SameSite=${options.sameSite === "strict" ? "Strict" : "Lax"}`, "HttpOnly"];
  if (options.secure) parts.push("Secure");
  response.headers.append("Set-Cookie", parts.join("; "));
  return response;
}
export const sessionToken = (request: Request) => cookie(request, sessionCookie);

/**
 * The client address used for rate limiting. Forwarding headers are only trusted behind a configured proxy, and then
 * the address is taken from the right, where each trusted proxy appends the peer it saw (SEMBREL_TRUSTED_PROXY_HOPS, default 1).
 * The leftmost entry is client-controlled.
 */
export function clientAddress(request: Request) {
  if (!trustProxy()) return "direct";
  const hops = Math.max(1, Math.min(5, Math.trunc(Number(setting("TRUSTED_PROXY_HOPS"))) || 1));
  const chain = (request.headers.get("x-forwarded-for") ?? "").split(",");
  const address = chain.at(-hops)?.trim();
  return address && isIP(address) ? address : "direct";
}

/** Rejects cross-site and wrong-host browser mutations. Returns an error response or null. */
export function guardMutation(request: Request) {
  const host = request.headers.get("host");
  if (!hostAllowed(host) || request.headers.get("origin") !== expectedOrigin(host!) ||
    request.headers.get("content-type")?.split(";")[0].trim() !== "application/json") {
    return failure("This request must come from the Sembrel application.", 403);
  }
  if (!allow(`browser:${clientAddress(request)}`, 600)) return failure("Too many requests. Wait a minute and try again.", 429);
  return null;
}

export async function readJson(request: Request, limit = 128 * 1024): Promise<unknown> {
  return JSON.parse((await limitedBody(request, limit)).toString("utf8"));
}

/** Maps expected failures to their message and hides unexpected internals behind a generic message. */
export function errorResponse(error: unknown, context: string) {
  if (error instanceof AccessError) return failure(error.message, error.status);
  if (error instanceof QuotaError) return failure(error.message, 429);
  if (error instanceof z.ZodError) return failure(error.issues[0]?.message || "Invalid request.", 400);
  if (error instanceof SyntaxError) return failure("The request body is not valid JSON.", 400);
  const internal = error instanceof Error && typeof (error as NodeJS.ErrnoException).code === "string";
  if (!(error instanceof Error) || internal) {
    log("error", "request.failed", { context, error });
    return failure("Sembrel could not complete the request. The error has been logged.", 500);
  }
  return failure(error.message || "The action could not be completed.", 400);
}
