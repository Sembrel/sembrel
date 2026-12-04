import { startTransition, useEffect, useMemo, useRef, useState } from "react";
import type { Cell, GraphTile } from "../core/graph-delivery.ts";
import { graphKey } from "../core/graph-delivery.ts";
import type { Request } from "./evidence.tsx";

export type GraphRead = <T>(query: Record<string, unknown>, signal: AbortSignal) => Promise<T>;

export function readGraph(request: Request, workspace: string, version: number, refresh: () => void): GraphRead {
  return async (query, signal) => {
    const reply = await request<{ data: never } | { stale: true }>({ action: "graph-read", workspace, version, query }, signal);
    if ("stale" in reply) {
      if (!signal.aborted) refresh();
      throw new Error("The map has changed. Updating the view…");
    }
    return reply.data;
  };
}

/** A small per-view cache. Abort obsolete requests and keep a previous answer during filter changes. */
export function useGraphRead<T>(read: GraphRead, namespace: string, query: Record<string, unknown> | null, scope = "") {
  const key = query ? JSON.stringify(query) : "";
  const [cache, setCache] = useState(() => new Map<string, T>());
  const [result, setResult] = useState<{ key: string; scope: string; namespace: string; data?: T; error?: string }>();
  const [attempt, setAttempt] = useState(0);
  const cacheKey = `${namespace}:${key}`;
  const cached = Boolean(key && cache.has(cacheKey));
  useEffect(() => {
    if (!key || cached) return;
    const controller = new AbortController();
    read<T>(JSON.parse(key), controller.signal).then(data => {
      if (controller.signal.aborted) return;
      startTransition(() => {
        setCache(old => {
          const entries = new Map(old);
          if (entries.size >= 24) entries.delete(entries.keys().next().value!);
          entries.set(cacheKey, data);
          return entries;
        });
        setResult({ key, scope, namespace, data });
      });
    }).catch(error => {
      if (!controller.signal.aborted) setResult({ key, scope, namespace, error: (error as Error).message });
    });
    return () => controller.abort();
  }, [read, namespace, key, scope, attempt, cacheKey, cached]);
  const saved = cached ? cache.get(cacheKey) : undefined;
  const matching = result?.namespace === namespace && result.key === key ? result : undefined;
  return { data: cached ? saved : matching?.data, previous: key && result?.scope === scope && result.namespace === namespace ? result.data : undefined,
    loading: Boolean(key && !cached && !matching), error: matching?.error,
    retry: () => { setResult(undefined); setAttempt(value => value + 1); } };
}

const noTiles: GraphTile[] = [];

export function useGraphTiles(read: GraphRead, namespace: string, cells: Cell[]) {
  const cache = useRef<{ namespace: string; tiles: Map<string, GraphTile> } | undefined>(undefined);
  const [answer, setAnswer] = useState<{ namespace: string; tiles: Map<string, GraphTile>; error?: string }>();
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    if (!cells.length) return;
    if (cache.current?.namespace !== namespace) cache.current = { namespace, tiles: new Map() };
    const kept = cache.current.tiles;
    const missing = cells.filter(cell => !kept.has(graphKey(cell.a, cell.x, cell.y)));
    if (!missing.length) return;
    const controller = new AbortController();
    const timer = setTimeout(() => {
      read<GraphTile[]>({ kind: "tiles", tiles: missing }, controller.signal).then(tiles => {
        if (controller.signal.aborted) return;
        for (const tile of tiles) kept.set(tile.key, tile);
        const visible = new Set(cells.map(cell => graphKey(cell.a, cell.x, cell.y)));
        for (const key of kept.keys()) if (kept.size > 72 && !visible.has(key)) kept.delete(key);
        startTransition(() => setAnswer({ namespace, tiles: new Map(kept) }));
      }).catch(error => {
        if (!controller.signal.aborted) setAnswer({ namespace, tiles: new Map(kept), error: (error as Error).message });
      });
    }, 55);
    return () => { controller.abort(); clearTimeout(timer); };
  }, [read, namespace, cells, attempt]);
  const known = answer?.namespace === namespace ? answer.tiles : undefined;
  const tiles = useMemo(() => !known ? noTiles : cells.flatMap(cell => known.get(graphKey(cell.a, cell.x, cell.y)) ?? []), [known, cells]);
  return { tiles, loading: cells.length > tiles.length, error: answer?.namespace === namespace ? answer.error : undefined,
    retry: () => { setAnswer(undefined); setAttempt(value => value + 1); } };
}
