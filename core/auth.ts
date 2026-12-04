import { setting } from "./env.ts";
import { randomBytes, timingSafeEqual } from "node:crypto";
import { linkSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { databasePath, localDirectory } from "./store.ts";

export const sessionCookie = "sema_session";
export const sessionLifetime = 7 * 24 * 60 * 60;

export function installationKey(): string {
  const path = `${databasePath()}.key`;
  const override = setting("LOCAL_KEY")?.trim();
  if (override !== undefined) {
    if (override.length < 24 || override.length > 256) throw new Error("SEMBREL_LOCAL_KEY must have 24 to 256 characters.");
    return override;
  }
  try {
    return readFileSync(path, "utf8").trim();
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
  mkdirSync(localDirectory(), { recursive: true, mode: 0o700 });
  const key = randomBytes(32).toString("base64url");
  const temp = `${path}.${randomBytes(8).toString("hex")}`;
  writeFileSync(temp, key, { mode: 0o600, flag: "wx" });
  try {
    try { linkSync(temp, path); } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    }
  } finally {
    unlinkSync(temp);
  }
  return readFileSync(path, "utf8").trim();
}

export function equal(a: string, b: string) {
  const left = Buffer.from(a);
  const right = Buffer.from(b);
  return left.length === right.length && timingSafeEqual(left, right);
}

export function keyMatches(key: string) {
  return equal(key, installationKey());
}

export function localHost(host: string | null) {
  return Boolean(host && /^(localhost|127\.0\.0\.1|\[::1\])(?::\d+)?$/i.test(host));
}
