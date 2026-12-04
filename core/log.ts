import { setting } from "./env.ts";
type Level = "debug" | "info" | "warn" | "error";
const order: Record<Level, number> = { debug: 0, info: 1, warn: 2, error: 3 };
const secretKey = /token|secret|key|password|authorization|cookie|code/i;

function clean(value: unknown, depth = 0): unknown {
  if (value instanceof Error) return { name: value.name, message: value.message.slice(0, 500), code: (value as NodeJS.ErrnoException).code };
  if (depth > 3 || value === null || typeof value !== "object") return typeof value === "string" ? value.slice(0, 500) : value;
  if (Array.isArray(value)) return value.slice(0, 20).map(item => clean(item, depth + 1));
  return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, secretKey.test(key) ? "[redacted]" : clean(item, depth + 1)]));
}

/** Writes one JSON object per line. Fields whose names look like credentials are redacted. */
export function log(level: Level, event: string, fields: Record<string, unknown> = {}) {
  const minimum = (setting("LOG_LEVEL") as Level | undefined) ?? "info";
  if (order[level] < (order[minimum] ?? 1)) return;
  const line = JSON.stringify({ time: new Date().toISOString(), level, event, ...(clean(fields) as object) });
  if (level === "error" || level === "warn") process.stderr.write(`${line}\n`); else process.stdout.write(`${line}\n`);
}
