"use client";

import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { createContext, useCallback, useContext, useEffect, useMemo, useOptimistic, useRef, useState, useTransition } from "react";
import type { ReactNode } from "react";
import { ViewSkeleton } from "./loading-ui.tsx";
import { samePage, trackedDestination } from "./interaction-rules.ts";

/**
 * Shell navigation state, kept out of the workspace component.
 *
 * Every in-app navigation goes through one mechanism, wherever it starts: a link anywhere on the page or in a dialog,
 * the command palette, a keyboard shortcut, code after an action, or the browser's back and forward buttons.
 * Navigations the shell starts run in a tracked transition with an optimistic destination, which exists exactly while
 * the navigation is in flight; history navigations are tracked until the router commits their URL. Only the small
 * consumers below re-render when the destination changes: the current view's subtree is passed through as
 * already-created children, so React skips it until the destination commits.
 */
export type Route = { view: string; workspace: string | null; team: string | null; entity: string | null };
type Pending = { destination: string | null; navigating: boolean };
/** `guard: false` skips leave guards, for a redirect after an action has already changed what the page shows. */
type Options = { scroll?: boolean; replace?: boolean; guard?: boolean };
/** Returns false to keep the person on the current page, e.g. after they decline to discard unsaved edits. */
type Guard = () => boolean;

const Navigate = createContext<(target: string, options?: Options) => boolean>(() => false);
const PendingNavigation = createContext<Pending>({ destination: null, navigating: false });
const Guards = createContext<Set<Guard> | null>(null);

/** What a same-origin workspace URL points at. Anything else (documents, exports, other routes) is left to the browser. */
export function routeOf(target: string): Route | null {
  const url = new URL(target, window.location.href);
  if (url.origin !== window.location.origin || url.pathname !== "/") return null;
  const params = url.searchParams;
  return { view: params.has("index") ? "index" : params.get("v") ?? "overview", workspace: params.get("w"), team: params.get("t"), entity: params.get("id") };
}

export function NavigationProvider({ children }: { children: ReactNode }) {
  const router = useRouter();
  const pathname = usePathname();
  const search = useSearchParams().toString();
  const committed = pathname + (search ? `?${search}` : "");
  const [pending, start] = useTransition();
  const [optimistic, setOptimistic] = useOptimistic<string | null>(null);
  // A back or forward navigation: the URL has changed, the page has not yet. It ends when the router commits any page.
  const [travel, setTravel] = useState<{ target: string; from: string } | null>(null);
  const history = travel?.from === committed ? travel.target : null;
  const [guards] = useState(() => new Set<Guard>());
  const clicked = useRef<HTMLAnchorElement | null>(null);

  const allowed = useCallback(() => [...guards].every(guard => guard()), [guards]);
  const navigate = useCallback((target: string, options: Options = {}) => {
    if (options.guard !== false && !allowed()) return false;
    const go = () => options.replace ? router.replace(target, { scroll: options.scroll ?? true }) : router.push(target, { scroll: options.scroll ?? true });
    // Re-requesting the page already shown is not a navigation the person should wait for.
    if (samePage(target, window.location.href, window.location.href)) { go(); return true; }
    setTravel(null);
    start(() => { setOptimistic(target); go(); });
    return true;
  }, [allowed, router, setOptimistic]);

  useEffect(() => {
    const click = (event: MouseEvent) => {
      const anchor = event.target instanceof Element ? event.target.closest("a[href]") : null;
      if (!(anchor instanceof HTMLAnchorElement)) return;
      const target = trackedDestination({ href: anchor.href, target: anchor.target, download: anchor.hasAttribute("download") }, event, window.location.href);
      if (!target) return;
      // The shell performs the navigation; the link (a next/link or a plain anchor) skips its own handling.
      event.preventDefault();
      if (!navigate(target, { scroll: anchor.dataset.scroll !== "preserve" })) return;
      clicked.current?.removeAttribute("data-navigating");
      anchor.setAttribute("data-navigating", "");
      clicked.current = anchor;
    };
    const popstate = () => {
      if (!samePage(window.location.href, committed, window.location.href)) setTravel({ target: window.location.pathname + window.location.search, from: committed });
    };
    document.addEventListener("click", click, true);
    window.addEventListener("popstate", popstate);
    return () => { document.removeEventListener("click", click, true); window.removeEventListener("popstate", popstate); };
  }, [navigate, committed]);

  const destination = optimistic ?? history;
  useEffect(() => {
    if (destination) return;
    clicked.current?.removeAttribute("data-navigating");
    clicked.current = null;
  }, [destination]);

  const value = useMemo(() => ({ destination, navigating: pending || Boolean(history) }), [destination, pending, history]);
  return <Navigate.Provider value={navigate}>
    <Guards.Provider value={guards}>
      <PendingNavigation.Provider value={value}>{children}</PendingNavigation.Provider>
    </Guards.Provider>
  </Navigate.Provider>;
}

/** Navigates through the shell. Returns false when a leave guard kept the person on the page. */
export const useNavigate = () => useContext(Navigate);

/**
 * While `active`, asks before any in-app navigation leaves the page (links, the palette, shortcuts, code), and before
 * the document unloads. History navigations cannot be held back; they keep the browser's own behaviour.
 */
export function useLeaveGuard(active: boolean, message: string) {
  const guards = useContext(Guards);
  useEffect(() => {
    if (!active || !guards) return;
    const guard = () => window.confirm(message);
    const unload = (event: BeforeUnloadEvent) => { event.preventDefault(); event.returnValue = ""; };
    guards.add(guard);
    window.addEventListener("beforeunload", unload);
    return () => { guards.delete(guard); window.removeEventListener("beforeunload", unload); };
  }, [active, guards, message]);
}

/** The pending destination relative to what is on screen now. */
export function usePendingRoute(current: { view: string; workspace?: string; team?: string }) {
  const { destination, navigating } = useContext(PendingNavigation);
  const route = destination ? routeOf(destination) : null;
  const switchingProject = Boolean(route && (route.workspace ? route.workspace !== current.workspace
    : route.team ? route.team !== current.team : false));
  const changingView = Boolean(route && route.view !== current.view);
  return { destination, navigating, route: route && (switchingProject || changingView) ? route : null, switchingProject, changingView };
}

/** A view change still in flight after this long shows the destination's skeleton; faster responses swap straight in. */
export const skeletonDelay = 140;

/**
 * Renders a value only while a navigation is in flight, for small pieces of the shell (a pending dot, a title).
 * `render` receives the destination and whether its skeleton is showing.
 */
export function WhilePending({ current, render }: {
  current: { view: string; workspace?: string; team?: string };
  render: (pending: ReturnType<typeof usePendingRoute> & { skeleton: boolean }) => ReactNode;
}) {
  const pending = usePendingRoute(current);
  const skeleton = useSkeleton(pending);
  return render({ ...pending, skeleton });
}

function useSkeleton({ destination, changingView, switchingProject }: ReturnType<typeof usePendingRoute>) {
  const [revealed, setRevealed] = useState<string | null>(null);
  useEffect(() => {
    if (!destination || !changingView || switchingProject) return;
    const timer = setTimeout(() => setRevealed(destination), skeletonDelay);
    return () => clearTimeout(timer);
  }, [destination, changingView, switchingProject]);
  // Another project's content never stays on screen under the new project's name: switching replaces it at once.
  return Boolean(destination && (switchingProject || (changingView && revealed === destination)));
}

/**
 * The main region. While a navigation is in flight it is busy and its current content dims; once the destination's
 * skeleton is due it replaces the content. A navigation within the view (another concept, another page of results)
 * keeps the content and dims it only if the response is slow, so quick reader steps do not flicker.
 */
export function RouteMain({ current, dataView, lens, persistent, children }: {
  current: { view: string; workspace?: string; team?: string }; dataView: string;
  /** The tab row for `view`; `skeleton` says another view's skeleton is showing, `target` is the destination being opened. */
  lens: (view: string, skeleton: boolean, target?: string) => ReactNode;
  /** Messages that stay visible whichever content is shown. */
  persistent?: ReactNode; children: ReactNode;
}) {
  const pending = usePendingRoute(current);
  const skeleton = useSkeleton(pending) && pending.route ? pending.route : null;
  const kinds = ["feature", "system", "requirement", "decision"];
  const view = skeleton ? (kinds.includes(skeleton.view) ? (skeleton.entity ? "entity" : "kind") : skeleton.view) : dataView;
  return <main className="main" id="main" aria-busy={pending.navigating || undefined} data-view={view}
    data-navigation={pending.navigating ? (pending.route ? "view" : "local") : undefined}>
    {lens(skeleton ? skeleton.view : current.view, Boolean(skeleton), pending.route?.view)}
    {persistent}
    {skeleton ? <ViewSkeleton view={skeleton.view} entity={Boolean(skeleton.entity)} immediate route /> : children}
  </main>;
}
