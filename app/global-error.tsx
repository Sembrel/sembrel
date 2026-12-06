"use client";

import "./theme.css";
import "./loading.css";
import { Problem } from "./loading-ui.tsx";
import { Logo } from "./ui.tsx";

const preferences = `try { var t = localStorage.getItem('sema-theme'); if (t === 'light' || t === 'dark') document.documentElement.dataset.theme = t; } catch {}`;

/** The root layout itself failed. It renders its own document, so it re-applies the saved theme. */
export default function GlobalError({ error, retry }: { error: Error & { digest?: string }; retry: () => void }) {
  return <html lang="en" suppressHydrationWarning>
    <head><title>Sembrel</title><script dangerouslySetInnerHTML={{ __html: preferences }} /></head>
    <body>
      <main className="startup" id="main">
        <Logo size={28} />
        <h1>Sembrel could not start this page</h1>
        <Problem title="The application shell failed to render" onRetry={retry}>
          Retry once. If it fails again, restart Sembrel and run <code>npm run doctor</code>.{error.digest && <> Reference <code>{error.digest}</code>.</>}
        </Problem>
      </main>
    </body>
  </html>;
}
