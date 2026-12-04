import { setting } from "./env.ts";
import { installationKey } from "./auth.ts";
import { isAbsolute } from "node:path";

export type Mode = "local" | "hosted";

const loopback = new Set(["127.0.0.1", "localhost", "[::1]"]);

export function mode(): Mode {
  return setting("MODE") === "hosted" ? "hosted" : "local";
}

/** The public origin of a hosted deployment, e.g. https://your-host.example. Loopback HTTP is accepted for testing. */
export function publicOrigin(): string | null {
  const raw = setting("PUBLIC_URL");
  if (!raw) return null;
  try {
    const url = new URL(raw);
    if (url.username || url.password || url.search || url.hash || (url.pathname !== "/" && url.pathname !== "")) return null;
    if (url.protocol === "https:" || (url.protocol === "http:" && loopback.has(url.hostname))) return url.origin;
  } catch {
    // Invalid URLs are reported by configProblems().
  }
  return null;
}

/** Secret used to seal browser cookies. Hosted deployments set it explicitly; local installs reuse the access key. */
export function serverSecret(): string {
  if (mode() === "hosted") {
    const secret = setting("SECRET") ?? "";
    if (secret.length < 32) throw new Error("SEMBREL_SECRET must have at least 32 characters in hosted mode.");
    return secret;
  }
  return installationKey();
}

export function hostAllowed(host: string | null) {
  if (!host) return false;
  if (mode() === "hosted") {
    const origin = publicOrigin();
    return Boolean(origin && new URL(origin).host === host.toLowerCase());
  }
  return /^(localhost|127\.0\.0\.1|\[::1\])(?::\d+)?$/i.test(host);
}

export function expectedOrigin(host: string) {
  return mode() === "hosted" ? publicOrigin() : `http://${host}`;
}

export function secureCookies() {
  return publicOrigin()?.startsWith("https://") ?? false;
}

export function trustProxy() {
  return setting("TRUST_PROXY") === "1";
}

/** Human-readable configuration problems; empty when the process can start. */
export function configProblems(role: "web" | "worker" = "web") {
  const problems: string[] = [];
  const hosted = mode() === "hosted";
  const configuredMode = setting("MODE");
  if (configuredMode && !["local", "hosted"].includes(configuredMode)) problems.push("SEMBREL_MODE must be local or hosted.");
  if (hosted) {
    if (!publicOrigin()) problems.push("SEMBREL_PUBLIC_URL must be an https:// origin (http://127.0.0.1 is allowed for testing).");
    if ((setting("SECRET") ?? "").length < 32) problems.push("SEMBREL_SECRET must have at least 32 random characters.");
    const github = ["GITHUB_APP_SLUG", "GITHUB_CLIENT_ID", "GITHUB_CLIENT_SECRET", "GITHUB_PRIVATE_KEY_FILE", "GITHUB_CALLBACK_URL"];
    for (const name of github) if (!setting(name)) problems.push(`SEMBREL_${name} is required for GitHub sign-in in hosted mode.`);
    if (!isAbsolute(setting("DB") ?? "")) problems.push("SEMBREL_DB must be an absolute path on persistent storage.");
    if (!trustProxy()) problems.push("SEMBREL_TRUST_PROXY=1 is required behind the HTTPS reverse proxy; without it every visitor shares one rate-limit bucket.");
  }
  if (role === "worker" && !setting("GITHUB_CLIENT_ID")) problems.push("The worker needs the SEMBREL_GITHUB_* App settings.");
  const webhook = setting("GITHUB_WEBHOOK_SECRET");
  if ((hosted || webhook !== undefined) && (webhook ?? "").length < 24) problems.push("SEMBREL_GITHUB_WEBHOOK_SECRET must have at least 24 characters.");
  const hops = setting("TRUSTED_PROXY_HOPS");
  if (hops !== undefined && !/^[1-5]$/.test(hops)) problems.push("SEMBREL_TRUSTED_PROXY_HOPS must be an integer from 1 to 5.");
  const limits = new Set(Object.keys(process.env).filter(key => /^(?:SEMBREL|SEMA)_LIMIT_/.test(key))
    .map(key => key.slice(key.indexOf("_") + 1)));
  for (const name of limits) {
    if (!/^\d+$/.test(setting(name) ?? "")) problems.push(`SEMBREL_${name} must be a non-negative integer.`);
  }
  return problems;
}
