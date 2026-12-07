/**
 * Optional local language-model client. Deterministic Sembrel never imports this module on its default paths.
 *
 * The prototype talks to an Ollama server on loopback only. It never pulls models: installation is an explicit
 * operator step (`ollama pull TAG`). Every response is treated as an untrusted proposal and validated by callers.
 */

export interface ModelSettings {
  /** Ollama model tag, for example `qwen3.5:2b-q8_0`. */
  model: string;
  /** Loopback origin. Non-loopback hosts are refused. */
  origin?: string;
  /** Context window requested from the runtime, in tokens. */
  contextTokens?: number;
  /** Maximum generated tokens, including any thinking tokens. */
  maxOutputTokens?: number;
  timeoutMs?: number;
  /** Thinking mode. Qwen3.5 small models default to non-thinking. */
  think?: boolean;
  temperature?: number;
  seed?: number;
}

export interface ModelIdentity { model: string; digest: string | null; family: string | null; parameters: string | null; quantization: string | null; runtime: string }

export interface ModelReply<T> {
  ok: boolean;
  value?: T;
  /** Raw text when the reply was not valid JSON. Never persisted beyond the evaluation record. */
  raw?: string;
  error?: string;
  promptTokens: number;
  outputTokens: number;
  latencyMs: number;
  loadMs: number;
  promptMs?: number;
  outputMs?: number;
}

const loopback = (origin: string) => {
  const url = new URL(origin);
  if (!["127.0.0.1", "localhost", "[::1]"].includes(url.hostname)) throw new Error("Local model inference is restricted to a loopback origin.");
  return url.origin;
};

export const defaultModelSettings = { origin: "http://127.0.0.1:11434", contextTokens: 8192, maxOutputTokens: 700, timeoutMs: 180_000, think: false, temperature: 0, seed: 7 } as const;

export class LocalModel {
  readonly settings: Required<ModelSettings>;
  constructor(settings: ModelSettings) {
    this.settings = { ...defaultModelSettings, ...settings, origin: loopback(settings.origin ?? defaultModelSettings.origin) } as Required<ModelSettings>;
  }

  /** Reads the installed artifact identity. Fails when the model is not installed; never downloads it. */
  async identity(signal?: AbortSignal): Promise<ModelIdentity> {
    const version = await fetch(`${this.settings.origin}/api/version`, { signal }).then(r => r.json() as Promise<{ version?: string }>);
    const tags = await fetch(`${this.settings.origin}/api/tags`, { signal }).then(r => r.json() as Promise<{ models?: { name: string; digest: string; details?: { family?: string; parameter_size?: string; quantization_level?: string } }[] }>);
    const found = tags.models?.find(model => model.name === this.settings.model);
    if (!found) throw new Error(`Model ${this.settings.model} is not installed. Install it explicitly with: ollama pull ${this.settings.model}`);
    return { model: found.name, digest: found.digest, family: found.details?.family ?? null, parameters: found.details?.parameter_size ?? null,
      quantization: found.details?.quantization_level ?? null, runtime: `ollama ${version.version ?? "unknown"}` };
  }

  /** One chat completion constrained to a JSON schema. Cancellation and timeouts abort the HTTP request. */
  async structured<T>(system: string, user: string, schema: object, signal?: AbortSignal): Promise<ModelReply<T>> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(new Error("Inference timed out.")), this.settings.timeoutMs);
    const relay = () => controller.abort(signal?.reason);
    signal?.addEventListener("abort", relay, { once: true });
    const began = performance.now();
    try {
      // Streamed so long generations are not cut off by the HTTP client's header timeout, and so thinking tokens
      // can be dropped as they arrive: hidden reasoning is never accumulated, returned or persisted.
      const response = await fetch(`${this.settings.origin}/api/chat`, {
        method: "POST", signal: controller.signal, headers: { "content-type": "application/json" },
        body: JSON.stringify({
          model: this.settings.model, stream: true, think: this.settings.think, format: schema, keep_alive: "10m",
          messages: [{ role: "system", content: system }, { role: "user", content: user }],
          options: { num_ctx: this.settings.contextTokens, num_predict: this.settings.maxOutputTokens, temperature: this.settings.temperature, seed: this.settings.seed },
        }),
      });
      type Chunk = { message?: { content?: string }; error?: string; done?: boolean; done_reason?: string; prompt_eval_count?: number; eval_count?: number; load_duration?: number; prompt_eval_duration?: number; eval_duration?: number };
      let raw = "", last: Chunk = {}, pending = "";
      if (!response.body) return { ok: false, error: `HTTP ${response.status}`, promptTokens: 0, outputTokens: 0, latencyMs: Math.round(performance.now() - began), loadMs: 0 };
      const decoder = new TextDecoder();
      for await (const piece of response.body as unknown as AsyncIterable<Uint8Array>) {
        pending += decoder.decode(piece, { stream: true });
        let newline;
        while ((newline = pending.indexOf("\n")) >= 0) {
          const line = pending.slice(0, newline).trim(); pending = pending.slice(newline + 1);
          if (!line) continue;
          const chunk = JSON.parse(line) as Chunk;
          raw += chunk.message?.content ?? "";
          if (chunk.error || chunk.done) last = chunk;
        }
      }
      if (pending.trim()) { const chunk = JSON.parse(pending) as Chunk; raw += chunk.message?.content ?? ""; last = chunk; }
      const base = { promptTokens: last.prompt_eval_count ?? 0, outputTokens: last.eval_count ?? 0, latencyMs: Math.round(performance.now() - began), loadMs: Math.round((last.load_duration ?? 0) / 1e6),
        promptMs: Math.round((last.prompt_eval_duration ?? 0) / 1e6), outputMs: Math.round((last.eval_duration ?? 0) / 1e6) };
      if (!response.ok || last.error) return { ok: false, error: last.error ?? `HTTP ${response.status}`, ...base };
      if (last.done_reason === "length") return { ok: false, error: "The output token limit was reached before the reply finished.", raw: raw.slice(0, 2_000), ...base };
      try { return { ok: true, value: JSON.parse(raw) as T, ...base }; }
      catch { return { ok: false, error: "The model reply was not valid JSON.", raw: raw.slice(0, 2_000), ...base }; }
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : String(error), promptTokens: 0, outputTokens: 0, latencyMs: Math.round(performance.now() - began), loadMs: 0 };
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener("abort", relay);
    }
  }
}
