import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { NextConfig } from "next";
import { PHASE_PRODUCTION_SERVER } from "next/constants";

/** Reads HEAD without a git binary (the image's build stage has none): a detached hash, a loose ref or a packed ref. */
function headCommit(): string | undefined {
  try {
    const head = readFileSync(join(".git", "HEAD"), "utf8").trim();
    if (!head.startsWith("ref: ")) return /^[0-9a-f]{40}$/.test(head) ? head : undefined;
    const ref = head.slice(5);
    try { return readFileSync(join(".git", ref), "utf8").trim(); } catch {}
    return readFileSync(join(".git", "packed-refs"), "utf8").split(/\r?\n/).find(line => line.endsWith(` ${ref}`))?.slice(0, 40);
  } catch { return undefined; }
}

function git(...args: string[]) {
  try { return execFileSync("git", args, { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], timeout: 5000 }).trim(); } catch { return undefined; }
}

/**
 * Identifies the build itself, captured once when it is compiled and inlined into the bundle, so a running server reports
 * what it was built from rather than whatever the checkout holds now. CI can supply SEMBREL_BUILD_COMMIT instead.
 */
function buildStamp() {
  const commit = process.env.SEMBREL_BUILD_COMMIT?.trim() || git("rev-parse", "HEAD") || headCommit() || "";
  const status = process.env.SEMBREL_BUILD_COMMIT ? undefined : git("status", "--porcelain", "--untracked-files=no");
  const { version } = JSON.parse(readFileSync("package.json", "utf8")) as { version: string };
  return {
    SEMBREL_BUILD_VERSION: version,
    SEMBREL_BUILD_COMMIT: /^[0-9a-f]{7,40}$/i.test(commit) ? commit.toLowerCase() : "",
    SEMBREL_BUILD_DIRTY: status === undefined ? "" : String(status.length > 0),
    SEMBREL_BUILD_TIME: new Date().toISOString(),
  };
}

const config = (phase: string): NextConfig => ({
  // Only a build (or the dev server) records the stamp; `next start` must not replace it with the current checkout's.
  ...(phase === PHASE_PRODUCTION_SERVER ? {} : { env: buildStamp() }),
  devIndicators: false,
  turbopack: { root: process.cwd() },
  // Native inference runtimes load from node_modules at run time; they are optional and never bundled.
  serverExternalPackages: ["typescript", "@huggingface/transformers", "onnxruntime-node", "sharp"],
  poweredByHeader: false,
  async headers() {
    return [{
      source: "/:path*",
      headers: [
        // Script sources are not restricted because Next.js and the theme bootstrap use inline scripts.
        { key: "Content-Security-Policy", value: "frame-ancestors 'none'; base-uri 'self'; object-src 'none'" },
        { key: "X-Frame-Options", value: "DENY" },
        { key: "X-Content-Type-Options", value: "nosniff" },
        { key: "Referrer-Policy", value: "same-origin" },
        { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=()" },
      ],
    }];
  },
});

export default config;
