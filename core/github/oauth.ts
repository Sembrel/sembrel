import { createCipheriv, createDecipheriv, createHash, createHmac, randomBytes } from "node:crypto";
import { z } from "zod";
import { serverSecret } from "../config.ts";
import type { Store } from "../store.ts";

export const flowCookie = "sema_github_flow";
export const identityCookie = "sema_github_identity";
export const flowLifetime = 600;
/** Marks a flow that signs a visitor in, rather than one that authorizes repository selection for a session. */
export const signInFlow = "sign-in";
const nonce = z.string().regex(/^[A-Za-z0-9_-]{43}$/);
const flowSchema = z.object({ state: nonce, verifier: nonce, session: z.union([nonce, z.literal(signInFlow)]), expires: z.number().int(),
  next: z.string().max(200).optional() });
const identitySchema = z.object({ token: z.string().min(1).max(512), login: z.string().regex(/^[A-Za-z0-9-]{1,100}$/),
  session: nonce, expires: z.number().int() });
const now = () => Math.floor(Date.now() / 1000);
const digest = (value: string) => createHash("sha256").update(value).digest("base64url");
const key = () => createHmac("sha256", serverSecret()).update("sema-github-browser-v1").digest();

function seal(value: object, purpose: string) {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key(), iv);
  cipher.setAAD(Buffer.from(purpose));
  return Buffer.concat([iv, cipher.update(JSON.stringify(value)), cipher.final(), cipher.getAuthTag()]).toString("base64url");
}

function unseal<T extends { expires: number }>(value: string | undefined, purpose: string, schema: z.ZodType<T>) {
  if (!value || value.length > 2_048 || !/^[A-Za-z0-9_-]+$/.test(value)) return null;
  try {
    const bytes = Buffer.from(value, "base64url");
    const cipher = createDecipheriv("aes-256-gcm", key(), bytes.subarray(0, 12));
    cipher.setAAD(Buffer.from(purpose));
    cipher.setAuthTag(bytes.subarray(-16));
    const decoded = Buffer.concat([cipher.update(bytes.subarray(12, -16)), cipher.final()]).toString("utf8");
    const data = schema.parse(JSON.parse(decoded));
    return data.expires > now() ? data : null;
  } catch { return null; }
}

/** Starts GitHub authorization. A null session starts a sign-in flow; otherwise the result is bound to that session. */
export function beginOAuth(store: Store, session: string | null, next?: string) {
  const state = randomBytes(32).toString("base64url");
  const verifier = randomBytes(32).toString("base64url");
  const expires = now() + flowLifetime;
  store.transaction(() => {
    store.run("DELETE FROM github_oauth_states WHERE expires_at<=?", now());
    store.run("INSERT INTO github_oauth_states VALUES (?,?)", digest(state), expires);
  });
  const safeNext = next && /^\/(?!\/)[\w\-./?=&%]*$/.test(next) ? next.slice(0, 200) : undefined;
  return { state, verifier, cookie: seal({ state, verifier, expires, session: session ? digest(session) : signInFlow, next: safeNext }, flowCookie) };
}

export const bindingFor = (session: string) => digest(session);

export function completeOAuth(store: Store, cookie: string | undefined, state: string | null, session?: string) {
  const flow = unseal(cookie, flowCookie, flowSchema);
  if (!flow || state !== flow.state) return null;
  if (flow.session !== signInFlow && (!session || digest(session) !== flow.session)) return null;
  const result = store.run("DELETE FROM github_oauth_states WHERE digest=? AND expires_at>?", digest(state), now());
  return result.changes ? flow : null;
}

export function sealIdentity(token: string, login: string, session: string, expiresIn = 3600) {
  const lifetime = Math.min(3600, Math.floor(expiresIn));
  return { cookie: seal({ token, login, session, expires: now() + lifetime }, identityCookie), lifetime };
}

export function githubIdentity(cookie: string | undefined, session: string | undefined) {
  if (!session) return null;
  const identity = unseal(cookie, identityCookie, identitySchema);
  return identity?.session === digest(session) ? identity : null;
}
