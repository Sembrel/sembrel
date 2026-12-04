"use client";

import Image from "next/image";
import { FolderGit2 } from "lucide-react";
import { useEffect, useState } from "react";
import type { Workspace } from "../core/model.ts";

export type ProjectIdentity = Pick<Workspace, "id" | "name" | "displayName" | "iconMode" | "emoji" | "appearanceVersion" | "appearanceScan" | "syncedAt">;
export const projectName = (item: Pick<ProjectIdentity, "name" | "displayName">) => item.displayName || item.name;

export function ProjectIcon({ project, watch = false, preview }: { project?: ProjectIdentity; watch?: boolean; preview?: string }) {
  const [failed, setFailed] = useState("");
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
  const image = url && failed !== url && (mode === "automatic" || mode === "image");
  return <span className="repo-glyph project-glyph" aria-hidden="true">
    {(!project || mode === "generic") ? <FolderGit2 size={15} /> : mode === "emoji" && project.emoji ? project.emoji : initials}
    {image && <Image key={url} src={url} width={24} height={24} alt="" unoptimized
      onLoad={event => { event.currentTarget.dataset.loaded = "true"; }} onError={() => setFailed(url)} />}
  </span>;
}
