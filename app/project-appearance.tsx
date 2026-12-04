"use client";

import { useRef, useState } from "react";
import type { FormEvent } from "react";
import type { Workspace } from "../core/model.ts";
import type { AppearanceMode } from "../core/project-identity.ts";
import { request } from "./request.ts";
import { ProjectIcon, projectName } from "./project-icon.tsx";

const choices: [AppearanceMode, string][] = [["automatic", "Automatic"], ["image", "Custom image"],
  ["emoji", "Emoji"], ["initials", "Project initials"], ["generic", "Generic project icon"]];

export function ProjectAppearanceSettings({ project, editable, busy, save }: {
  project: Workspace;
  editable: boolean;
  busy: boolean;
  save: (appearance: { displayName: string; iconMode: AppearanceMode; emoji?: string; image?: string }) => Promise<boolean>;
}) {
  const [iconMode, setIconMode] = useState<AppearanceMode>(project.iconMode ?? "automatic");
  const [displayName, setDisplayName] = useState(project.displayName ?? "");
  const [emoji, setEmoji] = useState(project.emoji ?? "");
  const [file, setFile] = useState<{ image: string; preview: string }>();
  const [loading, setLoading] = useState(false);
  const requestId = useRef(0);
  const [error, setError] = useState("");
  async function chooseImage(file?: File) {
    const id = ++requestId.current;
    setError("");
    setFile(undefined);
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
    await save({ displayName, iconMode, emoji, image: iconMode === "image" ? file?.image : undefined });
  }
  const preview = { ...project, displayName, iconMode: iconMode === "image" && !file && project.iconMode !== "image" ? "initials" as const : iconMode, emoji };
  return <section className="rail-card settings-card">
    <h2>Project appearance</h2>
    <form onSubmit={submit} className="project-appearance-form">
      <div className="project-appearance-preview"><ProjectIcon project={preview} watch preview={iconMode === "image" ? file?.preview : undefined} /><strong>{projectName(preview)}</strong></div>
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
          <button className="button primary" disabled={busy || loading || (iconMode === "image" && !file && project.iconMode !== "image")}>Save appearance</button>
          <button type="button" className="button" disabled={busy || (project.iconMode ?? "automatic") === "automatic"} onClick={async () => {
            if (await save({ displayName: project.displayName ?? "", iconMode: "automatic" })) setIconMode("automatic");
          }}>Reset to automatic</button>
        </div>
      </>}
    </form>
  </section>;
}
