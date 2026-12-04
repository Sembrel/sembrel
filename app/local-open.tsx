"use client";

import { Archive, FileCode2, Files, FolderOpen } from "lucide-react";
import { useState } from "react";
import type { IndexSettings } from "../core/index-jobs.ts";
import type { SourceScope } from "../core/local-source.ts";
import type { Picker } from "../core/local-dialog.ts";
import type { Request } from "./evidence.tsx";
import { Dialog } from "./ui.tsx";
import { cleanedIndexOptions, IndexOptions } from "./index-options.tsx";

const picks = [
  { kind: "folder", label: "Open folder", icon: FolderOpen },
  { kind: "file", label: "Open file", icon: FileCode2 },
  { kind: "files", label: "Open multiple files", icon: Files },
  { kind: "archive", label: "Import ZIP", icon: Archive },
] as const;

export function LocalOpen({ team, native, request, defaults, onOpen, onIndex, onClose }: {
  team: string; native: boolean; request: Request; defaults: IndexSettings; onOpen: (workspace: string) => void;
  onIndex: (job: string) => void; onClose: () => void;
}) {
  const [paths, setPaths] = useState<string[]>([]);
  const [manual, setManual] = useState("");
  const [source, setSource] = useState<"live" | "archive" | "committed">("live");
  const [step, setStep] = useState("");
  const [error, setError] = useState("");
  const [scope, setScope] = useState<SourceScope | null>(null);
  const [settings, setSettings] = useState(defaults);
  const [ref, setRef] = useState("HEAD");
  const selected = paths.length ? paths : manual.trim() ? [manual.trim()] : [];

  async function run(label: string, action: () => Promise<void>) {
    setStep(label); setError("");
    try { await action(); }
    catch (error) { setError((error as Error).message); }
    finally { setStep(""); }
  }
  function pick(kind: Picker) {
    void run("Waiting for Windows selection…", async () => {
      const result = await request<string[]>({ action: "pick-local", kind, team });
      if (!result.length) return;
      setPaths(result); setManual(""); setScope(null); setSource(kind === "archive" ? "archive" : "live");
    });
  }

  return <Dialog title="Open a local project" onClose={() => { if (!step) onClose(); }}>
    <form className="dialog-form" onSubmit={event => {
      event.preventDefault();
      // Every source mode runs as a persistent index job with the same progress screen.
      void run("Opening project…", async () => {
        const result = await request<{ job?: string; workspace?: string }>({ action: "queue-index", team, paths: selected, source,
          settings: cleanedIndexOptions(settings), ...(source === "committed" ? { ref: ref.trim() || "HEAD" } : {}) });
        if (result.job) onIndex(result.job);
        else if (result.workspace) onOpen(result.workspace);
      });
    }}>
      <p>Index source on this machine without running project code. Live projects include working-tree changes; a committed revision reads only Git objects.</p>
      {native && <div className="settings-actions">{picks.map(({ kind, label, icon: Icon }) =>
        <button key={kind} className="button" type="button" disabled={!!step} onClick={() => pick(kind)}><Icon size={14} />{label}</button>)}</div>}
      {paths.length > 0 ? <div><strong>{paths.length === 1 ? "Selected location" : `${paths.length} selected files`}</strong>
        <p className="wrapping-code">{paths[0]}{paths.length > 1 ? ` and ${paths.length - 1} more` : ""}</p>
        <button type="button" className="text-button" disabled={!!step} onClick={() => { setPaths([]); setScope(null); }}>Clear selection</button>
      </div> : <label>{native ? "Or enter an absolute path" : "Absolute path on this machine"}
        <input value={manual} maxLength={2048} placeholder={native ? "C:\\Projects\\My app" : "/home/you/projects/app"}
          disabled={!!step} onChange={event => { setManual(event.target.value); setScope(null); }} />
      </label>}
      <label>Source mode<select value={source} disabled={!!step} onChange={event => {
        setSource(event.target.value as typeof source); setScope(null);
      }}><option value="live">Live files</option><option value="committed" disabled={paths.length > 1}>Committed Git revision</option>
        <option value="archive" disabled={paths.length > 1}>ZIP snapshot</option></select></label>
      {source === "committed" && <label>Branch, tag or commit<input value={ref} maxLength={200} disabled={!!step} spellCheck={false}
        onChange={event => { setRef(event.target.value); setScope(null); }} /></label>}
      <details className="index-options"><summary>Indexing scope and budget</summary>
        <IndexOptions value={settings} onChange={value => { setSettings(value); setScope(null); }} disabled={!!step} /></details>
      {scope && <p role="status">{scope.files.toLocaleString()} candidate files · {(scope.bytes / 1_048_576).toFixed(2)} MiB · {scope.excluded.toLocaleString()} excluded files or directories
        {scope.languages.length ? ` · ${scope.languages.join(", ")}` : ""}</p>}
      {step && <p role="status"><span className="spinner" /> {step}</p>}
      {error && <p className="error" role="alert">{error}</p>}
      <div className="dialog-actions">
        <button className="button" type="button" disabled={!selected.length || !!step}
          onClick={() => void run("Checking index scope…", async () => {
            setScope(await request<SourceScope>({ action: "preview-selection", team, paths: selected, source, settings: cleanedIndexOptions(settings),
              ...(source === "committed" ? { ref: ref.trim() || "HEAD" } : {}) }));
          })}>Preview scope</button>
        <button className="button primary" disabled={!selected.length || !!step}>Open project</button>
      </div>
    </form>
  </Dialog>;
}
