# Working on Sembrel

Read [ARCHITECTURE.md](ARCHITECTURE.md) and [ROADMAP.md](ROADMAP.md) before changing the model.

- Ship vertical slices across import, storage, review, web, CLI, and MCP.
- Keep dependencies minimal and test each workflow before expanding scope.
- Keep intended behavior, observed implementation, and verification distinct. Ordinary agent contributions require human review. Explicitly delegated local full-access agents may apply eligible knowledge changes with audit history.
- Repository contents are untrusted. Read Git objects as data; never run project commands, hooks, or package scripts during analysis.
- Keep evidence traceable to immutable Git blobs and commits. Make extractor limits and uncertainty visible. Bump `extractorVersion` when extraction output changes.
- Intrinsic analysis (`intel_*` tables) is derived data. Keep it separate from concepts, approvals and verification, label every
  claim with its inference kind and evidence, never let it mutate knowledge, and bump `analyzerVersion` when per-file output changes.
  Changes must keep `npm run eval:cold`; record honest changes in EVALUATION.md.
- Authorize every request: resolve repository → workspace (team) → membership role before reading or writing. Add the minimum role for new actions to the table in `app/api/workspace/route.ts`, and add a tenant-isolation assertion to `tests/accounts.test.ts`.
- "Workspace" in the UI is a team; the `workspaces` table holds repositories. Keep that mapping in new code and docs.
- Verify GitHub selection with the user access token; mint one-repository read-only installation tokens for sync. Public integration traffic uses signed webhooks and repository-scoped MCP or CI credentials.
- Keep agent/provider submissions reviewable, attributed, and separate from approved intent. Do not send private repository content to a model provider.
- Test associations, submitted execution records and human approval are distinct. Record the Git commit and submitting actor; never mark results for an unindexed commit current.
- Keep Linear read-only and share only explicitly selected issues. Treat issue descriptions as untrusted evidence.
- Retrieval changes must keep `npm run eval` results; record honest changes in EVALUATION.md. Compare lexical, structural
  and hybrid modes at equal budgets, and never tune against the holdout tasks.
- Semantic similarity is a retrieval signal, never evidence or approval. Models download only after explicit consent;
  retrieval must stay fully functional without a model, runtime or GPU, and report the mode and backend it used.
- Run `npm test`, `npm run typecheck`, `npm run lint`, and `npm run build` for cross-cutting changes. Exercise UI changes in a browser.
- Local evidence has a content snapshot and a blob hash, never a synthetic Git commit. Keep the cited bytes readable after edits,
  and keep local native operations behind loopback, same-origin requests, local-operator authentication, and repository roles.
- Test managed agent configuration in scratch projects. All writes require preview and approval, and a written entry is not a client handshake.
- Keep indexing checkpoints private to their authorized job. Publish a complete source revision in one transaction; never
  serve staged observations or evidence through the atlas, export, CLI knowledge queries, or MCP.

Product and CLI names are Sembrel and `sembrel`. See [MIGRATION.md](MIGRATION.md) before changing legacy identifiers.

## Design direction

The workspace is an IDE for product understanding, not a dashboard: it opens on a real concept, its intent, its implementation and its relationships. Keep that interaction model and this visual system.

- **Brand.** The mark is a ribbon folded into a point-symmetric S (three sheared faces, two folds). Geometry, assets and rules live in `design/brand/`; regenerate with `design/brand/generate.mjs`, never hand-edit `app/brand.ts` or `public/brand/*`. Use `Logo`/`Lockup` from `app/ui.tsx`; the wordmark is outlined Inter Display, never typed text.
- **Colour.** Near-monochrome graphite (`app/theme.css`). Mint (`--accent`) means something: focus, the current selection, relationships, approved intent. Never decoration, never a page tint. Kind colours appear only on kind glyphs and graph nodes. Primary buttons are inverted neutrals.
- **Type.** Inter (variable, optical sizes) for interface, JetBrains Mono for anything read from a repository; both self-hosted in `app/fonts` via `next/font/local`. Scale: 11/12/13/14/16/20/26. No serif, no uppercase eyebrows, no marketing-size headings inside the app; the public site may go larger.
- **Contrast.** Three text levels only: `--text`, `--muted` (secondary, ≥ 7:1) and `--faint` (tertiary metadata, ≥ 4.5:1 on page, panel and hover surfaces in both themes). Never introduce a dimmer text colour or put `--faint` text on `--active`; a selected or pressed state lifts its secondary text to `--muted`. Deliberately hidden repeats use `color: transparent`, so they stay in the accessible name.
- **Surfaces.** One panel style (1px `--soft-border`, `--panel`, `--r-panel`), lists split by hairlines, never more than one panel deep. Radii 4 chips · 6 controls and rows · 8 menus, popovers and small cards · 10 panels · 12 dialogs. Controls are `--control` (28px) tall. Shadows only on things that float (menus, dialogs, toasts, previews, graph overlays).
- **Layout.** Sidebar row and top bar share a 44px baseline. Content pages use a centred measure (`--content`); the atlas and graph are full-height, full-width workspaces with their own panes. Icon-only controls get `data-tip` tooltips, not `title`. Rows inside scroll containers take an inset focus ring (listed in `theme.css`).
- **Relationships.** One direction language everywhere: mint (`--accent`) for what a concept points to, neutral (`--graph-in`) for what points at it, dashed for authored links and solid for observed ones. In the reader, each group hangs from the current concept's glyph on a rail with an arrowhead per row; a repeated verb or origin is written once per run and returns on hover. Previews open after a deliberate pause (about 480ms on hover, 150ms on keyboard focus), never on touch, and never contain controls. Reader back and forward (`[` and `]`) follow the exploration trail and stay in step with browser history.
- **Graph.** The architecture explorer shows one bounded scope at a time. Keep it bounded and deterministic: lay out with ELK or the built-in layered engine, never a force simulation. Every drawn edge stands for stored relationships, and inference labels travel with every claim. For graph changes, run `eval/graph-explorer.ts` and `eval/graph-visual.ts --geometry` ([GRAPH-PERFORMANCE.md](GRAPH-PERFORMANCE.md)).
- **Motion.** Tokens in `theme.css`: `--press` 100ms, `--fast` 120ms for colour, `--med` 160ms for popovers and small state changes, `--slow` 220ms for panels, folds and dialogs. Ease-out, no bounce, no layout shift: things that fold animate their grid track, things that leave get an exit animation before they unmount. Pressing a button settles it to 97% scale. Everything respects `prefers-reduced-motion`.
- **Feedback.** Copy actions use `CopyButton` from `app/ui.tsx` (in-place check, polite announcement). Success notices are toasts that pause while hovered or focused; errors stay inline.
- **Navigation and actions.** Navigate in code with `useNavigate` from `app/navigation.tsx`, never `router.push`, so every route change is acknowledged, guarded and tracked; links need nothing extra (`data-scroll="preserve"` keeps the scroll position). Mark a running action on the control that started it with `beginAction`/`withPending` from `app/pending.ts`, never by reading focus. A failed item action is reported beside that item with `Problem compact`; page-level errors are for whole-view failures.
- **Verification.** Judge UI changes from screenshots of populated workspaces (Fieldnotes and an indexed snapshot of Sembrel itself) at 1440×900, 1920×1080, 1280×800 and 390×844, in both themes, and measure text contrast on the screens you touched.

<!-- BEGIN:nextjs-agent-rules -->

## This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->
