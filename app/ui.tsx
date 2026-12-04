"use client";

import { Check, CircleAlert, CircleCheck, CircleDot, Copy, Diamond, FileCheck2, Layers3, SquareStack, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import type { ReactNode } from "react";
import type { Kind, Verification } from "../core/model.ts";
import { lockup, markFaces, markFolds } from "./brand.ts";

export const kindUi = {
  feature: { label: "Features", singular: "Feature", icon: SquareStack, description: "Product capabilities and application routes" },
  system: { label: "Systems", singular: "System", icon: Layers3, description: "Modules, storage, and infrastructure" },
  requirement: { label: "Requirements", singular: "Requirement", icon: FileCheck2, description: "Expected behavior and business rules" },
  decision: { label: "Decisions", singular: "Decision", icon: Diamond, description: "Choices made and the reasons behind them" },
};

/** The Sembrel mark: a ribbon folded into an S. Faces take the current colour; folds a tone of it. */
export function Logo({ size = 20, className = "", animatedFaces = false }: { size?: number; className?: string; animatedFaces?: boolean }) {
  return <svg className={`mark ${className}`} aria-hidden="true" width={size} height={size} viewBox="0 0 64 64" fill="none">
    {animatedFaces ? markFaces.split(/(?=M)/).map((face, index) =>
      <path key={face} className={`index-face face-${index}`} d={face} fill="currentColor" />)
      : <path d={markFaces} fill="currentColor" />}
    <path className="fold" d={markFolds} fill="currentColor" />
  </svg>;
}

/** Mark and wordmark as one outlined lockup, identical to public/brand/sembrel-lockup.svg. */
export function Lockup({ height = 20, label = "sembrel" }: { height?: number; label?: string }) {
  const [, , width, tall] = lockup.viewBox.split(" ").map(Number);
  return <svg className="lockup mark" role="img" aria-label={label} height={height} width={Math.round(height * width / tall)} viewBox={lockup.viewBox} fill="none">
    <g transform={lockup.markTransform}><path d={markFaces} fill="currentColor" /><path className="fold" d={markFolds} fill="currentColor" /></g>
    <path transform={lockup.wordTransform} d={lockup.word} fill="currentColor" />
  </svg>;
}

/** Sembrel's four kind glyphs: square feature, hexagon system, ring requirement, diamond decision. Drawn on a 16px grid. */
const shapes: Record<Kind, ReactNode> = {
  feature: <rect x="3" y="3" width="10" height="10" rx="2" />,
  system: <path d="M8 1.9 13.3 4.95v6.1L8 14.1 2.7 11.05v-6.1Z" />,
  requirement: <><circle cx="8" cy="8" r="5.3" /><circle cx="8" cy="8" r="1.7" fill="currentColor" fillOpacity="1" stroke="none" /></>,
  decision: <path d="M8 2 14 8 8 14 2 8Z" />,
};

/** The bare shape, for use inside another SVG. Takes its colour from `currentColor`. */
export function KindShape({ kind }: { kind: Kind }) {
  return <g fill="currentColor" fillOpacity=".14" stroke="currentColor" strokeWidth="1.4" strokeLinejoin="round">{shapes[kind]}</g>;
}

export function KindIcon({ kind, size = 16 }: { kind: Kind; size?: number }) {
  return <span className={`kind-icon ${kind}`}><svg aria-hidden="true" width={size} height={size} viewBox="0 0 16 16"><KindShape kind={kind} /></svg></span>;
}

const sentence = (value: string) => value.charAt(0).toUpperCase() + value.slice(1);

export function Status({ value, label }: { value: Verification; label?: string }) {
  const Icon = value === "verified" ? CircleCheck : value === "inferred" ? CircleDot : CircleAlert;
  return <span className={`status ${value}`}><Icon size={13} aria-hidden="true" />{label ?? sentence(value)}</span>;
}

export function dateLabel(value: string) {
  return `${value.slice(0, 10)} · ${value.slice(11, 16)} UTC`;
}

export function hrefFor(workspace?: string, view?: string, entity?: string, team?: string) {
  const params = new URLSearchParams();
  if (workspace) params.set("w", workspace);
  else if (team) params.set("t", team);
  if (view && view !== "overview") params.set("v", view);
  if (entity) params.set("id", entity);
  return params.size ? `/?${params}` : "/";
}

/** Copies a value and confirms in place: the icon becomes a check and the label says so, then both settle back. */
export function CopyButton({ value, label = "Copy", copied = "Copied", iconOnly = false, className = "button", side }: {
  value: string; label?: string; copied?: string; iconOnly?: boolean; className?: string; side?: "left" | "right" | "top";
}) {
  const [state, setState] = useState<"" | "done" | "failed">("");
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);
  const text = state === "done" ? copied : state === "failed" ? "Select and copy manually" : label;
  return <button type="button" className={`${className} copy-button`} data-copied={state === "done" ? "" : undefined}
    aria-label={iconOnly ? label : undefined} data-tip={iconOnly ? text : undefined} data-tip-side={iconOnly ? side : undefined}
    onClick={async () => {
      try { await navigator.clipboard.writeText(value); setState("done"); } catch { setState("failed"); }
      clearTimeout(timer.current);
      timer.current = setTimeout(() => setState(""), 1_600);
    }}>
    {state === "done" ? <Check size={13} aria-hidden="true" /> : <Copy size={13} aria-hidden="true" />}
    {!iconOnly && <span>{text}</span>}
    <span className="sr-only" role="status">{state === "done" ? copied : state === "failed" ? "Copy failed" : ""}</span>
  </button>;
}

export function Dialog({ title, onClose, children, compact = false, wide = false }: {
  title: ReactNode; onClose: () => void; children: ReactNode; compact?: boolean; wide?: boolean;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const dialog = ref.current;
    dialog?.showModal();
    dialog?.querySelector<HTMLElement>("[data-autofocus]")?.focus();
    return () => { dialog?.close(); };
  }, []);
  return <dialog ref={ref} className={`dialog${compact ? " compact-dialog" : ""}${wide ? " wide-dialog" : ""}`} aria-labelledby="dialog-title"
    onCancel={event => { event.preventDefault(); onClose(); }}
    onClick={event => { if (event.target === ref.current) {
      const bounds = ref.current.getBoundingClientRect();
      if (event.clientX < bounds.left || event.clientX > bounds.right || event.clientY < bounds.top || event.clientY > bounds.bottom) onClose();
    } }}>
    <header className="dialog-header"><h2 id="dialog-title">{title}</h2><button className="icon-button" onClick={onClose} aria-label="Close dialog"><X size={16} /></button></header>
    {children}
  </dialog>;
}

export function Empty({ title, children }: { title: string; children: ReactNode }) {
  return <div className="empty-state"><Logo size={22} className="empty-mark" /><h3>{title}</h3><div>{children}</div></div>;
}
