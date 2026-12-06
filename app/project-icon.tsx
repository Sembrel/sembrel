"use client";

import Image from "next/image";
import { FolderGit2 } from "lucide-react";
import { useEffect, useState } from "react";
import type { Workspace } from "../core/model.ts";

export type ProjectIdentity = Pick<Workspace, "id" | "name" | "displayName" | "iconMode" | "emoji" | "appearanceVersion" | "appearanceScan" | "syncedAt">;
export const projectName = (item: Pick<ProjectIdentity, "name" | "displayName">) => item.displayName || item.name;

/**
 * A project's icon. A new icon URL for the same project (refreshed metadata, a newer scan, the periodic check) loads
 * hidden behind the icon already shown and replaces it only once loaded, so navigation never flashes the fallback.
 * Another project never inherits the previous project's icon: its fallback shows until its own icon loads.
 */
export function ProjectIcon({ project, watch = false, preview }: { project?: ProjectIdentity; watch?: boolean; preview?: string }) {
  const [failed, setFailed] = useState("");
  const [loaded, setLoaded] = useState<{ project: string; url: string } | null>(null);
  const [refresh, setRefresh] = useState(0);
  const mode = project?.iconMode ?? "automatic";
  useEffect(() => {
    if (!watch || mode !== "automatic") return;
    const timer = window.setInterval(() => {
      if (!document.hidden) setRefresh(value => value + 1);
    }, 60_000);
    return () => window.clearInterval(timer);
  }, [watch, mode]);
  const url = preview ?? (project ? `/api/workspace/icon?workspace=${encodeURIComponent(project.id)}&v=${encodeURIComponent(
    `${project.appearanceVersion ?? 0}:${project.appearanceScan ?? 0}:${project.syncedAt ?? ""}:${refresh}`)}` : "");
  const label = project ? projectName(project) : "";
  const letters = label.match(/[\p{L}\p{N}][\p{L}\p{N}\p{M}]*/gu) ?? [];
  const initials = letters.slice(0, 2).flatMap(word => [...word].slice(0, 1)).join("").toLocaleUpperCase() || "•";
  const owner = project?.id ?? "";
  const image = Boolean(url) && (mode === "automatic" || mode === "image");
  const current = image && loaded?.project === owner ? loaded.url : null;
  const next = image && url !== current && failed !== url ? url : null;
  // One keyed list: when the hidden image loads, the same element becomes the shown one, with no remount or new request.
  const images = [];
  if (current) images.push(<Image key={current} src={current} width={24} height={24} alt="" unoptimized data-loaded="true" />);
  if (next) images.push(<Image key={next} src={next} width={24} height={24} alt="" unoptimized
    onLoad={() => setLoaded({ project: owner, url: next })}
    onError={() => {
      setFailed(next);
      // A transient failure keeps the icon already shown; only a project that no longer has an icon (404) drops it.
      if (current) void fetch(next, { cache: "no-store" }).then(response => {
        if (response.status === 404) setLoaded(value => value?.url === current ? null : value);
      }, () => {});
    }} />);
  return <span className="repo-glyph project-glyph" aria-hidden="true">
    {(!project || mode === "generic") ? <FolderGit2 size={15} /> : mode === "emoji" && project.emoji ? project.emoji : initials}
    {images}
  </span>;
}
