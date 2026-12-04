import { setting } from "./env.ts";

export const upstreamSource = "https://github.com/sembrel/sembrel";

/** Public deployment metadata. Never use a URL containing credentials. */
export function sourceOffer() {
  const configured = setting("SOURCE_URL")?.trim();
  const version = setting("SOURCE_VERSION")?.trim();
  if (!configured) return { url: upstreamSource, version, upstream: true };

  try {
    const url = new URL(configured);
    if ((url.protocol === "https:" || url.protocol === "http:") && !url.username && !url.password) {
      return { url: url.href, version, upstream: false };
    }
  } catch {
    // An invalid deployment setting must not produce a link to unrelated source.
  }
  return { url: null, version, upstream: false };
}
