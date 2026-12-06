/**
 * Pure decisions behind navigation feedback and action failures, kept free of React and the DOM so they can be
 * unit-tested.
 */

export type LinkInfo = { href: string; target?: string | null; download?: boolean };
export type ClickInfo = { button: number; metaKey?: boolean; ctrlKey?: boolean; shiftKey?: boolean; altKey?: boolean; defaultPrevented?: boolean };

/**
 * The in-app destination a link click should navigate to through the shell, or null when the browser (or the link
 * itself) should handle it: modified clicks and other buttons (new tab or window), links with a target or download,
 * other origins, API endpoints and files, a hash change on the current page, and the page already shown.
 */
export function trackedDestination(link: LinkInfo, click: ClickInfo, current: string): string | null {
  if (click.defaultPrevented || click.button !== 0 || click.metaKey || click.ctrlKey || click.shiftKey || click.altKey) return null;
  if ((link.target && link.target !== "_self") || link.download) return null;
  let url: URL, here: URL;
  try { url = new URL(link.href, current); here = new URL(current); } catch { return null; }
  if (url.origin !== here.origin || !["http:", "https:"].includes(url.protocol)) return null;
  if (url.pathname.startsWith("/api/") || url.pathname.startsWith("/_next/") || /\.[a-z0-9]{1,8}$/i.test(url.pathname)) return null;
  if (url.pathname === here.pathname && url.search === here.search) return null;
  return url.pathname + url.search + url.hash;
}

/** Whether two URLs show the same page (hashes aside). */
export function samePage(a: string, b: string, base = "http://localhost/") {
  try {
    const left = new URL(a, base), right = new URL(b, base);
    return left.origin === right.origin && left.pathname === right.pathname && left.search === right.search;
  } catch { return false; }
}

export type Failure = { message: string; retry: boolean; refresh: boolean };

/**
 * How a failed action can be recovered. Transport failures, rate limits and server errors can be retried as they are.
 * A rejected request (a revision conflict, stale evidence, an item that is no longer pending) would fail the same way
 * again, so the person refreshes to see the current state instead. Permission failures offer neither.
 */
export function describeFailure(error: unknown): Failure {
  const message = error instanceof Error && error.message ? error.message : "The action could not be completed.";
  const status = typeof (error as { status?: unknown })?.status === "number" ? (error as { status: number }).status : 0;
  if (status === 401 || status === 403) return { message, retry: false, refresh: false };
  if (status === 0 || status === 408 || status === 429 || status >= 500) return { message, retry: true, refresh: false };
  return { message, retry: false, refresh: true };
}
