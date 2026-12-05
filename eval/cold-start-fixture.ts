import ts from "typescript";

/**
 * Harborline: a marina berth-booking service written for this benchmark. It has never been published, so nothing about
 * it can be recalled from elsewhere; every answer has to come from the supplied files. It deliberately contains a
 * misleading name (`applyDiscount` adds a surcharge), a stale comment and README claim about refunds that the code does
 * not implement, run-time dispatch in the job worker, and an interface with two implementations.
 */
const source: Record<string, string> = {
  "package.json": JSON.stringify({ name: "harborline", private: true, type: "module", scripts: { start: "node src/server.ts", test: "node --test" } }, null, 2),
  "src/db.ts": `import { DatabaseSync } from "node:sqlite";
import { settings } from "./config.ts";

const connection = new DatabaseSync(settings.databasePath);

// Thin wrapper so the rest of the code never touches the driver directly.
export const db = {
  run(sql: string, ...values: (string | number | null)[]) {
    return connection.prepare(sql).run(...values);
  },
  all(sql: string, ...values: (string | number | null)[]) {
    return connection.prepare(sql).all(...values) as Record<string, unknown>[];
  },
};

/** Runs work atomically: commits when it returns, rolls back when it throws. */
export function transaction<T>(work: () => T): T {
  connection.exec("BEGIN");
  try {
    const result = work();
    connection.exec("COMMIT");
    return result;
  } catch (error) {
    connection.exec("ROLLBACK");
    throw error;
  }
}
`,
  "src/config.ts": `// Deployment settings come from the environment; defaults are for local development only.
export const settings = {
  databasePath: process.env.HARBOR_DB ?? "harbor.db",
  webhookUrl: process.env.HARBOR_WEBHOOK ?? "",
  sessionMinutes: Number(process.env.HARBOR_SESSION_MINUTES ?? 30),
  port: Number(process.env.PORT ?? 8080),
};
`,
  "src/errors.ts": `export class AuthError extends Error {
  status = 401;
}
export class ForbiddenError extends Error {
  status = 403;
}
export class ValidationError extends Error {
  status = 422;
}
export class ConflictError extends Error {
  status = 409;
}
`,
  "src/http/router.ts": `import type { IncomingMessage } from "node:http";
import { AuthError, ConflictError, ForbiddenError, ValidationError } from "../errors.ts";

export interface Context {
  request: IncomingMessage;
  params: Record<string, string>;
  body: Record<string, unknown>;
  session?: { id: string; userId: string; role: string };
}
export type Handler = (context: Context) => unknown | Promise<unknown>;

const routes = new Map<string, Handler[]>();

export function route(method: string, path: string, ...handlers: Handler[]) {
  routes.set(method + " " + path, handlers);
}

// Runs each handler in registration order and turns known errors into status codes.
export async function dispatch(method: string, path: string, context: Context) {
  const handlers = routes.get(method + " " + path);
  if (!handlers) return { status: 404, body: { error: "Not found" } };
  try {
    let result: unknown;
    for (const handler of handlers) result = await handler(context);
    return { status: 200, body: result };
  } catch (error) {
    if (error instanceof AuthError || error instanceof ForbiddenError || error instanceof ValidationError || error instanceof ConflictError) {
      return { status: error.status, body: { error: error.message } };
    }
    return { status: 500, body: { error: "Unexpected failure" } };
  }
}
`,
  "src/auth/hashing.ts": `import { scryptSync, timingSafeEqual } from "node:crypto";

export function hashPassword(password: string, salt: string) {
  return scryptSync(password, salt, 32).toString("hex");
}

export function verifyPassword(password: string, salt: string, expected: string) {
  const actual = Buffer.from(hashPassword(password, salt), "hex");
  return timingSafeEqual(actual, Buffer.from(expected, "hex"));
}
`,
  "src/auth/sessions.ts": `import { randomUUID } from "node:crypto";
import { settings } from "../config.ts";
import { db } from "../db.ts";
import { AuthError, ForbiddenError, ValidationError } from "../errors.ts";
import type { Context } from "../http/router.ts";
import { verifyPassword } from "./hashing.ts";

const minutes = (count: number) => count * 60_000;

/** Exchanges an email and password for a session token. */
export function login(context: Context) {
  const email = String(context.body.email ?? ""), password = String(context.body.password ?? "");
  if (!email || !password) throw new ValidationError("Email and password are required");
  const user = db.all("SELECT id, salt, password_hash, role FROM users WHERE email = ?", email)[0];
  if (!user || !verifyPassword(password, String(user.salt), String(user.password_hash))) throw new AuthError("Invalid credentials");
  const id = randomUUID();
  db.run("INSERT INTO sessions (id, user_id, role, expires_at) VALUES (?, ?, ?, ?)", id, String(user.id), String(user.role), Date.now() + minutes(settings.sessionMinutes));
  return { token: id };
}

// Middleware: every protected route lists this before its handler.
export function requireSession(context: Context) {
  const token = String(context.request.headers.authorization ?? "").replace("Bearer ", "");
  const session = db.all("SELECT id, user_id, role, expires_at FROM sessions WHERE id = ?", token)[0];
  if (!session) throw new AuthError("Sign in first");
  if (Number(session.expires_at) < Date.now()) {
    db.run("DELETE FROM sessions WHERE id = ?", token);
    throw new AuthError("Session expired");
  }
  context.session = { id: String(session.id), userId: String(session.user_id), role: String(session.role) };
}

/** Extends a live session. Expired sessions are rejected by requireSession before this runs. */
export function renewSession(context: Context) {
  db.run("UPDATE sessions SET expires_at = ? WHERE id = ?", Date.now() + minutes(settings.sessionMinutes), context.session!.id);
  return { renewed: true };
}

export function requireRole(context: Context, role: string) {
  if (context.session?.role !== role) throw new ForbiddenError("Requires the " + role + " role");
}
`,
  "src/audit/log.ts": `import { db } from "../db.ts";

export class AuditLog {
  record(actor: string, action: string, subject: string) {
    db.run("INSERT INTO audit_events (actor, action, subject, at) VALUES (?, ?, ?, ?)", actor, action, subject, Date.now());
  }
}
`,
  "src/notify/notifier.ts": `import { settings } from "../config.ts";

export interface Notifier {
  send(event: string, payload: Record<string, unknown>): Promise<void>;
}

const pause = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

export class WebhookNotifier implements Notifier {
  async send(event: string, payload: Record<string, unknown>) {
    for (let attempt = 1; attempt <= 3; attempt++) {
      try {
        const response = await fetch(settings.webhookUrl, { method: "POST", body: JSON.stringify({ event, payload }) });
        if (response.ok) return;
      } catch {
        // fall through to the backoff below
      }
      await pause(attempt * 200);
    }
    throw new Error("Webhook delivery failed after 3 attempts");
  }
}

export class SilentNotifier implements Notifier {
  async send() {}
}
`,
  "src/bookings/pricing.ts": `// Refunds are processed here when a booking is cancelled.
export function applyDiscount(nightlyRate: number, nights: number, lengthMetres: number) {
  const base = nightlyRate * nights;
  return lengthMetres > 12 ? Math.round(base * 1.25) : base;
}
`,
  "src/bookings/repository.ts": `import { db } from "../db.ts";

export interface Booking {
  id: string;
  berthId: string;
  userId: string;
  fromDay: number;
  toDay: number;
  total: number;
  status: string;
}

export interface BookingRepository {
  overlapping(berthId: string, fromDay: number, toDay: number): number;
  insert(booking: Booking): void;
  find(id: string): Booking | undefined;
  markCancelled(id: string): void;
}

export class SqlBookingRepository implements BookingRepository {
  overlapping(berthId: string, fromDay: number, toDay: number) {
    return db.all("SELECT id FROM bookings WHERE berth_id = ? AND status = 'active' AND from_day < ? AND to_day > ?", berthId, toDay, fromDay).length;
  }
  insert(booking: Booking) {
    db.run("INSERT INTO bookings (id, berth_id, user_id, from_day, to_day, total, status) VALUES (?, ?, ?, ?, ?, ?, ?)",
      booking.id, booking.berthId, booking.userId, booking.fromDay, booking.toDay, booking.total, booking.status);
  }
  find(id: string) {
    return db.all("SELECT id, berth_id AS berthId, user_id AS userId, from_day AS fromDay, to_day AS toDay, total, status FROM bookings WHERE id = ?", id)[0] as Booking | undefined;
  }
  markCancelled(id: string) {
    db.run("UPDATE bookings SET status = 'cancelled' WHERE id = ?", id);
  }
}
`,
  "src/bookings/service.ts": `import { randomUUID } from "node:crypto";
import { AuditLog } from "../audit/log.ts";
import { db, transaction } from "../db.ts";
import { ConflictError, ForbiddenError, ValidationError } from "../errors.ts";
import { enqueue } from "../jobs/queue.ts";
import type { Notifier } from "../notify/notifier.ts";
import { applyDiscount } from "./pricing.ts";
import type { Booking, BookingRepository } from "./repository.ts";

export interface BookingRequest {
  berthId: string;
  fromDay: number;
  toDay: number;
}

export class BookingService {
  private repository: BookingRepository;
  private notifier: Notifier;
  private audit: AuditLog;

  constructor(repository: BookingRepository, notifier: Notifier, audit: AuditLog) {
    this.repository = repository;
    this.notifier = notifier;
    this.audit = audit;
  }

  /** Reserves a berth for a range of days. */
  async create(userId: string, request: BookingRequest): Promise<Booking> {
    if (!request.berthId) throw new ValidationError("A berth is required");
    if (request.toDay <= request.fromDay) throw new ValidationError("The stay must end after it starts");
    const berth = db.all("SELECT nightly_rate, length_metres FROM berths WHERE id = ?", request.berthId)[0];
    if (!berth) throw new ValidationError("Unknown berth");
    if (this.repository.overlapping(request.berthId, request.fromDay, request.toDay) > 0) throw new ConflictError("The berth is already booked for those days");
    const booking: Booking = { id: randomUUID(), berthId: request.berthId, userId, fromDay: request.fromDay, toDay: request.toDay,
      total: applyDiscount(Number(berth.nightly_rate), request.toDay - request.fromDay, Number(berth.length_metres)), status: "active" };
    transaction(() => {
      this.repository.insert(booking);
      this.audit.record(userId, "booking.created", booking.id);
    });
    enqueue("booking-confirmation", booking.id);
    await this.notifier.send("booking.created", { id: booking.id });
    return booking;
  }

  /** Only the member who booked, or the harbourmaster, may cancel. */
  cancel(actor: { userId: string; role: string }, bookingId: string) {
    const booking = this.repository.find(bookingId);
    if (!booking) throw new ValidationError("Unknown booking");
    if (booking.userId !== actor.userId && actor.role !== "harbourmaster") throw new ForbiddenError("Only the owner or the harbourmaster can cancel");
    if (booking.status === "cancelled") return booking;
    transaction(() => {
      this.repository.markCancelled(bookingId);
      this.audit.record(actor.userId, "booking.cancelled", bookingId);
    });
    return { ...booking, status: "cancelled" };
  }
}
`,
  "src/bookings/handlers.ts": `import { AuditLog } from "../audit/log.ts";
import type { Context } from "../http/router.ts";
import { settings } from "../config.ts";
import { SilentNotifier, WebhookNotifier } from "../notify/notifier.ts";
import { SqlBookingRepository } from "./repository.ts";
import { BookingService } from "./service.ts";

const service = new BookingService(new SqlBookingRepository(), settings.webhookUrl ? new WebhookNotifier() : new SilentNotifier(), new AuditLog());

export function createBooking(context: Context) {
  return service.create(context.session!.userId, { berthId: String(context.body.berthId ?? ""), fromDay: Number(context.body.fromDay), toDay: Number(context.body.toDay) });
}

export function cancelBooking(context: Context) {
  return service.cancel(context.session!, context.params.id);
}
`,
  "src/berths/handlers.ts": `import { requireRole } from "../auth/sessions.ts";
import { db } from "../db.ts";
import { ValidationError } from "../errors.ts";
import type { Context } from "../http/router.ts";

export function listBerths() {
  return db.all("SELECT id, name, length_metres, nightly_rate FROM berths ORDER BY name");
}

// Adding berths is reserved for the harbourmaster.
export function addBerth(context: Context) {
  requireRole(context, "harbourmaster");
  const name = String(context.body.name ?? "");
  const rate = Number(context.body.nightlyRate);
  if (!name || !(rate > 0)) throw new ValidationError("A name and a positive nightly rate are required");
  db.run("INSERT INTO berths (id, name, length_metres, nightly_rate) VALUES (?, ?, ?, ?)", name.toLowerCase(), name, Number(context.body.lengthMetres ?? 8), rate);
  return { id: name.toLowerCase() };
}
`,
  "src/jobs/queue.ts": `import { db } from "../db.ts";

export interface Job {
  id: number;
  kind: string;
  subject: string;
  attempts: number;
}

export function enqueue(kind: string, subject: string) {
  db.run("INSERT INTO jobs (kind, subject, status, attempts) VALUES (?, ?, 'queued', 0)", kind, subject);
}

/** Takes the oldest queued job and marks it running so no other worker picks it up. */
export function claim(): Job | undefined {
  const job = db.all("SELECT id, kind, subject, attempts FROM jobs WHERE status = 'queued' ORDER BY id LIMIT 1")[0] as Job | undefined;
  if (!job) return undefined;
  db.run("UPDATE jobs SET status = 'running', attempts = attempts + 1 WHERE id = ? AND status = 'queued'", job.id);
  return job;
}

export function complete(job: Job) {
  db.run("UPDATE jobs SET status = 'done' WHERE id = ?", job.id);
}

// A failed job goes back to the queue until it has been tried three times.
export function fail(job: Job) {
  if (job.attempts + 1 >= 3) {
    db.run("UPDATE jobs SET status = 'dead' WHERE id = ?", job.id);
    return;
  }
  db.run("UPDATE jobs SET status = 'queued' WHERE id = ?", job.id);
}
`,
  "src/jobs/worker.ts": `import { claim, complete, fail } from "./queue.ts";
import type { Job } from "./queue.ts";

type JobHandler = (job: Job) => Promise<void>;
const handlers: Record<string, JobHandler> = {};

export function registerJob(kind: string, handler: JobHandler) {
  handlers[kind] = handler;
}

export async function runOnce() {
  const job = claim();
  if (!job) return false;
  try {
    await handlers[job.kind](job);
    complete(job);
  } catch {
    fail(job);
  }
  return true;
}
`,
  "src/server.ts": `import { createServer } from "node:http";
import { login, renewSession, requireSession } from "./auth/sessions.ts";
import { addBerth, listBerths } from "./berths/handlers.ts";
import { cancelBooking, createBooking } from "./bookings/handlers.ts";
import { settings } from "./config.ts";
import { dispatch, route } from "./http/router.ts";
import { registerJob, runOnce } from "./jobs/worker.ts";

route("POST", "/login", login);
route("POST", "/session/renew", requireSession, renewSession);
route("GET", "/berths", listBerths);
route("POST", "/berths", requireSession, addBerth);
route("POST", "/bookings", requireSession, createBooking);
route("POST", "/bookings/:id/cancel", requireSession, cancelBooking);

registerJob("booking-confirmation", async () => {});
setInterval(runOnce, 5_000);

createServer(async (request, response) => {
  const result = await dispatch(request.method ?? "GET", request.url ?? "/", { request, params: {}, body: {} });
  response.statusCode = result.status;
  response.end(JSON.stringify(result.body));
}).listen(settings.port);
`,
};

const tests: Record<string, string> = {
  "tests/bookings.test.ts": `import assert from "node:assert/strict";
import test from "node:test";
import { AuditLog } from "../src/audit/log.ts";
import { SqlBookingRepository } from "../src/bookings/repository.ts";
import { BookingService } from "../src/bookings/service.ts";
import { SilentNotifier } from "../src/notify/notifier.ts";

const service = new BookingService(new SqlBookingRepository(), new SilentNotifier(), new AuditLog());

test("rejects a stay that ends before it starts", async () => {
  await assert.rejects(service.create("u1", { berthId: "a1", fromDay: 5, toDay: 5 }), /end after it starts/);
});

test("rejects an overlapping booking", async () => {
  await service.create("u1", { berthId: "a1", fromDay: 1, toDay: 4 });
  await assert.rejects(service.create("u2", { berthId: "a1", fromDay: 3, toDay: 6 }), /already booked/);
});

test("only the owner or harbourmaster can cancel", async () => {
  const booking = await service.create("u1", { berthId: "a2", fromDay: 1, toDay: 2 });
  assert.throws(() => service.cancel({ userId: "u2", role: "member" }, booking.id), /owner or the harbourmaster/);
  assert.equal(service.cancel({ userId: "u9", role: "harbourmaster" }, booking.id).status, "cancelled");
});
`,
  "tests/queue.test.ts": `import assert from "node:assert/strict";
import test from "node:test";
import { claim, enqueue, fail } from "../src/jobs/queue.ts";

test("a job is retried until its third attempt", () => {
  enqueue("booking-confirmation", "b1");
  const job = claim()!;
  fail(job);
  assert.equal(claim()?.id, job.id);
});
`,
};

const docs: Record<string, string> = {
  "README.md": `# Harborline

Berth booking for small marinas. Members sign in, browse berths and reserve them; the harbourmaster manages berths.

Cancelled bookings are refunded automatically to the original payment method.
`,
};

export type Condition = "A" | "B" | "C" | "D";
export const conditions: Record<Condition, { label: string; inputs: string[] }> = {
  A: { label: "Strict source-only", inputs: ["implementation source with comments removed", "package manifest"] },
  B: { label: "Normal source", inputs: ["implementation source with comments", "package manifest"] },
  C: { label: "Source and tests", inputs: ["implementation source with comments", "package manifest", "tests"] },
  D: { label: "Complete repository", inputs: ["implementation source with comments", "package manifest", "tests", "documentation"] },
};

function stripComments(path: string, text: string) {
  if (!path.endsWith(".ts")) return text;
  return ts.createPrinter({ removeComments: true }).printFile(ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true));
}

/** Files for one input condition. `unguardedRenew` is the counterfactual: the renew route loses its session middleware. */
export function harborline(condition: Condition, options: { unguardedRenew?: boolean } = {}) {
  const files = { ...source, ...(condition === "C" || condition === "D" ? tests : {}), ...(condition === "D" ? docs : {}) };
  if (options.unguardedRenew) files["src/server.ts"] = files["src/server.ts"].replace('route("POST", "/session/renew", requireSession, renewSession);', 'route("POST", "/session/renew", renewSession);');
  return condition === "A" ? Object.fromEntries(Object.entries(files).map(([path, text]) => [path, stripComments(path, text)])) : files;
}

/** Ground truth established by reading the fixture, independent of any analyser output. */
export const truth = {
  routes: ["POST /login", "POST /session/renew", "GET /berths", "POST /berths", "POST /bookings", "POST /bookings/:id/cancel"],
  /** Calls that follow a declaration, import or declared type to exactly one target. */
  calls: [
    ["src/auth/sessions.ts#login", "src/auth/hashing.ts#verifyPassword"],
    ["src/auth/hashing.ts#verifyPassword", "src/auth/hashing.ts#hashPassword"],
    ["src/bookings/handlers.ts#createBooking", "src/bookings/service.ts#BookingService.create"],
    ["src/bookings/handlers.ts#cancelBooking", "src/bookings/service.ts#BookingService.cancel"],
    ["src/bookings/service.ts#BookingService.create", "src/bookings/repository.ts#SqlBookingRepository.overlapping"],
    ["src/bookings/service.ts#BookingService.create", "src/bookings/repository.ts#SqlBookingRepository.insert"],
    ["src/bookings/service.ts#BookingService.create", "src/audit/log.ts#AuditLog.record"],
    ["src/bookings/service.ts#BookingService.create", "src/bookings/pricing.ts#applyDiscount"],
    ["src/bookings/service.ts#BookingService.create", "src/db.ts#transaction"],
    ["src/bookings/service.ts#BookingService.create", "src/jobs/queue.ts#enqueue"],
    ["src/bookings/service.ts#BookingService.cancel", "src/bookings/repository.ts#SqlBookingRepository.find"],
    ["src/bookings/service.ts#BookingService.cancel", "src/bookings/repository.ts#SqlBookingRepository.markCancelled"],
    ["src/bookings/service.ts#BookingService.cancel", "src/audit/log.ts#AuditLog.record"],
    ["src/berths/handlers.ts#addBerth", "src/auth/sessions.ts#requireRole"],
    ["src/jobs/worker.ts#runOnce", "src/jobs/queue.ts#claim"],
    ["src/jobs/worker.ts#runOnce", "src/jobs/queue.ts#complete"],
    ["src/jobs/worker.ts#runOnce", "src/jobs/queue.ts#fail"],
  ] as [string, string][],
  /** Decided at run time; an analyser must not claim a single target. */
  dynamicCalls: [["src/bookings/service.ts#BookingService.create", "send"], ["src/jobs/worker.ts#runOnce", "handlers"]] as [string, string][],
  /** Tables each route can write. requireSession deletes an expired session, so every protected route can write sessions. */
  writes: { "POST /login": ["sessions"], "POST /session/renew": ["sessions"], "POST /berths": ["sessions", "berths"], "POST /bookings": ["sessions", "bookings", "audit_events", "jobs"],
    "POST /bookings/:id/cancel": ["sessions", "bookings", "audit_events"] } as Record<string, string[]>,
  /** Routes with a credential, session, role or ownership check before their first write. Login verifies credentials. */
  guardedRoutes: ["POST /login", "POST /session/renew", "POST /berths", "POST /bookings", "POST /bookings/:id/cancel"],
  features: ["session", "berth", "booking"],
  /** Implemented behaviour with no route of its own; recall here is expected to be partial. */
  backgroundFeatures: ["job"],
  absentFeatures: ["refund", "payment", "invoice", "password reset"],
  retry: ["src/notify/notifier.ts#WebhookNotifier.send"],
  transactions: ["src/db.ts#transaction"],
  testAssociations: [["src/bookings/service.ts#BookingService.cancel", "only the owner or harbourmaster can cancel"], ["src/jobs/queue.ts#fail", "a job is retried until its third attempt"]] as [string, string][],
  /** Depends on environment values the analyser cannot see. */
  runtimeUnknowns: ["which Notifier implementation is constructed", "session lifetime in minutes"],
};
