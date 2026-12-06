"use client";

import { Cpu, Download, Sparkles, Trash2 } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import type { intelligenceStatus } from "../core/embeddings.ts";
import { request } from "./request.ts";
import { BoneText, Problem, Skeleton } from "./loading-ui.tsx";

type Status = Awaited<ReturnType<typeof intelligenceStatus>>;
const mib = (bytes: number) => `${(bytes / 1048576).toLocaleString(undefined, { maximumFractionDigits: 1 })} MiB`;
const backendName = { cpu: "CPU", dml: "DirectML (GPU)", webgpu: "WebGPU (GPU)" } as const;

/**
 * Optional local semantic intelligence. Everything shown here is measured or read from this machine: installed model
 * files, the runtimes ONNX Runtime exposes, the backend actually in use, and calibration timings.
 */
export function Intelligence({ workspace, operator }: { workspace?: string; operator: boolean }) {
  const [status, setStatus] = useState<Status | null>(null);
  const [error, setError] = useState("");
  const [step, setStep] = useState("");
  const [consent, setConsent] = useState<string | null>(null);

  const load = useCallback(async () => {
    try { setStatus(await request<Status>({ action: "intelligence-status", ...(workspace ? { workspace } : {}) })); setError(""); }
    catch (failure) { setError((failure as Error).message); }
  }, [workspace]);
  useEffect(() => {
    const timer = setTimeout(() => void load(), 0);
    return () => clearTimeout(timer);
  }, [load]);
  // Progress is polled only while this repository's vectors are being prepared.
  const running = Boolean(workspace && status?.settings.enabled && status.progress?.status !== "ready");
  useEffect(() => {
    if (!running) return;
    const timer = setInterval(() => void load(), 3000);
    return () => clearInterval(timer);
  }, [running, load]);

  async function change(label: string, body: Record<string, unknown>) {
    setStep(label); setError("");
    try {
      await request<Status>(body);
      await load();
    } catch (failure) { setError((failure as Error).message); }
    finally { setStep(""); }
  }
  if (!status) return <section className="rail-card settings-card"><div className="rail-label"><Sparkles size={16} /><h2>Local semantic retrieval</h2></div>
    {error ? <Problem compact title="Model status unavailable" onRetry={() => void load()}>{error}</Problem>
      : <Skeleton label="Reading local model status" className="section-skeleton"><BoneText lines={3} /></Skeleton>}</section>;

  const { settings, models, progress } = status;
  const selected = models.find(model => model.id === settings.model)!;
  const busy = Boolean(step) || !operator;
  const calibration = settings.calibration?.model === settings.model ? settings.calibration.results : null;
  return <section className="rail-card settings-card intelligence">
    <div className="rail-label"><Sparkles size={16} /><h2>Local semantic retrieval</h2></div>
    <p>Optional. Sembrel embeds concepts and their cited source with a small model on this machine, then blends meaning with
      lexical and structural ranking in task context. Nothing is sent to a provider, structural indexing never waits for it,
      and similarity is never treated as evidence or approval.</p>
    {!status.runtime ? <p className="error">The local inference runtime is not installed. Run <code>npm install</code> to add the optional dependencies.</p> : <>
      <label className="inline-check"><input type="checkbox" checked={settings.enabled} disabled={busy || (!selected.installed && !settings.enabled)}
        onChange={event => void change(event.target.checked ? "Turning on…" : "Turning off…", { action: "intelligence-settings", enabled: event.target.checked })} />
        Use semantic retrieval{!selected.installed && !settings.enabled ? " (download the model first)" : ""}</label>
      <fieldset className="intelligence-models" disabled={busy}>
        <legend>Model</legend>
        {models.map(model => <div key={model.id} className="intelligence-model" data-selected={model.id === settings.model ? "" : undefined}>
          <label><input type="radio" name="semantic-model" checked={model.id === settings.model}
            onChange={() => void change("Switching model…", { action: "intelligence-settings", model: model.id, ...(model.installed ? {} : { enabled: false }) })} />
            <span><strong>{model.id}</strong><small>{model.summary} {model.license} · {model.dims} dimensions · about {model.downloadMiB} MiB</small></span></label>
          {model.installed ? <button type="button" className="icon-button" aria-label={`Remove ${model.id}`} data-tip="Remove model and its vectors"
            onClick={() => void change("Removing…", { action: "intelligence-remove", model: model.id })}><Trash2 size={14} /></button>
            : <button type="button" className="button" onClick={() => setConsent(model.id)}><Download size={14} /> Download</button>}
        </div>)}
      </fieldset>
      {consent && <div className="intelligence-consent" role="group" aria-label="Confirm model download">
        <p>Download <strong>{consent}</strong> (about {models.find(model => model.id === consent)!.downloadMiB} MiB) from Hugging Face into
          <code className="wrapping-code">{status.directory}</code>. Only model files are downloaded; no repository content leaves this machine.
          License: {models.find(model => model.id === consent)!.license}.</p>
        <div className="settings-actions">
          <button className="button primary" disabled={!!step} onClick={() => {
            const model = consent; setConsent(null);
            void change("Downloading model…", { action: "intelligence-download", model, consent: true });
          }}>Download</button>
          <button className="text-button" disabled={!!step} onClick={() => setConsent(null)}>Cancel</button>
        </div>
      </div>}
      <dl className="facts">
        <dt>Preferred backend</dt><dd>{status.preferred ? `${backendName[status.preferred.backend]} · ${status.preferred.reason}` : "—"}</dd>
        {progress?.backend && <><dt>Last indexing backend</dt><dd>{backendName[progress.backend]}</dd></>}
        <dt>Runtime offers</dt><dd>{status.backends.map(backend => backendName[backend]).join(", ") || "—"}</dd>
        {calibration && <><dt>Measured</dt><dd>{Object.entries(calibration).map(([backend, value]) =>
          `${backendName[backend as keyof typeof backendName]} ${typeof value === "number" ? `${value} ms/passage` : "failed"}`).join(" · ")}</dd></>}
        <dt>Model storage</dt><dd>{mib(models.reduce((sum, model) => sum + model.storage, 0))}{selected.download ? ` · ${selected.id} SHA-256 recorded for ${selected.download.files.length} files` : ""}</dd>
        <dt>Vectors</dt><dd>{status.vectors.count.toLocaleString()} concepts · {mib(status.vectors.bytes)}</dd>
        {!progress && settings.enabled && workspace && <><dt>This repository</dt><dd>Waiting for the local indexing service to start embedding</dd></>}
        {progress && <><dt>This repository</dt><dd>{progress.status === "ready" ? `Ready · ${progress.done.toLocaleString()} concepts`
          : progress.status === "failed" ? `Failed: ${progress.error}` : `${progress.done.toLocaleString()} of ${progress.total.toLocaleString()} concepts embedded`}</dd></>}
      </dl>
      {progress && progress.status !== "ready" && progress.total > 0 &&
        <progress className="intelligence-progress" max={progress.total} value={progress.done} aria-label="Semantic indexing progress" />}
      {workspace && settings.enabled && progress?.status === "failed" && <button type="button" className="button" disabled={busy}
        onClick={() => void change("Retrying…", { action: "intelligence-retry", workspace })}>Retry embedding</button>}
      <details className="index-options"><summary>Hardware acceleration</summary>
        <div className="index-fields">
          <label>Inference backend<select value={settings.device} disabled={busy}
            onChange={event => void change("Saving…", { action: "intelligence-settings", device: event.target.value })}>
            <option value="auto">Auto (accelerate only when measured faster)</option>
            {status.backends.map(backend => <option key={backend} value={backend}>{backendName[backend]}</option>)}
          </select></label>
          <label>CPU threads<input type="number" min={0} max={64} value={settings.threads} disabled={busy}
            onChange={event => void change("Saving…", { action: "intelligence-settings", threads: Number(event.target.value) || 0 })} /></label>
          <small className="muted">0 uses {status.defaultThreads} threads. Background embedding runs only while no structural index job is queued or running.</small>
          <button type="button" className="button" disabled={busy || !selected.installed}
            onClick={() => void change("Measuring backends…", { action: "intelligence-calibrate" })}><Cpu size={14} /> Measure backends</button>
        </div>
      </details>
    </>}
    {!operator && <p className="muted">Only the local operator can change these settings.</p>}
    {step && <p role="status"><span className="spinner" /> {step}</p>}
    {error && <p className="error" role="alert">{error}</p>}
  </section>;
}
