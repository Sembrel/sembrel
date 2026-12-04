const windows = new Map<string, { count: number; reset: number }>();

/**
 * Fixed-window limiter held in process memory. It protects a single-node deployment; run one web process or put
 * an equivalent limit at the reverse proxy when scaling out.
 */
export function allow(key: string, max: number, windowMs = 60_000, clock = Date.now()) {
  if (windows.size > 20_000) for (const [name, item] of windows) if (item.reset <= clock) windows.delete(name);
  // Hard cap against rotating keys: drop the oldest windows (Map keeps insertion order).
  if (windows.size > 50_000) for (const name of [...windows.keys()].slice(0, windows.size - 40_000)) windows.delete(name);
  const current = windows.get(key);
  if (!current || current.reset <= clock) {
    windows.set(key, { count: 1, reset: clock + windowMs });
    return true;
  }
  current.count += 1;
  return current.count <= max;
}

export function resetLimits() {
  windows.clear();
}
