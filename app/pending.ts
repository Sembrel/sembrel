/**
 * Acknowledges a mutation on the control that started it, synchronously, before any request leaves.
 *
 * The focused control (or a form's submit button when Enter was pressed in a field) shows its pending state, and the
 * list item it belongs to (`.proposal` or any `[data-busy-scope]`) dims so the rest of a list stays readable. The
 * returned function settles both and gives focus back if disabling the control dropped it to the page.
 */
export function markPending(scope = ".proposal, [data-busy-scope]") {
  const active = typeof document === "undefined" ? null : document.activeElement;
  if (!(active instanceof HTMLElement) || active === document.body) return () => {};
  const form = active.closest("form");
  const field = ["INPUT", "SELECT", "TEXTAREA"].includes(active.tagName);
  const control = active.closest("button") ?? (form && field ? form.querySelector<HTMLButtonElement>("button[type=submit], button:not([type])") : null);
  const item = (control ?? active).closest<HTMLElement>(scope);
  const marked = [control, item].filter((node): node is HTMLElement => Boolean(node));
  control?.setAttribute("data-pending", "");
  item?.setAttribute("data-pending-scope", "");
  for (const node of marked) node.setAttribute("aria-busy", "true");
  return () => {
    control?.removeAttribute("data-pending");
    item?.removeAttribute("data-pending-scope");
    for (const node of marked) node.removeAttribute("aria-busy");
    // A disabled control loses focus; return it after the control is enabled again, unless the person moved on.
    requestAnimationFrame(() => {
      if (active.isConnected && (!document.activeElement || document.activeElement === document.body)) active.focus({ preventScroll: true });
    });
  };
}
