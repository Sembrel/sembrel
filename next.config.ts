import type { NextConfig } from "next";

const config: NextConfig = {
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
};

export default config;
