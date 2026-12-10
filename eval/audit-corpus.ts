import { existsSync, mkdirSync, readdirSync, readFileSync, statSync } from "node:fs";
import { createHash } from "node:crypto";
import { join, relative, resolve } from "node:path";
import { openLiveProject } from "../core/service.ts";
import { Store } from "../core/store.ts";
import { sampleFiles } from "../core/sample.ts";
import { readBlobs, snapshot } from "../core/git.ts";
import { finishIntelligence, writeProject } from "./cold-start.ts";

export const eventPluginsFiles: Record<string, string> = {
  "package.json": JSON.stringify({
    name: "event-plugins-service",
    main: "dist/index.js",
    scripts: { start: "node dist/index.js" },
    dependencies: { express: "4.21.0" },
  }, null, 2),
  "tsconfig.json": JSON.stringify({
    compilerOptions: { rootDir: "src", outDir: "dist" },
  }, null, 2),
  ".mcp.json": JSON.stringify({
    mcpServers: {
      telemetry: { type: "stdio", command: "node", args: ["mcp-telem.js"] },
      workspace: { type: "http", url: "http://127.0.0.1:9000/mcp" },
    },
  }, null, 2),
  "src/index.ts": `
    import { EventBus } from "./events/eventBus";
    import { PluginHost } from "./plugins/pluginHost";
    import { CredentialService } from "./auth/credentialService";
    import { JobRunner } from "./jobs/jobRunner";
    import { TransactionalStore } from "./storage/transactionalStore";

    export async function bootstrapApplication() {
      const bus = new EventBus();
      const store = new TransactionalStore();
      const credentials = new CredentialService(store, bus);
      const plugins = new PluginHost(bus);
      const runner = new JobRunner(bus, credentials, store);
      await plugins.activateAll();
      return { bus, store, credentials, plugins, runner };
    }

    export async function shutdownApplication(runtime: Awaited<ReturnType<typeof bootstrapApplication>>) {
      await runtime.runner.shutdown();
      await runtime.plugins.deactivateAll();
      runtime.store.close();
    }
  `,
  "src/events/eventBus.ts": `
    export type Listener<T = unknown> = (payload: T) => void;
    export class EventBus {
      private listeners = new Map<string, Set<Listener>>();
      on(event: string, listener: Listener) {
        const group = this.listeners.get(event) ?? new Set<Listener>();
        group.add(listener);
        this.listeners.set(event, group);
        return () => this.off(event, listener);
      }
      off(event: string, listener: Listener) {
        this.listeners.get(event)?.delete(listener);
      }
      emit(event: string, payload: unknown) {
        for (const listener of this.listeners.get(event) ?? []) listener(payload);
      }
    }
  `,
  "src/plugins/pluginTypes.ts": `
    export const IPluginHost = "IPluginHost";
    export interface IPluginHost {
      activatePlugin(id: string): Promise<void>;
      deactivatePlugin(id: string): Promise<void>;
    }
    export const ICredentialService = "ICredentialService";
    export interface ICredentialService {
      verifyToken(token: string): Promise<{ subject: string; expiresAt: number }>;
      refreshExpiredCredential(accountId: string): Promise<string>;
    }
    export const IStorageEngine = "IStorageEngine";
    export interface IStorageEngine {
      saveOrder(orderId: string, amount: number): void;
      restoreSession(sessionId: string): string | null;
      deleteSession(sessionId: string): void;
    }
    export interface ITransportChannel {
      send(payload: string): Promise<void>;
      close(): void;
    }
  `,
  "src/plugins/pluginHost.ts": `
    import { EventBus } from "../events/eventBus";
    import { IPluginHost } from "./pluginTypes";

    export interface PluginHandle {
      id: string;
      dispose(): Promise<void>;
    }
    export class PluginHost implements IPluginHost {
      private active = new Map<string, PluginHandle>();
      private resources = new Map<string, { release: () => void }>();
      constructor(private readonly bus: EventBus) {}

      async activateAll() {
        await this.activatePlugin("core-sync");
      }

      async activatePlugin(id: string) {
        if (!id) throw new Error("Plugin id required");
        if (this.active.has(id)) return;
        const handle = this.allocateResources(id);
        this.active.set(id, handle);
        this.bus.emit("plugin.activated", { id });
      }

      private allocateResources(id: string): PluginHandle {
        const resource = { release: () => this.resources.delete(id) };
        this.resources.set(id, resource);
        return {
          id,
          dispose: async () => {
            resource.release();
          },
        };
      }

      async deactivatePlugin(id: string) {
        const handle = this.active.get(id);
        if (!handle) return;
        try {
          await handle.dispose();
        } finally {
          this.active.delete(id);
          this.resources.get(id)?.release();
          this.bus.emit("plugin.deactivated", { id });
        }
      }

      async deactivateAll() {
        for (const id of [...this.active.keys()]) {
          await this.deactivatePlugin(id);
        }
      }
    }
  `,
  "src/auth/credentialService.ts": `
    import { EventBus } from "../events/eventBus";
    import { ICredentialService, IStorageEngine } from "../plugins/pluginTypes";

    export class ExpiredCredentialError extends Error {
      constructor(public readonly accountId: string) {
        super("Credential expired");
      }
    }

    export class CredentialService implements ICredentialService {
      private tokens = new Map<string, { subject: string; expiresAt: number }>();
      constructor(
        private readonly storage: IStorageEngine,
        private readonly bus: EventBus,
      ) {}

      async verifyToken(token: string) {
        if (!token) throw new Error("Missing token");
        const entry = this.tokens.get(token);
        if (!entry) throw new Error("Unknown credential");
        if (entry.expiresAt <= Date.now()) {
          this.bus.emit("credential.expired", { subject: entry.subject });
          throw new ExpiredCredentialError(entry.subject);
        }
        return entry;
      }

      async refreshExpiredCredential(accountId: string) {
        if (!accountId) throw new Error("Account required");
        try {
          const fresh = "tok_" + accountId + "_" + Date.now();
          this.tokens.set(fresh, { subject: accountId, expiresAt: Date.now() + 3600_000 });
          this.bus.emit("credential.refreshed", { accountId });
          return fresh;
        } catch (err) {
          this.storage.deleteSession(accountId);
          throw err;
        }
      }
    }
  `,
  "src/jobs/jobRunner.ts": `
    import { EventBus } from "../events/eventBus";
    import { ICredentialService, IStorageEngine } from "../plugins/pluginTypes";

    export class JobRunner {
      private activeJobs = new Map<string, AbortController>();
      private timers = new Set<ReturnType<typeof setTimeout>>();
      constructor(
        private readonly bus: EventBus,
        private readonly credentials: ICredentialService,
        private readonly storage: IStorageEngine,
      ) {}

      enqueueJob(jobId: string, token: string) {
        if (!jobId) throw new Error("Missing job id");
        const controller = new AbortController();
        this.activeJobs.set(jobId, controller);
        return this.runJobWithRetry(jobId, token, controller.signal);
      }

      async runJobWithRetry(jobId: string, token: string, signal: AbortSignal) {
        for (let attempt = 0; attempt < 3; attempt++) {
          if (signal.aborted) throw new Error("Job cancelled");
          try {
            await this.credentials.verifyToken(token);
            this.storage.saveOrder(jobId, attempt + 1);
            this.activeJobs.delete(jobId);
            this.bus.emit("job.completed", { jobId });
            return true;
          } catch (error) {
            if (attempt >= 2) {
              this.activeJobs.delete(jobId);
              this.bus.emit("job.failed", { jobId, error });
              throw error;
            }
            await this.backoffDelay(attempt);
          }
        }
        return false;
      }

      private backoffDelay(attempt: number) {
        return new Promise<void>(resolve => {
          const timer = setTimeout(() => {
            this.timers.delete(timer);
            resolve();
          }, (attempt + 1) * 50);
          this.timers.add(timer);
        });
      }

      cancelJob(jobId: string) {
        const controller = this.activeJobs.get(jobId);
        if (!controller) return false;
        controller.abort();
        this.activeJobs.delete(jobId);
        this.bus.emit("job.cancelled", { jobId });
        return true;
      }

      recoverFromDisconnect(channelId: string) {
        if (!channelId) return;
        this.bus.emit("transport.disconnected", { channelId });
        for (const jobId of [...this.activeJobs.keys()]) {
          this.cancelJob(jobId);
        }
      }

      async shutdown() {
        for (const timer of this.timers) clearTimeout(timer);
        this.timers.clear();
        for (const id of [...this.activeJobs.keys()]) this.cancelJob(id);
      }
    }
  `,
  "src/storage/transactionalStore.ts": `
    import { IStorageEngine } from "../plugins/pluginTypes";

    export class TransactionalStore implements IStorageEngine {
      private sessions = new Map<string, string>();
      private orders = new Map<string, number>();

      saveOrder(orderId: string, amount: number) {
        if (!orderId || amount <= 0) throw new Error("Invalid order");
        try {
          this.beginTransaction();
          this.orders.set(orderId, amount);
          this.commitTransaction();
        } catch (err) {
          this.rollbackTransaction();
          throw err;
        }
      }

      restoreSession(sessionId: string) {
        if (!sessionId) return null;
        return this.sessions.get(sessionId) ?? null;
      }

      deleteSession(sessionId: string) {
        this.sessions.delete(sessionId);
      }

      private beginTransaction() { return "BEGIN"; }
      private commitTransaction() { return "COMMIT"; }
      private rollbackTransaction() { return "ROLLBACK"; }
      close() { this.sessions.clear(); this.orders.clear(); }
    }
  `,
  "src/telemetry/auditMetrics.ts": `
    export function recordJobTelemetry(jobId: string) { return jobId; }
    export class TelemetryReporter { report(name: string) { return recordJobTelemetry(name); } }
  `,
  "src/plugins/test/mockPluginHost.ts": `
    import { IPluginHost } from "../pluginTypes";
    export class MockPluginHost implements IPluginHost {
      async activatePlugin() {}
      async deactivatePlugin() {}
    }
  `,
};

export const monorepoFiles: Record<string, string> = {
  "README.md": `# Monorepo Workspace\n\nOutdated docs: LegacyAuthGateway handles all auth and start-legacy.js starts the server.\n`,
  "package.json": JSON.stringify({
    name: "acme-monorepo",
    private: true,
    workspaces: ["apps/*", "packages/*"],
    bin: { acme: "packages/cli/bin/cli.ts" },
    dependencies: { express: "4.21.0", commander: "12.0.0" },
  }, null, 2),
  "packages/core/src/sessionStore.ts": `
    export class SessionStore {
      private items = new Map<string, { userId: string; createdAt: number }>();
      createSession(id: string, userId: string) {
        if (!id || !userId) throw new Error("Invalid session");
        const record = { userId, createdAt: Date.now() };
        this.items.set(id, record);
        return record;
      }
      restoreSession(id: string) {
        return this.items.get(id) ?? null;
      }
      deleteSession(id: string) {
        return this.items.delete(id);
      }
    }
  `,
  "packages/core/src/billingService.ts": `
    export class BillingService {
      async chargeInvoice(invoiceId: string, amount: number) {
        if (amount <= 0) throw new Error("Amount must be positive");
        try {
          return await this.sendCharge(invoiceId, amount);
        } catch (err) {
          return this.handleGatewayTimeout(invoiceId, err);
        }
      }
      private async sendCharge(invoiceId: string, amount: number) {
        return { invoiceId, amount, status: "paid" };
      }
      async retryCharge(invoiceId: string, amount: number) {
        return this.chargeInvoice(invoiceId, amount);
      }
      private handleGatewayTimeout(invoiceId: string, error: unknown) {
        throw new Error("Gateway failed for " + invoiceId + ": " + String(error));
      }
    }
  `,
  "apps/api/src/server.ts": `
    import express from "express";
    import { SessionStore } from "../../../packages/core/src/sessionStore";
    import { BillingService } from "../../../packages/core/src/billingService";

    const app = express();
    const sessions = new SessionStore();
    const billing = new BillingService();

    function requireAuth(req: { headers: Record<string, string> }, res: { status: (c: number) => { json: (b: unknown) => void } }, next: () => void) {
      if (!req.headers.authorization) return res.status(401).json({ error: "unauthorized" });
      next();
    }

    app.use("/api", requireAuth);
    app.get("/api/sessions", (_req, res) => res.json([]));
    app.post("/api/sessions", (req, res) => {
      const created = sessions.createSession(String(req.body.id), String(req.body.userId));
      res.json(created);
    });
    app.delete("/api/sessions/:id", (req, res) => {
      res.json({ deleted: sessions.deleteSession(req.params.id) });
    });
    app.post("/api/invoices/:id/pay", async (req, res) => {
      const receipt = await billing.chargeInvoice(req.params.id, Number(req.body.amount));
      res.json(receipt);
    });
    export default app;
  `,
  "packages/cli/bin/cli.ts": `
    import { Command } from "commander";
    import { SessionStore } from "../../core/src/sessionStore";

    const program = new Command();
    const sessions = new SessionStore();
    program.command("init").description("Initialize workspace").action(() => console.log("init"));
    program.command("prune <id>").description("Delete a session").action((id: string) => sessions.deleteSession(id));
    program.command("status").description("Show status").action(() => console.log("ok"));
    export { program };
  `,
};

export const polyglotUnsupportedFiles: Record<string, string> = {
  "README.md": "# Python & Go Service\nOnly Python and Go sources exist here.",
  "app.py": `def handle_request(req):\n    return {"ok": True}\n`,
  "worker.go": `package main\nfunc main() {}\n`,
  "Cargo.toml": `[package]\nname = "native-worker"\nversion = "0.1.0"\n`,
};

function collectRepoFiles(root: string, includeDirs: string[]): Record<string, string> {
  const out: Record<string, string> = {};
  const walk = (dir: string) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (entry.name === "node_modules" || entry.name === ".next" || entry.name === ".git") continue;
      const full = join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (/\.(?:ts|tsx|js|mjs|json|md)$/.test(entry.name) && statSync(full).size <= 128_000) {
        const rel = relative(root, full).replaceAll("\\", "/");
        out[rel] = readFileSync(full, "utf8");
      }
    }
  };
  for (const sub of includeDirs) {
    const p = join(root, sub);
    if (existsSync(p)) walk(p);
  }
  for (const top of ["package.json", "tsconfig.json", "ARCHITECTURE.md"]) {
    const p = join(root, top);
    if (existsSync(p)) out[top] = readFileSync(p, "utf8");
  }
  return out;
}

const pinnedRevisions: Record<string, string> = {
  "p-retry": "ac3c4cdb7f015e1f71825e4274e2323a49b615eb",
  "p-memoize": "2822ff68ddecfef0abbddb8b52295f6d2f012fa4",
  mitt: "6b41670516ed8e8b738612f60491995470aa63b3",
  "quick-lru": "651b51f02e3bae95918c51d8f4fd4fb5d8effda2",
  "p-debounce": "7fd1617e1ee9dac490fb659f59bd1e9f04d92c47",
};

function collectSimpleFiles(root: string, expectedRevision?: string): Record<string, string> {
  if (expectedRevision && !existsSync(join(root, ".git"))) throw new Error(`Pinned audit repository ${root} must have Git metadata to verify ${expectedRevision}.`);
  if (existsSync(join(root, ".git"))) {
    const pinned = snapshot(root);
    if (expectedRevision && pinned.commit !== expectedRevision) throw new Error(`Audit checkout must be pinned to ${expectedRevision}; found ${pinned.commit}.`);
    // Git object reads only: hooks, project commands and package scripts never run.
    const files: Record<string, string> = {};
    for (let start = 0; start < pinned.files.length; start += 64) {
      const batch = pinned.files.slice(start, start + 64), blobs = readBlobs(pinned.repo, batch);
      for (const file of batch) { const text = blobs.get(file.blob); if (text !== undefined) files[file.path] = text; }
    }
    return files;
  }
  const out: Record<string, string> = {};
  const walk = (dir: string) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (entry.name === "node_modules" || entry.name === ".git") continue;
      if (entry.isSymbolicLink()) continue;
      const full = join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (/\.(?:ts|tsx|js|mjs|json|md)$/.test(entry.name) && statSync(full).size <= 128_000) {
        out[relative(root, full).replaceAll("\\", "/")] = readFileSync(full, "utf8");
      }
    }
  };
  walk(root);
  return out;
}

export interface CorpusBuildResult {
  dbPath: string;
  workspaces: Record<string, string>;
  filesByRepo: Record<string, Record<string, string>>;
  provenance: Record<string, { workspace: string; revision: string | null; indexedFiles: number; manifest: string; inputManifest: string; requestedUpstreamRevision?: string; reused: boolean; changedInputPaths: string[]; unreadable: string[] }>;
}

export function corpusFingerprint(files: Record<string, string>): string {
  const rows = Object.entries(files).sort(([a], [b]) => a.localeCompare(b))
    .map(([path, text]) => [path, createHash("sha256").update(text).digest("hex")]);
  return createHash("sha256").update(JSON.stringify(rows)).digest("hex");
}

export function buildAuditCorpus(rootDir: string, options: { extraReposDir?: string; holdoutDir?: string } = {}): CorpusBuildResult {
  mkdirSync(rootDir, { recursive: true });
  const dbPath = join(rootDir, "corpus.sqlite");
  const store = new Store(dbPath);
  const workspaces: Record<string, string> = {};
  const filesByRepo: Record<string, Record<string, string>> = {};
  const provenance: CorpusBuildResult["provenance"] = {};
  const frozenFiles = (name: string, workspace: string, input: Record<string, string>, reused: boolean, requestedUpstreamRevision?: string) => {
    const rows = store.all("SELECT f.path,b.content FROM file_index f LEFT JOIN source_blobs b ON b.workspace_id=f.workspace_id AND b.blob=f.blob WHERE f.workspace_id=? ORDER BY f.path", workspace);
    const files = Object.fromEntries(rows.filter(row => typeof row.content === "string").map(row => [String(row.path), String(row.content)]));
    const project = store.workspace(workspace);
    filesByRepo[name] = files;
    provenance[name] = { workspace, revision: project.snapshot ?? project.commit, indexedFiles: rows.length, manifest: corpusFingerprint(files), inputManifest: corpusFingerprint(input), requestedUpstreamRevision, reused,
      changedInputPaths: rows.filter(row => typeof row.content === "string" && input[String(row.path)] !== row.content).map(row => String(row.path)),
      unreadable: rows.filter(row => typeof row.content !== "string").map(row => String(row.path)) };
  };

  const indexFolder = (name: string, files: Record<string, string>, requestedUpstreamRevision?: string) => {
    const existing = store.workspaces().find(w => w.name === name);
    if (existing) {
      workspaces[name] = existing.id;
      // A reused corpus is a frozen source revision. Both the candidate and lexical
      // arm must read those indexed bytes, even while Sembrel's own tree changes.
      frozenFiles(name, existing.id, files, true, requestedUpstreamRevision);
      return;
    }
    const folder = join(rootDir, `src-${name}`);
    writeProject(folder, files);
    const ws = openLiveProject(store, { paths: [folder], name });
    finishIntelligence(store, ws.id);
    workspaces[name] = ws.id;
    frozenFiles(name, ws.id, files, false, requestedUpstreamRevision);
  };

  try {
    indexFolder("fieldnotes", sampleFiles);
    indexFolder("event-plugins", eventPluginsFiles);
    indexFolder("monorepo-app", monorepoFiles);
    indexFolder("polyglot-unsupported", polyglotUnsupportedFiles);
    indexFolder("sembrel-self", collectRepoFiles(resolve("."), ["core", "app", "bin"]));

    if (options.extraReposDir && existsSync(options.extraReposDir)) {
      for (const name of ["p-retry", "p-memoize", "mitt", "quick-lru", "p-debounce"]) {
        const dir = join(options.extraReposDir, name);
        if (existsSync(dir)) indexFolder(name, collectSimpleFiles(dir, pinnedRevisions[name]), pinnedRevisions[name]);
      }
    }
    if (options.holdoutDir && existsSync(options.holdoutDir)) {
      for (const [name, sub] of [["express-source", "holdout-express-source"], ["vscode-extension-samples", "holdout-vscode-extension-samples"]] as const) {
        // Permit a previously pinned, data-only fixture snapshot to be reused without
        // copying its files into a second directory. Its original checkout stays untouched.
        const dir = [join(options.holdoutDir, sub), join(options.holdoutDir, `src-${name}`)].find(existsSync);
        if (dir) indexFolder(name, collectSimpleFiles(dir));
      }
    }
  } finally {
    store.close();
  }
  return { dbPath, workspaces, filesByRepo, provenance };
}
