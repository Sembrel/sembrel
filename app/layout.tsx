import type { Metadata, Viewport } from "next";
import localFont from "next/font/local";
import { publicOrigin } from "../core/config.ts";
import "./theme.css";
import "./shell.css";
import "./views.css";
import "./site.css";
import "./loading.css";

// Self-hosted so builds never reach the network. Both are SIL OFL 1.1; licences live beside the files.
const inter = localFont({ src: "./fonts/inter-latin-opsz.woff2", variable: "--font-inter", weight: "100 900", display: "swap" });
const mono = localFont({ src: "./fonts/jetbrains-mono-latin-wght.woff2", variable: "--font-mono", weight: "100 800", display: "swap" });

const description = "The free and open-source, local-first knowledge layer for agentic software development.";

export const metadata: Metadata = {
  // Social images need an absolute origin: the configured public URL when hosted, the local address otherwise.
  metadataBase: new URL(publicOrigin() ?? "http://127.0.0.1:3000"),
  title: { default: "Sembrel", template: "%s · Sembrel" },
  description,
  applicationName: "Sembrel",
  openGraph: { title: "Sembrel — Software understood.", description, siteName: "Sembrel", type: "website" },
  twitter: { card: "summary_large_image", title: "Sembrel — Software understood.", description },
};

export const viewport: Viewport = {
  themeColor: [{ media: "(prefers-color-scheme: dark)", color: "#101011" }, { media: "(prefers-color-scheme: light)", color: "#fcfcfc" }],
};

const preferences = `if (/Mac|iPhone|iPad/.test(navigator.platform)) document.documentElement.dataset.apple = '';
try { var t = localStorage.getItem('sema-theme'); if (t === 'light' || t === 'dark') document.documentElement.dataset.theme = t; } catch {}`;

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return <html lang="en" className={`${inter.variable} ${mono.variable}`} suppressHydrationWarning>
    <head><script dangerouslySetInnerHTML={{ __html: preferences }} /></head>
    <body>{children}</body>
  </html>;
}
