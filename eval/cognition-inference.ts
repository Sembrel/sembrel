import { createHash } from "node:crypto";
import { LocalModel, type ModelIdentity, type ModelReply, type ModelSettings } from "../core/local-model.ts";

export type InferenceStatus = "answered" | "timeout" | "inactive" | "cancelled" | "malformed" | "token-limit" | "connection";

export interface InferenceLimits {
  inactivityMs: number;
  threads: number;
  retries: number;
}

const maxBytes = 1024 * 1024;
interface ReplySchema {
  type?: "object" | "array" | "string" | "integer" | "number" | "boolean";
  enum?: unknown[];
  required?: string[];
  properties?: Record<string, ReplySchema>;
  items?: ReplySchema;
  maxItems?: number;
  pattern?: string;
}

function conforms(value: unknown, schema: ReplySchema): boolean {
  if (schema.enum && !schema.enum.includes(value)) return false;
  switch (schema.type) {
    case "object": {
      if (!value || typeof value !== "object" || Array.isArray(value)) return false;
      const object = value as Record<string, unknown>;
      return (schema.required ?? []).every(key => Object.hasOwn(object, key)) &&
        Object.entries(schema.properties ?? {}).every(([key, property]) => !Object.hasOwn(object, key) || conforms(object[key], property));
    }
    case "array":
      return Array.isArray(value) && (schema.maxItems === undefined || value.length <= schema.maxItems) &&
        (!schema.items || value.every(item => conforms(item, schema.items!)));
    case "string": return typeof value === "string" && (!schema.pattern || new RegExp(schema.pattern).test(value));
    case "integer": return Number.isInteger(value);
    case "number": return typeof value === "number" && Number.isFinite(value);
    case "boolean": return typeof value === "boolean";
    default: return true;
  }
}

class InferenceFailure extends Error {
  readonly status: InferenceStatus;
  constructor(status: InferenceStatus) {
    super(status);
    this.status = status;
  }
}

/** Research transport. The historical Windows transport and harness remain frozen. */
export class ResearchModel extends LocalModel {
  readonly attempts: InferenceStatus[] = [];
  readonly promptHashes: string[] = [];
  readonly limits: InferenceLimits;
  caseSignal?: AbortSignal;

  constructor(settings: ModelSettings, limits: InferenceLimits) {
    super(settings);
    this.limits = limits;
  }

  override async identity(): Promise<ModelIdentity> {
    const signal = AbortSignal.timeout(10_000);
    const read = async <T>(path: string) => {
      const response = await fetch(this.settings.origin + path, { signal, redirect: "error" });
      if (!response.ok) {
        await response.body?.cancel();
        throw new Error("Runtime metadata request failed.");
      }
      return await response.json() as T;
    };
    const { version } = await read<{ version?: string }>("/api/version");
    const { models } = await read<{ models: Array<{ name: string; digest: string; details: {
      family: string; parameter_size: string; quantization_level: string;
    } }> }>("/api/tags");
    const found = models.find(model => model.name === this.settings.model);
    if (!found || !version) throw new Error("Selected model or runtime is unavailable.");
    return { model: found.name, digest: found.digest.replace(/^sha256:/, ""), family: found.details.family,
      parameters: found.details.parameter_size, quantization: found.details.quantization_level, runtime: `ollama ${version}` };
  }

  override async structured<T>(system: string, user: string, schema: object, signal?: AbortSignal): Promise<ModelReply<T>> {
    this.promptHashes.push(createHash("sha256").update(JSON.stringify([system, user, schema])).digest("hex"));
    const deadline = Date.now() + this.settings.timeoutMs;
    const start = performance.now();
    const abort = this.caseSignal && signal ? AbortSignal.any([this.caseSignal, signal]) : this.caseSignal ?? signal;
    const metrics = () => ({ latencyMs: Math.round(performance.now() - start), promptTokens: 0, outputTokens: 0, loadMs: 0 });

    for (let attempt = 0; ; attempt++) {
      const controller = new AbortController();
      const expire = (status: InferenceStatus) => controller.abort(new InferenceFailure(status));
      const relay = () => expire("cancelled");
      if (abort?.aborted) relay();
      abort?.addEventListener("abort", relay, { once: true });
      const timer = setTimeout(() => expire("timeout"), Math.max(0, deadline - Date.now()));
      let idle: ReturnType<typeof setTimeout> | undefined;
      let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
      let received = false;
      let idleDeadline = 0;
      const progress = () => {
        clearTimeout(idle);
        idleDeadline = Date.now() + this.limits.inactivityMs;
        idle = setTimeout(() => expire("inactive"), this.limits.inactivityMs);
      };
      const check = () => {
        if (Date.now() >= deadline) expire("timeout");
        else if (Date.now() >= idleDeadline) expire("inactive");
        controller.signal.throwIfAborted();
      };
      try {
        progress();
        check();
        const response = await fetch(this.settings.origin + "/api/chat", {
          method: "POST", signal: controller.signal, redirect: "error", headers: { "content-type": "application/json" },
          body: JSON.stringify({ model: this.settings.model, stream: true, think: this.settings.think, format: schema,
            keep_alive: "2m", messages: [{ role: "system", content: system }, { role: "user", content: user }],
            options: { num_ctx: this.settings.contextTokens, num_predict: this.settings.maxOutputTokens,
              num_thread: this.limits.threads, temperature: this.settings.temperature, seed: this.settings.seed } }),
        });
        received = true;
        reader = response.body?.getReader();
        check();
        if (!response.ok || !reader) throw new InferenceFailure("connection");
        progress();
        const decoder = new TextDecoder();
        let bytes = 0, pending = "", raw = "";
        for (;;) {
          const { done, value } = await reader.read();
          check();
          if (value) {
            bytes += value.byteLength;
            if (bytes > maxBytes) throw new InferenceFailure("malformed");
            progress();
          }
          pending += done ? decoder.decode() + "\n" : decoder.decode(value, { stream: true });
          const lines = pending.split("\n");
          pending = lines.pop() ?? "";
          for (const line of lines) {
            if (!line.trim()) continue;
            const chunk = JSON.parse(line) as { message?: { content?: string }; done?: boolean; error?: string;
              done_reason?: string; prompt_eval_count?: number; eval_count?: number; load_duration?: number };
            if (!chunk || typeof chunk !== "object") throw new InferenceFailure("malformed");
            if (chunk.error) throw new InferenceFailure("connection");
            if (typeof chunk.message?.content === "string") raw += chunk.message.content;
            if (chunk.done === true) {
              if (chunk.done_reason === "length") throw new InferenceFailure("token-limit");
              const value = JSON.parse(raw) as T;
              if (!conforms(value, schema)) throw new InferenceFailure("malformed");
              this.attempts.push("answered");
              return { ok: true, value, ...metrics(), promptTokens: chunk.prompt_eval_count ?? 0,
                outputTokens: chunk.eval_count ?? 0, loadMs: Math.round((chunk.load_duration ?? 0) / 1e6) };
            }
          }
          if (done) throw new InferenceFailure("malformed");
        }
      } catch (error) {
        const reason = controller.signal.reason ?? error;
        const status = reason instanceof InferenceFailure ? reason.status : reason instanceof SyntaxError ? "malformed" : "connection";
        this.attempts.push(status);
        // Only a transport failure before a response starts may be retried, within the original deadline.
        if (status !== "connection" || received || attempt >= this.limits.retries || Date.now() >= deadline)
          return { ok: false, error: status, ...metrics() };
      } finally {
        clearTimeout(timer);
        clearTimeout(idle);
        abort?.removeEventListener("abort", relay);
        controller.abort();
        if (reader) {
          void reader.cancel().catch(() => {});
          reader.releaseLock();
        }
      }
    }
  }
}
