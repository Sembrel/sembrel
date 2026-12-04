"use client";

import { useEffect, useRef, useState } from "react";
import type { FormEvent } from "react";
import type { Workspace } from "../core/model.ts";
import type { AppearanceMode, DiscoveredIcon } from "../core/project-identity.ts";
import Image from "next/image";
import { useRouter } from "next/navigation";
import { Dialog } from "./ui.tsx";
import { request } from "./request.ts";
import { ProjectIcon, projectName } from "./project-icon.tsx";

const choices: [AppearanceMode, string][] = [["automatic", "Automatic"], ["image", "Custom image"],
  ["emoji", "Emoji"], ["initials", "Project initials"], ["generic", "Generic project icon"]];

export function ProjectAppearanceSettings({ project, editable, busy, save }: {
  project: Workspace;
  editable: boolean;
  busy: boolean;
  save: (appearance: { displayName: string; iconMode: AppearanceMode; emoji?: string; image?: string; candidate?: string }) => Promise<boolean>;
}) {
  const router = useRouter();
  const [iconMode, setIconMode] = useState<AppearanceMode>(project.iconMode ?? "automatic");
  const [displayName, setDisplayName] = useState(project.displayName ?? "");
  const [emoji, setEmoji] = useState(project.emoji ?? "");
  const [file, setFile] = useState<{ image: string; preview: string }>();
  const [loading, setLoading] = useState(false);
  const requestId = useRef(0);
  const [error, setError] = useState("");
  const [details, setDetails] = useState<{ candidates: DiscoveredIcon[]; selected: Pick<DiscoveredIcon, "path" | "reason"> | null }>();
  const [candidate, setCandidate] = useState<DiscoveredIcon>();
  const [picker, setPicker] = useState(false);
  const [scanning, setScanning] = useState(false);
  const workspace = project.id;
  useEffect(() => {
    const controller = new AbortController();
    void request<NonNullable<typeof details>>({ action: "project-icons", workspace }, controller.signal)
      .then(setDetails).catch(error => { if (!controller.signal.aborted) setError((error as Error).message); });
    return () => controller.abort();
  }, [workspace, project.syncedAt]);
  async function rescan() {
    setScanning(true); setError("");
    try {
      setDetails(await request<NonNullable<typeof details>>({ action: "rescan-project-icons", workspace }));
      setCandidate(undefined);
      router.refresh();
    } catch (error) { setError((error as Error).message); }
    finally { setScanning(false); }
  }
  const source = iconMode === "automatic" ? details?.candidates[0] : iconMode === "image" && !file ? candidate ?? details?.selected : null;
  async function chooseImage(file?: File) {
    const id = ++requestId.current;
    setError("");
    setFile(undefined);
    setCandidate(undefined);
    setLoading(false);
    if (!file) return;
    if (file.size > 64 * 1024) { setError("Choose an image under 64 KiB."); return; }
    setLoading(true);
    try {
      const image = btoa(String.fromCharCode(...new Uint8Array(await file.arrayBuffer())));
      const png = await request<string>({ action: "project-appearance", workspace: project.id, iconMode: "image", displayName: "", preview: true, image });
      if (requestId.current === id) setFile({ image, preview: `data:image/png;base64,${png}` });
    } catch (error) {
      if (requestId.current === id) setError((error as Error).message);
    } finally { if (requestId.current === id) setLoading(false); }
  }
  async function submit(event: FormEvent) {
    event.preventDefault();
    await save({ displayName, iconMode, emoji, image: iconMode === "image" ? file?.image : undefined,
      candidate: iconMode === "image" && !file ? candidate?.id : undefined });
  }
  const missingImage = iconMode === "image" && !file && !candidate && project.iconMode !== "image";
  const preview = { ...project, displayName, iconMode: missingImage ? "initials" as const : iconMode, emoji };
  return <section className="rail-card settings-card">
    <h2>Project appearance</h2>
    <form onSubmit={submit} className="project-appearance-form">
      <div className="project-appearance-preview"><ProjectIcon project={preview} watch preview={iconMode === "image" ? (file?.preview ?? (candidate ? pngUrl(candidate) : undefined)) : undefined} /><strong>{projectName(preview)}</strong></div>
      {source && <small className="wrapping-code"><code>{source.path}</code> · {source.reason}</small>}
      {editable && <>
        <label>Display name<input value={displayName} maxLength={80} placeholder={project.name}
          onChange={event => setDisplayName(event.target.value)} /></label>
        <label>Project icon<select value={iconMode} onChange={event => setIconMode(event.target.value as AppearanceMode)}>
          {choices.map(([value, name]) => <option key={value} value={value}>{name}</option>)}
        </select></label>
        {iconMode === "emoji" && <label>Emoji<input value={emoji} maxLength={32} required onChange={event => setEmoji(event.target.value)} /></label>}
        {iconMode === "image" && <label>Image file (up to 64 KiB)<input type="file"
          accept=".png,.svg,.webp,.jpg,.jpeg,.ico" onChange={event => void chooseImage(event.target.files?.[0])} />
          {loading && <small role="status">Preparing preview…</small>}</label>}
        {error && <p className="error" role="alert">{error}</p>}
        <div className="settings-actions">
          <button type="button" className="button" disabled={busy || scanning || loading} onClick={() => setPicker(true)}>Browse discovered icons</button>
          <button type="button" className="button" disabled={busy || scanning} onClick={() => void rescan()}>{scanning ? "Scanning…" : "Rescan project icons"}</button>
          <button className="button primary" disabled={busy || loading || missingImage}>Save appearance</button>
          <button type="button" className="button" disabled={busy || (project.iconMode ?? "automatic") === "automatic"} onClick={async () => {
            if (await save({ displayName: project.displayName ?? "", iconMode: "automatic" })) setIconMode("automatic");
          }}>Reset to automatic</button>
        </div>
      </>}
    </form>
    {picker && <Dialog title="Discovered project icons" onClose={() => setPicker(false)}>
      <div className="dialog-form">
        {!details ? <p role={error ? "alert" : "status"}>{error || "Loading icons…"}</p> : !details.candidates.length ? <p>No suitable project icons found.</p> :
          <div className="project-icon-grid">{details.candidates.map(item => <button key={item.id} type="button" className="button"
            onClick={() => { setFile(undefined); setCandidate(item); setIconMode("image"); setPicker(false); }}>
            <Image src={pngUrl(item)} width={32} height={32} alt="" unoptimized />
            <span><code>{item.path}</code><small>{item.reason}</small></span>
          </button>)}</div>}
      </div>
    </Dialog>}
  </section>;
}

const pngUrl = (icon: DiscoveredIcon) => "data:image/png;base64," + icon.png;
