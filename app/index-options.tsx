"use client";

import type { IndexSettings } from "../core/index-jobs.ts";

export function IndexOptions({ value, onChange, disabled, remote }: {
  value: IndexSettings; onChange: (value: IndexSettings) => void; disabled?: boolean; remote?: boolean;
}) {
  const number = (key: "files" | "mib" | "workers", current: string) => onChange({ ...value, [key]: Number(current) });
  const directories = (key: "include" | "exclude", current: string) => onChange({ ...value, [key]: current.split(",") });
  return <fieldset className="index-fields" disabled={disabled}>
    <label>Include directories<input value={value.include.join(",")} onChange={event => directories("include", event.target.value)} placeholder="All eligible directories" /></label>
    <label>Exclude directories<input value={value.exclude.join(",")} onChange={event => directories("exclude", event.target.value)} placeholder="Example: packages/legacy, examples" /></label>
    <small className="muted">Use {remote ? "GitHub repository" : "project"}-relative paths separated by commas.
      {remote ? " Source safety filters apply." : " Ignore files and source safety filters still apply."}</small>
    <div className="index-numeric">
      <label>File budget<input type="number" required min={1} max={250000} value={value.files || ""} onChange={event => number("files", event.target.value)} /></label>
      <label>Source MiB<input type="number" required min={1} max={4096} value={value.mib || ""} onChange={event => number("mib", event.target.value)} /></label>
      <label>CPU workers<input type="number" required min={1} max={8} value={value.workers || ""} onChange={event => number("workers", event.target.value)} /></label>
    </div>
  </fieldset>;
}

export function cleanedIndexOptions(value: IndexSettings): IndexSettings {
  return { ...value, include: value.include.map(item => item.trim()).filter(Boolean), exclude: value.exclude.map(item => item.trim()).filter(Boolean) };
}
