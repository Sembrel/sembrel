"use client";

import { useRouter } from "next/navigation";
import { createContext, useCallback, useContext, useEffect, useOptimistic, useState, useTransition } from "react";
import type { ReactNode } from "react";
import { ViewSkeleton } from "./loading-ui.tsx";

/**
 * Shell navigation state, kept out of the workspace component.
 *
 * Every shell navigation runs in one tracked transition with an optimistic destination, which exists exactly while
 * the navigation is in flight. Only the small consumers below re-render when it changes: the current view's
 * subtree is passed through as already-created children, so React skips it until the destination commits.
 */
export type Route = { view: string; workspace: string | null; team: string | null; entity: string | null };
type Pending = { destination: string | null; navigating: boolean };

const Navigate = createContext<(target: string) => void>(() => {});
const PendingNavigation = createContext<Pending>({ destination: null, navigating: false });

/** What a same-origin workspace URL points at. Anything else (documents, exports, other routes) is left to the browser. */
export function routeOf(target: string): Route | null {
  const url = new URL(target, window.location.href);
  if (url.origin !== window.location.origin || url.pathname !== "/") return null;
  const params = url.searchParams;
  return { view: params.has("index") ? "index" : params.get("v") ?? "overview", workspace: params.get("w"), team: params.get("t"), entity: params.get("id") };
}

export function NavigationProvider({ children }: { children: ReactNode }) {
  const router = useRouter();
  const [navigating, start] = useTransition();
  const [destination, setDestination] = useOptimistic<string | null>(null);
  const navigate = useCallback((target: string) => start(() => { setDestination(target); router.push(target); }), [router, setDestination]);
  return <Navigate.Provider value={navigate}>
    <PendingNavigation.Provider value={{ destination, navigating }}>{children}</PendingNavigation.Provider>
  </Navigate.Provider>;
}

export const useNavigate = () => useContext(Navigate);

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
 * skeleton is due it replaces the content. `lens` draws the tab row for whichever view is shown.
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
  return <main className="main" id="main" aria-busy={pending.navigating || undefined} data-view={view}>
    {lens(skeleton ? skeleton.view : current.view, Boolean(skeleton), pending.route?.view)}
    {persistent}
    {skeleton ? <ViewSkeleton view={skeleton.view} entity={Boolean(skeleton.entity)} immediate route /> : children}
  </main>;
}
