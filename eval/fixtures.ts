/**
 * Representative repositories for retrieval evaluation. Each has realistic structure (routes, services, data models,
 * tests, docs) and a few human-authored requirements, as a team would record them after import. Tasks were written
 * before tuning and name the files a careful engineer would need to read.
 */
export interface Intent { kind: "requirement" | "decision"; name: string; expected: string; /** Repository paths whose entities implement this intent. */ implementedBy: string[] }
export interface EvalTask { task: string; files: string[]; intent: string[] }
export interface Fixture { name: string; files: Record<string, string>; intent: Intent[]; tasks: EvalTask[] }

export const shopfront: Fixture = {
  name: "shopfront (Express + Prisma API)",
  files: {
    "package.json": `{"name":"shopfront","dependencies":{"express":"4","@prisma/client":"6","stripe":"17"}}`,
    "README.md": "# Shopfront\n\nOrder, payment and refund API for a small online store.\n",
    "prisma/schema.prisma": "model Order {\n  id String @id\n  total Int\n  tax Int\n  status String\n  customerId String\n}\nmodel Refund {\n  id String @id\n  orderId String\n  amount Int\n  approvedBy String\n}\nmodel Customer {\n  id String @id\n  email String @unique\n  role String\n}\n",
    "src/server.ts": `import express from "express";\nimport { orders } from "./routes/orders";\nimport { refunds } from "./routes/refunds";\nimport { auth } from "./middleware/auth";\nexport const app = express();\napp.use(auth);\napp.use("/orders", orders);\napp.use("/refunds", refunds);\n`,
    "src/middleware/auth.ts": `import { verifySession } from "../services/sessions";\nexport function auth(req, res, next) {\n  const session = verifySession(req.headers.authorization);\n  if (!session) return res.status(401).json({ error: "unauthorized" });\n  req.user = session.user;\n  next();\n}\nexport function requireAdmin(req, res, next) {\n  if (req.user.role !== "admin") return res.status(403).json({ error: "forbidden" });\n  next();\n}\n`,
    "src/services/sessions.ts": `export function verifySession(header: string | undefined) {\n  if (!header?.startsWith("Bearer ")) return null;\n  return decodeToken(header.slice(7));\n}\nexport function decodeToken(token: string) { return token ? { user: { id: token, role: "customer" } } : null; }\n`,
    "src/routes/orders.ts": `import { Router } from "express";\nimport { createOrder, listOrders } from "../services/orders";\nexport const orders = Router();\norders.get("/", async (req, res) => res.json(await listOrders(req.user.id)));\norders.post("/", async (req, res) => res.status(201).json(await createOrder(req.user.id, req.body.items)));\n`,
    "src/services/orders.ts": `import { db } from "../db";\nimport { calculateTax } from "./tax";\nexport async function createOrder(customerId: string, items: { price: number; quantity: number }[]) {\n  const subtotal = items.reduce((sum, item) => sum + item.price * item.quantity, 0);\n  const tax = calculateTax(subtotal);\n  return db.order.create({ data: { customerId, total: subtotal + tax, tax, status: "pending" } });\n}\nexport function listOrders(customerId: string) { return db.order.findMany({ where: { customerId } }); }\n`,
    "src/services/tax.ts": `export const TAX_RATE = 0.0825;\nexport function calculateTax(subtotal: number) { return Math.round(subtotal * TAX_RATE); }\n`,
    "src/routes/refunds.ts": `import { Router } from "express";\nimport { requireAdmin } from "../middleware/auth";\nimport { issueRefund } from "../services/refunds";\nexport const refunds = Router();\nrefunds.post("/", requireAdmin, async (req, res) => res.status(201).json(await issueRefund(req.body.orderId, req.body.amount, req.user.id)));\n`,
    "src/services/refunds.ts": `import { db } from "../db";\nimport { refundPayment } from "./payments";\nexport async function issueRefund(orderId: string, amount: number, approvedBy: string) {\n  const order = await db.order.findUnique({ where: { id: orderId } });\n  if (!order || amount > order.total) throw new Error("Refund exceeds order total");\n  await refundPayment(orderId, amount);\n  return db.refund.create({ data: { orderId, amount, approvedBy } });\n}\n`,
    "src/services/payments.ts": `import Stripe from "stripe";\nconst stripe = new Stripe(process.env.STRIPE_KEY ?? "");\nexport async function chargeOrder(orderId: string, amount: number) { return stripe.paymentIntents.create({ amount, currency: "usd", metadata: { orderId } }); }\nexport async function refundPayment(orderId: string, amount: number) { return stripe.refunds.create({ amount, metadata: { orderId } }); }\n`,
    "src/db.ts": `import { PrismaClient } from "@prisma/client";\nexport const db = new PrismaClient();\n`,
    "tests/refunds.test.ts": `import { issueRefund } from "../src/services/refunds";\ntest("rejects refunds above the order total", async () => { await expect(issueRefund("o1", 10_000, "admin")).rejects.toThrow(); });\n`,
    "tests/tax.test.ts": `import { calculateTax } from "../src/services/tax";\ntest("rounds tax to cents", () => { expect(calculateTax(1000)).toBe(83); });\n`,
    "docs/decisions/002-stripe.md": "# Use Stripe for payments\n\nWe chose Stripe because it handles refunds and card storage; we never store card numbers.\n",
  },
  intent: [
    { kind: "requirement", name: "Only administrators can issue refunds", expected: "POST /refunds returns 403 unless the caller has the admin role.", implementedBy: ["src/routes/refunds.ts", "src/middleware/auth.ts"] },
    { kind: "requirement", name: "Refunds cannot exceed the order total", expected: "issueRefund rejects an amount above the order's total.", implementedBy: ["src/services/refunds.ts"] },
    { kind: "requirement", name: "Order totals include sales tax", expected: "An order's total is subtotal plus tax at the configured rate, rounded to cents.", implementedBy: ["src/services/orders.ts", "src/services/tax.ts"] },
  ],
  tasks: [
    { task: "Allow support agents (not only admins) to issue partial refunds", files: ["src/routes/refunds.ts", "src/middleware/auth.ts", "src/services/refunds.ts"],
      intent: ["Only administrators can issue refunds", "Refunds cannot exceed the order total"] },
    { task: "Change the sales tax rate and rounding for orders", files: ["src/services/tax.ts", "src/services/orders.ts"], intent: ["Order totals include sales tax"] },
    { task: "Return 401 with a clearer message when the bearer session token is invalid", files: ["src/middleware/auth.ts", "src/services/sessions.ts"], intent: [] },
    { task: "Switch payment provider for charging orders", files: ["src/services/payments.ts", "docs/decisions/002-stripe.md"], intent: [] },
  ],
};

export const taskboard: Fixture = {
  name: "taskboard (Next.js App Router)",
  files: {
    "package.json": `{"name":"taskboard","dependencies":{"next":"16","react":"19","drizzle-orm":"0.44"}}`,
    "app/projects/page.tsx": `import { listProjects } from "../../lib/projects";\nexport default async function Projects() { const projects = await listProjects(); return <ul>{projects.map(p => <li key={p.id}>{p.name}</li>)}</ul>; }\n`,
    "app/projects/[id]/page.tsx": `import { getProject } from "../../../lib/projects";\nimport { listTasks } from "../../../lib/tasks";\nexport default async function Project({ params }) { const { id } = await params; const project = await getProject(id); const tasks = await listTasks(id); return <main>{project.name}{tasks.length}</main>; }\n`,
    "app/api/projects/[id]/tasks/route.ts": `import { createTask } from "../../../../../lib/tasks";\nimport { requireRole } from "../../../../../lib/permissions";\nexport async function POST(request: Request, { params }) {\n  const { id } = await params;\n  const member = await requireRole(request, id, "editor");\n  if (!member) return Response.json({ error: "forbidden" }, { status: 403 });\n  return Response.json(await createTask(id, await request.json()), { status: 201 });\n}\n`,
    "app/api/projects/[id]/members/route.ts": `import { inviteMember } from "../../../../../lib/members";\nimport { requireRole } from "../../../../../lib/permissions";\nexport async function POST(request: Request, { params }) {\n  const { id } = await params;\n  if (!(await requireRole(request, id, "owner"))) return Response.json({ error: "forbidden" }, { status: 403 });\n  const { email, role } = await request.json();\n  return Response.json(await inviteMember(id, email, role), { status: 201 });\n}\n`,
    "lib/projects.ts": `import { db } from "./db";\nexport function listProjects() { return db.query.projects.findMany(); }\nexport function getProject(id: string) { return db.query.projects.findFirst({ where: (p, { eq }) => eq(p.id, id) }); }\nexport function archiveProject(id: string) { return db.update(projects).set({ archived: true }); }\n`,
    "lib/tasks.ts": `import { db } from "./db";\nexport function listTasks(projectId: string) { return db.query.tasks.findMany({ where: (t, { eq }) => eq(t.projectId, projectId) }); }\nexport function createTask(projectId: string, input: { title: string; assignee?: string }) {\n  if (!input.title?.trim()) throw new Error("title required");\n  return db.insert(tasks).values({ projectId, title: input.title, assignee: input.assignee ?? null, done: false });\n}\nexport function completeTask(id: string) { return db.update(tasks).set({ done: true }); }\n`,
    "lib/permissions.ts": `import { getSession } from "./session";\nimport { roleFor } from "./members";\nconst rank = { viewer: 0, editor: 1, owner: 2 };\nexport async function requireRole(request: Request, projectId: string, minimum: keyof typeof rank) {\n  const session = await getSession(request);\n  if (!session) return null;\n  const role = await roleFor(projectId, session.userId);\n  return role && rank[role] >= rank[minimum] ? { userId: session.userId, role } : null;\n}\n`,
    "lib/members.ts": `import { db } from "./db";\nimport { sendEmail } from "./email";\nexport async function inviteMember(projectId: string, email: string, role: string) {\n  if (!["viewer", "editor"].includes(role)) throw new Error("owners cannot be invited");\n  await sendEmail(email, "You were invited to a project");\n  return db.insert(invitations).values({ projectId, email, role });\n}\nexport async function roleFor(projectId: string, userId: string) { return (await db.query.members.findFirst())?.role; }\n`,
    "lib/session.ts": `export async function getSession(request: Request) { const cookie = request.headers.get("cookie"); return cookie ? { userId: cookie } : null; }\n`,
    "lib/email.ts": `export async function sendEmail(to: string, subject: string) { return fetch("https://mail.example/send", { method: "POST", body: JSON.stringify({ to, subject }) }); }\n`,
    "lib/db.ts": `import { drizzle } from "drizzle-orm/node-postgres";\nexport const db = drizzle(process.env.DATABASE_URL);\n`,
    "lib/schema.sql": "CREATE TABLE projects (id text primary key, name text, archived boolean);\nCREATE TABLE tasks (id text primary key, project_id text, title text, assignee text, done boolean);\nCREATE TABLE members (project_id text, user_id text, role text);\nCREATE TABLE invitations (project_id text, email text, role text);\n",
    "tests/permissions.test.ts": `import { requireRole } from "../lib/permissions";\ntest("viewers cannot create tasks", async () => { expect(await requireRole(new Request("http://x"), "p", "editor")).toBeNull(); });\n`,
    "tests/tasks.test.ts": `import { createTask } from "../lib/tasks";\ntest("requires a title", () => { expect(() => createTask("p", { title: " " })).toThrow(); });\n`,
  },
  intent: [
    { kind: "requirement", name: "Only editors and owners can create tasks", expected: "Creating a task returns 403 for viewers.", implementedBy: ["app/api/projects/[id]/tasks/route.ts", "lib/permissions.ts"] },
    { kind: "requirement", name: "Invitations cannot grant the owner role", expected: "inviteMember rejects role owner.", implementedBy: ["lib/members.ts"] },
    { kind: "decision", name: "Project roles are viewer, editor, owner", expected: "Three ordered roles keep permission checks a single comparison.", implementedBy: ["lib/permissions.ts"] },
  ],
  tasks: [
    { task: "Let viewers comment on tasks without being able to create them", files: ["lib/permissions.ts", "app/api/projects/[id]/tasks/route.ts"],
      intent: ["Only editors and owners can create tasks", "Project roles are viewer, editor, owner"] },
    { task: "Allow inviting someone as a project owner", files: ["lib/members.ts", "app/api/projects/[id]/members/route.ts"], intent: ["Invitations cannot grant the owner role"] },
    { task: "Add a due date to tasks", files: ["lib/tasks.ts", "lib/schema.sql"], intent: [] },
    { task: "Send invitation emails through a queue instead of inline", files: ["lib/email.ts", "lib/members.ts"], intent: ["Invitations cannot grant the owner role"] },
  ],
};

export const ledger: Fixture = {
  name: "ledger (TypeScript library and CLI)",
  files: {
    "package.json": `{"name":"ledger","bin":{"ledger":"bin/ledger.js"}}`,
    "README.md": "# ledger\n\nParse bank exports, reconcile them against a journal, and export CSV.\n",
    "bin/ledger.js": `import { parseStatement } from "../src/parse.js";\nimport { reconcile } from "../src/reconcile.js";\nimport { toCsv } from "../src/export.js";\nexport function main(argv) { const rows = parseStatement(argv[0]); return toCsv(reconcile(rows, [])); }\n`,
    "src/parse.ts": `import { toMinorUnits } from "./money";\nexport interface Row { date: string; description: string; amount: number }\nexport function parseStatement(text: string): Row[] {\n  return text.split("\\n").filter(Boolean).map(line => { const [date, description, amount] = line.split(","); return { date, description, amount: toMinorUnits(amount) }; });\n}\n`,
    "src/money.ts": `export function toMinorUnits(value: string) { return Math.round(Number(value) * 100); }\nexport function formatAmount(minor: number, currency = "USD") { return new Intl.NumberFormat("en-US", { style: "currency", currency }).format(minor / 100); }\n`,
    "src/reconcile.ts": `import type { Row } from "./parse";\nexport interface Match { row: Row; entry: string | null }\nexport function reconcile(rows: Row[], journal: { id: string; amount: number; date: string }[]): Match[] {\n  return rows.map(row => ({ row, entry: journal.find(entry => entry.amount === row.amount && entry.date === row.date)?.id ?? null }));\n}\n`,
    "src/export.ts": `import type { Match } from "./reconcile";\nimport { formatAmount } from "./money";\nexport function toCsv(matches: Match[]) { return ["date,description,amount,matched", ...matches.map(m => [m.row.date, JSON.stringify(m.row.description), formatAmount(m.row.amount), m.entry ?? ""].join(","))].join("\\n"); }\n`,
    "test/money.test.ts": `import { toMinorUnits } from "../src/money";\ntest("avoids float drift", () => { expect(toMinorUnits("0.1")).toBe(10); });\n`,
    "test/reconcile.test.ts": `import { reconcile } from "../src/reconcile";\ntest("matches on amount and date", () => { expect(reconcile([{ date: "d", description: "x", amount: 5 }], [{ id: "j", amount: 5, date: "d" }])[0].entry).toBe("j"); });\n`,
    "docs/adr/001-integer-money.md": "# Store money as integer minor units\n\nFloating point caused reconciliation mismatches; all amounts are integer cents.\n",
  },
  intent: [
    { kind: "requirement", name: "Amounts are stored as integer minor units", expected: "Parsed amounts are integer cents; no floating point arithmetic on money.", implementedBy: ["src/money.ts", "src/parse.ts"] },
    { kind: "requirement", name: "Reconciliation matches on amount and date", expected: "A statement row matches a journal entry only when amount and date are equal.", implementedBy: ["src/reconcile.ts"] },
  ],
  tasks: [
    { task: "Allow reconciliation to match entries within two days of the statement date", files: ["src/reconcile.ts", "test/reconcile.test.ts"],
      intent: ["Reconciliation matches on amount and date"] },
    { task: "Support currencies with three decimal places when parsing amounts", files: ["src/money.ts", "src/parse.ts", "docs/adr/001-integer-money.md"],
      intent: ["Amounts are stored as integer minor units"] },
    { task: "Add a JSON export format alongside CSV", files: ["src/export.ts", "bin/ledger.js"], intent: [] },
  ],
};

export const fixtures = [shopfront, taskboard, ledger];

/** Tasks against Sembrel's own source, with the files its authors consider essential. Requires the intent recorded by the eval. */
export const selfTasks: EvalTask[] = [
  { task: "Handle a merged pull request webhook and queue an incremental sync", files: ["core/github/webhook.ts", "core/github/jobs.ts", "core/github/repositories.ts"], intent: [] },
  { task: "Add a new MCP tool that agents can call", files: ["core/mcp.ts"], intent: ["Agents propose, people approve"] },
  { task: "Change who can invite members to a workspace", files: ["core/accounts.ts", "app/api/workspace/route.ts"], intent: ["Workspace roles gate every request"] },
  { task: "Limit how many repositories a workspace can connect", files: ["core/usage.ts", "core/github/repositories.ts"], intent: [] },
  { task: "Improve ranking of task context results for agents", files: ["core/task-context.ts"], intent: [] },
  // Added 2026-12-03 with the semantic retrieval phase, before any ranking change was measured against them.
  { task: "Re-resolve importers when a file is deleted during a targeted refresh", files: ["core/index-engine.ts", "core/analyze.ts"], intent: [] },
  { task: "Let viewers see indexing job progress without being able to pause or cancel it", files: ["app/api/workspace/route.ts", "core/index-jobs.ts"],
    intent: ["Workspace roles gate every request"] },
  { task: "Import a ZIP archive through the streaming index engine", files: ["core/index-providers.ts", "core/index-jobs.ts"], intent: [] },
  { task: "Record when an MCP client completes its handshake for a local project", files: ["core/local-agents.ts"], intent: [] },
  { task: "Stop agents from editing approved requirements directly", files: ["core/capture.ts", "core/mcp.ts"], intent: ["Agents propose, people approve"] },
  { task: "Why is evidence for a committed project read from Git instead of the database?", files: ["core/service.ts", "core/index-engine.ts"],
    intent: ["Committed evidence stays in Git objects"] },
  { task: "Keep background indexing from blocking edits to product knowledge", files: ["core/index-engine.ts", "core/store.ts"], intent: [] },
];

/**
 * Holdout tasks against Sembrel's own source. Written before the semantic phase was implemented and never used to choose
 * weights, thresholds or models; report them separately.
 */
export const selfHoldout: EvalTask[] = [
  { task: "Retry a GitHub sync that hit the API rate limit", files: ["core/github/jobs.ts", "core/github/client.ts"], intent: [] },
  { task: "Prevent a symlink inside a live project from exposing files outside it", files: ["core/local-source.ts"], intent: [] },
  { task: "Show requirement coverage when a test only imports the implementation", files: ["core/coverage.ts"], intent: [] },
  { task: "Expire remote MCP credentials when their creator leaves the workspace", files: ["core/mcp-access.ts"], intent: [] },
  { task: "Publish a new project's index without locking out concurrent edits", files: ["core/index-engine.ts"], intent: [] },
  { task: "Change how a live folder's file changes are detected and queued", files: ["core/local-watch.ts", "core/index-jobs.ts"], intent: [] },
];
export const selfIntent: Intent[] = [
  { kind: "requirement", name: "Agents propose, people approve", expected: "MCP submissions are queued for review and never change approved intent directly.", implementedBy: ["core/mcp.ts", "core/capture.ts"] },
  { kind: "decision", name: "Committed evidence stays in Git objects", expected: "Indexes of a commit cite blob IDs and read excerpts from the repository; only live and archive content is copied into SQLite.", implementedBy: ["core/index-engine.ts", "core/service.ts"] },
  { kind: "requirement", name: "Workspace roles gate every request", expected: "Every workspace and repository action checks the caller's membership role.", implementedBy: ["core/accounts.ts", "app/api/workspace/route.ts"] },
];
