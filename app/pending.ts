/**
 * Pending actions belong to the operation that started them, not to whichever element has focus.
 *
 * A capture-phase listener records the control a click or form submission activated, for the duration of that
 * event's dispatch, whatever the input (mouse, touch, pen or keyboard) and whether or not the browser focused it
 * (Safari does not focus buttons on click). An action started while that event is being handled claims the control;
 * one started elsewhere passes its control explicitly. A claimed control keeps its size and focusability, shows a
 * spinner, reports `aria-busy` and `aria-disabled`, and swallows further activations until the action settles, so a
 * second click cannot submit twice. Each action marks only its own control and list item, so unrelated actions stay
 * independent.
 */

const controlSelector = "button, input[type=submit], input[type=button], [role=button]";
const defaultScope = ".proposal, [data-busy-scope]";
let activation: { control: HTMLElement; at: number } | null = null;
let installed = 0;

function controlFor(event: Event) {
  if (event.type === "submit") {
    const form = event.target instanceof HTMLFormElement ? event.target : null;
    const submitter = (event as SubmitEvent).submitter;
    // Implicit submission (Enter in a field) reports the form's default button, or none in some browsers.
    return submitter instanceof HTMLElement ? submitter
      : form?.querySelector<HTMLElement>("button[type=submit], button:not([type]), input[type=submit]") ?? null;
  }
  return event.target instanceof Element ? event.target.closest<HTMLElement>(controlSelector) : null;
}

function record(event: Event) {
  const control = controlFor(event);
  if (!control) return;
  if (control.hasAttribute("data-pending")) {
    // The control's action is still running: ignore the repeat instead of starting a duplicate.
    event.preventDefault();
    event.stopImmediatePropagation();
    return;
  }
  const entry = { control, at: event.timeStamp };
  activation = entry;
  // React handles the event in the same dispatch; the record ends with the task that delivered it.
  setTimeout(() => { if (activation === entry) activation = null; }, 0);
}

/** Starts recording activations for this document; returns a function that stops. Safe to call more than once. */
export function trackActivations() {
  if (typeof document === "undefined") return () => {};
  if (installed++ === 0) {
    document.addEventListener("click", record, true);
    document.addEventListener("submit", record, true);
  }
  return () => {
    if (--installed === 0) {
      document.removeEventListener("click", record, true);
      document.removeEventListener("submit", record, true);
      activation = null;
    }
  };
}

/** The control whose click or submission is being handled right now, if any. */
export function activeControl() {
  return activation?.control.isConnected ? activation.control : null;
}

export type PendingOptions = {
  /** The control that started the action. Defaults to the one activated by the event being handled. */
  control?: HTMLElement | null;
  /** The list item the action affects, or a selector for the control's enclosing item. */
  scope?: HTMLElement | string | null;
};

/**
 * Marks an action as started, synchronously, before any request leaves. The returned function settles it: the
 * control and its item return to normal, and focus goes back to the control if it was there and the page dropped it
 * (a control disabled by a broader busy state loses focus).
 */
export function beginAction(options: PendingOptions = {}) {
  if (typeof document === "undefined") return () => {};
  const control = options.control === undefined ? activeControl() : options.control;
  if (!control) return () => {};
  const item = options.scope instanceof HTMLElement ? options.scope
    : options.scope === null ? null : control.closest<HTMLElement>(options.scope ?? defaultScope);
  const focused = control.contains(document.activeElement);
  const before = { busy: control.getAttribute("aria-busy"), disabled: control.getAttribute("aria-disabled") };
  control.setAttribute("data-pending", "");
  control.setAttribute("aria-busy", "true");
  control.setAttribute("aria-disabled", "true");
  item?.setAttribute("data-pending-scope", "");
  item?.setAttribute("aria-busy", "true");
  let settled = false;
  return () => {
    if (settled) return;
    settled = true;
    control.removeAttribute("data-pending");
    restore(control, "aria-busy", before.busy);
    restore(control, "aria-disabled", before.disabled);
    // Another action may still be running in the same item.
    if (item && !item.querySelector("[data-pending]")) {
      item.removeAttribute("data-pending-scope");
      item.removeAttribute("aria-busy");
    }
    if (focused) requestAnimationFrame(() => {
      if (control.isConnected && (!document.activeElement || document.activeElement === document.body)) control.focus({ preventScroll: true });
    });
  };
}

function restore(element: HTMLElement, name: string, value: string | null) {
  if (value === null) element.removeAttribute(name); else element.setAttribute(name, value);
}

/** Runs `work` as a pending action on its control; the control settles however the work ends. */
export async function withPending<T>(work: () => Promise<T>, options?: PendingOptions): Promise<T> {
  const settle = beginAction(options);
  try { return await work(); }
  finally { settle(); }
}
