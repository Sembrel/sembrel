import Link from "next/link";
import { ArrowRight, Github } from "lucide-react";
import { seedDemo } from "../core/service.ts";
import { Store } from "../core/store.ts";
import { sourceOffer } from "../core/source-offer.ts";
import { buildInfo } from "../core/build-info.ts";
import { taskContext } from "../core/task-context.ts";
import { markFaces, markFolds } from "./brand.ts";
import { Lockup } from "./ui.tsx";
import { SampleReader } from "./sample-reader.tsx";

const exampleTasks = ["Let note authors publish a draft", "Change the notes API response", "Change how notes are stored"];

/** Real output from the bundled Fieldnotes sample, computed at render time rather than mocked. */
function sampleOutput() {
  const store = new Store(":memory:");
  try {
    const workspace = seedDemo(store);
    return exampleTasks.map(task => {
      const { requirements, decisions, files, budget } = taskContext(store, workspace.id, task, { budget: 700 });
      return { task, requirements, decisions, files, budget };
    });
  } finally { store.close(); }
}

/** One face of the mark, used as the glyph for each of the three layers the product keeps apart. */
const faces = markFaces.split("Z").filter(Boolean).map(path => `${path}Z`);
function Face({ index }: { index: number }) {
  const top = [5.25, 26.25, 47.25][index];
  return <svg className="layer-face" viewBox={`5 ${top - 1} 54 13.5`} aria-hidden="true"><path d={faces[index]} fill="currentColor" /></svg>;
}

const layers = [
  { name: "Observed", text: "Features, systems, routes, data models and tests traced to the source file and its indexed revision." },
  { name: "Intended", text: "Requirements and decisions written and approved by people. When code changes, Sembrel proposes updates for review. It never rewrites approved intent." },
  { name: "Verified", text: "Implementation, test results and manual checks tied to a revision, so you can see the moment a change makes a past result stale." },
];

export function Site({ signIn, primary, message }: { signIn: string | null; primary: { href: string; label: string }; message?: string }) {
  const briefs = sampleOutput();
  const source = sourceOffer();
  const build = buildInfo();
  return <div className="site">
    <header className="site-header"><div className="site-frame">
      <Link href="/" className="brand" aria-label="Sembrel home"><Lockup height={20} /></Link>
      <nav aria-label="Product"><Link href="/docs">Docs</Link><Link href="/docs#self-hosting">Self-host</Link><Link href="/docs#security">Privacy</Link>
        {signIn && signIn !== primary.href && <a href={signIn} className="site-signin">Sign in</a>}
        <Link href={primary.href} className="button primary">{primary.label}</Link></nav>
    </div></header>
    <main>
      <section className="site-hero site-frame">
        <div className="site-hero-copy">
          <p className="site-support">Software understood.</p>
          <h1>Read between the lines of code.</h1>
          <p className="site-lede">Sembrel is the free and open-source, local-first knowledge layer for agentic software development. It connects implementation, product intent, architecture, and verification evidence into a living understanding of your software.</p>
          <p className="site-support">Your code. Your knowledge. Your machine. The complete local application is freely available, including optional local semantic intelligence.</p>
          <div className="action-row">{signIn ? <a href={primary.href} className="button primary site-cta"><Github size={15} /> {primary.label}</a>
            : <Link href={primary.href} className="button primary site-cta">{primary.label} <ArrowRight size={15} /></Link>}
            <Link href="/docs#start" className="button site-cta">Read the guide</Link></div>
          {message && <p role="status" className="site-message">{message}</p>}
        </div>
        <SampleReader briefs={briefs} />
      </section>

      <section className="site-layers site-frame" aria-labelledby="layers-heading">
        <div className="site-layers-intro">
          <h2 id="layers-heading" className="site-section-title">One ribbon, three faces.</h2>
          <p>The Sembrel mark is a single strip folded into three faces. The product works the same way: what the code does, what people intended, and what has been checked stay on separate faces, joined where they meet.</p>
          <svg className="layers-mark" viewBox="0 0 64 64" role="img" aria-label="The Sembrel mark, with its three faces labelled observed, intended and verified">
            {faces.map((d, index) => <path key={d} d={d} className={`face-${index}`} />)}<path d={markFolds} className="fold" /></svg>
        </div>
        <ol className="layers">{layers.map((layer, index) => <li key={layer.name}>
          <Face index={index} /><div><h3>{layer.name}</h3><p>{layer.text}</p></div></li>)}</ol>
      </section>

      <section className="site-steps site-frame" aria-labelledby="steps-heading">
        <h2 id="steps-heading" className="site-section-title">How it holds together</h2>
        <ol>
          <li><span>01</span><h3>Connect</h3><p>Install the GitHub App on a personal or organization account, or open a folder, Git checkout, or ZIP on your machine.</p></li>
          <li><span>02</span><h3>Review</h3><p>Pushes and merged pull requests update evidence incrementally. You accept, edit or defer each change from an inbox.</p></li>
          <li><span>03</span><h3>Verify</h3><p>Link requirements to their implementation, CI results and manual checks. Trace a changed file to the requirements and tests worth reviewing.</p></li>
          <li><span>04</span><h3>Hand it to agents</h3><p>Claude Code, Codex, Cursor and other MCP clients ask for budgeted task context. An optional local embedding model adds semantic matches without a provider API.</p></li>
        </ol>
      </section>

      <section className="site-fits site-frame" aria-labelledby="fits-heading">
        <h2 id="fits-heading" className="site-section-title">Where it fits</h2>
        <dl>
          <div><dt>Documentation</dt><dd>Drifts from the code. Sembrel ties every claim to a source revision and flags when it changes.</dd></div>
          <div><dt>Code search</dt><dd>Finds text. Sembrel adds approved intent, decisions and the dependencies around a change.</dd></div>
          <div><dt>Linear and GitHub</dt><dd>Selected issues connect to reviewed requirements and the pull requests that implement them.</dd></div>
          <div><dt>Agent memory</dt><dd>Private to one agent. Sembrel is shared, reviewed by people and attributed.</dd></div>
        </dl>
      </section>
    </main>
    <footer className="site-footer"><div className="site-frame">
      <Lockup height={16} />
      <nav aria-label="Footer"><Link href="/docs">Documentation</Link><Link href="/docs#self-hosting">Self-hosting</Link><Link href="/docs#security">Security &amp; privacy</Link><a href="/preview/fieldnotes.png">Fieldnotes screenshot</a><a href="https://www.gnu.org/licenses/agpl-3.0.html">AGPL-3.0-only</a>{source.url ? <a href={source.url}>{source.upstream ? "Upstream source code" : "Corresponding source code"}</a> : <span>Source URL configuration is invalid</span>}{source.version && <span>Version {source.version}</span>}</nav>
    </div><div className="site-frame site-build" aria-label="Running build">
      <span>Sembrel {build.version || "unknown version"}</span>
      <span>Build <code data-commit={build.commit || undefined}>{build.short || "not recorded"}</code>{build.dirty && " with uncommitted changes"}</span>
      {build.builtAt && <span>Built <time dateTime={build.builtAt}>{build.builtAt.slice(0, 16).replace("T", " ")} UTC</time></span>}
    </div></footer>
  </div>;
}
