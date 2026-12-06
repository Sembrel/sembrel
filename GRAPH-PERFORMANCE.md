# Architecture explorer

The Graph view is an architecture explorer. It shows one bounded scope at a time: the project's areas, one area's
groups, or one group's concepts. You move between scopes by opening a node, following a breadcrumb, or stepping back
and forward through history. Four perspectives share the same focus concept:

- **Systems** shows the containment hierarchy and the relationships drawn between its parts.
- **Dependencies** traces up to three hops in or out, marks cycles, and finds a path between two concepts.
- **Behavior** shows possible source-order paths from code intelligence.
- **Impact** shows change impact.

This document records the design, how it was chosen, and the measurements. The previous renderer (React Flow, cards
with semantic zoom) and its measurement history are in Git history up to commit `b28f74c`.

![Orders area of the synthetic 10,000-concept fixture](design/graph/explorer-dark-scope.png)

## What the map means

The explorer shows indexed knowledge. It never creates, merges, approves or deletes a concept.

- **Grouping is presentation.** `core/graph.ts` groups concepts into areas in this order:
  1. recorded parent concepts;
  2. route segments and directories;
  3. import neighbours.

  `ScopeModel` (`core/graph-scope.ts`) divides a large area into sections, and sections into blocks of real
  directories. Every scope's inspector states its grouping basis ("Inferred from route paths, source directories")
  and that grouping never changes a concept, its relationships or its approval.
- **Edges are relationships that exist.** An edge between containers aggregates the indexed relationships between
  their members, with a count. There are no invented or placeholder edges. A test asserts that every drawn edge stands
  for at least one stored relationship.
  - The edge inspector loads the underlying relationships (`between`) and lists each one with:
    - its source, label and target, and the cited source file;
    - its direction;
    - its origin: *extracted* (read by the indexer) or *authored* (written by a person);
    - whether it is part of a cycle;
    - the published graph version it was read from.
  - Authored links are dashed and extracted links are solid. Approved and inferred concepts differ by glyph, label and
    border style, not by colour alone.
  - Behavior steps carry their own inference label: *extracted*, *resolved* or *heuristic*, and *conditional* where a
    branch may not run. The panel says these are possible paths in source order, not runtime traces or test results.
- **Impact separates possible from established.** It reuses `change-impact`. Possible impact follows indexed
  relationships. It is not established until linked intent and tests are reviewed. Linked requirements show their
  approval and test state.
- **Every page is bounded.** A scope shows at most 30 member nodes (`scopePageSize`) and 6 outside neighbours
  (`externalLimit`). It draws at most `max(24, 2.2 × nodes)` edges; weaker connections are listed per node in the
  inspector and counted in the status line ("66 connections drawn · 305 weaker not drawn"). Dependencies return at
  most 120 nearest concepts and report the true total.

## Choosing a direction

Three directions were prototyped against Fieldnotes, Sembrel's own source, Hono, React, and synthetic 10,000- and
100,000-concept fixtures:

1. **Topology map.** One zoomable map of every area, as before. It is good for shape. At 10,000 concepts it still
   needed semantic zoom, tiles and a link budget, and readable text appeared only after deep zoom.
2. **Focused relationship graph.** Start from one concept and expand neighbours. Good for "what does this touch",
   but it has no overview, and a newcomer cannot tell where to start.
3. **Progressive system exploration.** One scope at a time, each small enough to lay out properly and read at a
   normal zoom. Focused dependency, behaviour and impact views branch from any concept.

Direction 3 was implemented, with direction 2 as the Dependencies perspective. It is the only one whose drawn size is
independent of repository size. Every scope in the 10,000- and 100,000-concept fixtures and every scope of the real
repositories passes the geometry checks below.

## Layout engines

`eval/graph-layout-compare.ts` gave four engines the same scopes, node sizes, edges and spacing. It scored them with
`layoutQuality`, which counts node overlaps, edge segments through nodes they do not connect, crossings, edge length
and bends. Each engine ran twice to check determinism. These are single runs on one machine, with scopes at the
earlier 48-node page size.

| Scopes (nodes / edges) | Engine | Median / p95 ms | Through nodes | Crossings | Bends |
|---|---|---:|---:|---:|---:|
| Sembrel, 14 (161 / 213) | built-in layered | 0.2 / 4.6 | 0 | 236 | 588 |
| | Dagre | 2.2 / 24 | 74 | 174 | 387 |
| | **ELK layered** | 27.1 / 121.7 | 0 | **100** | **378** |
| | Graphviz dot (WASM) | 1.8 / 71.7 | 0 | 102 | 942 |
| Hono, 60 (526 / 663) | built-in | 0.3 / 4.4 | 0 | 852 | 1,952 |
| | Dagre | 2.8 / 29 | 146 | 656 | 1,405 |
| | **ELK** | 23.1 / 61.2 | 0 | 637 | **1,208** |
| | Graphviz | 2.3 / 21 | 0 | 546 | 2,808 |
| React, 43 (890 / 747) | built-in | 0.2 / 13.5 | 0 | 1,764 | 2,696 |
| | Dagre | 3.6 / 34.1 | 491 | 1,168 | 2,079 |
| | **ELK** | 25.6 / 80.1 | 0 | 1,008 | **1,406** |
| | Graphviz | 3.4 / 30.2 | 0 | 1,164 | 3,534 |
| Synthetic 10k, 60 (2,308 / 3,486) | built-in | 4.2 / 9.2 | 0 | 7,559 | 12,350 |
| | Dagre | 24.7 / 43.1 | 3,632 | 6,417 | 10,294 |
| | **ELK** | 53.8 / 98.4 | 0 | 5,022 | **6,692** |
| | Graphviz | 14.3 / 33.6 | 0 | 4,399 | 17,190 |

All four were deterministic and none overlapped nodes.

- **Dagre** (MIT) routes edges through unrelated nodes.
- **Graphviz** (EPL-1.0 engine in a WASM build) has the fewest crossings on two datasets. Its spline output, converted
  to orthogonal segments, has two to three times ELK's bends, and its WASM build adds 1–2 MB to the distribution.
- **ELK Layered** (`elkjs`, EPL-2.0 OR GPL-3.0-or-later) has the fewest bends everywhere and the fewest crossings on
  two datasets, with native orthogonal routing.

**ELK lays out architecture scopes.** It runs in the server's graph worker. Its result is cached per published graph
version, so the browser never downloads it.

- Sembrel uses ELK under GPL-3.0-or-later, which combines with AGPL-3.0-only; see
  [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
- A fixed seed and model-order input make it deterministic.
- Scopes with more than 900 edges, and any ELK failure, fall back to the built-in engine. The decision depends on
  size, never on time, so the same scope always gets the same layout.
- Dependency and path views use the built-in engine (`core/graph-layout.ts`) with fixed layers, one column per hop,
  so distance reads left to right.

No force simulation is used anywhere.

## Rendering and the client

The previous renderer drew every area with React Flow, semantic zoom and viewport tiles. At 10,000 concepts it
produced 6 MiB of decoded navigation and repeated GPU raster work during zoom. The explorer draws one scope:

- **Nodes** are DOM `<button>` elements: real focus, keyboard activation and accessible names, with no hit-testing
  code.
- **Edges** are one SVG layer of orthogonal paths with rounded corners. Each arrowhead uses `context-stroke`, so it
  matches its edge's state. Each edge has a wider invisible hit path.
- **The camera** is a plain class outside React (`CameraController` in `app/graph.tsx`). It writes one `transform` on
  `.x-world` and promotes the layer only while moving.
  - Wheel, trackpad, pinch and drag are anchored at the cursor.
  - Fit and centre animate with ease-out, and land at once under `prefers-reduced-motion`.
  - When fitting a scope would drop below a readable zoom (0.68), the camera centres the selection or the scope's
    medoid at that zoom.
- **Separation of concerns.** Meaning (`ScopeModel`), layout (`graph-elk.ts`, `graph-layout.ts`), rendering
  (`NodeView`, `EdgeLayer`), camera, selection and inspector are separate. Selection and hover change classes only;
  they never re-lay out or re-render the edge geometry.
- **Delivery.**
  - `graph-read` serves `overview`, `scope` (with optional `reveal`), `concept`, `between`, `dependencies`, `path` and
    `relationship` queries. Each checks repository membership first.
  - Responses carry the graph version. A newer version answers `{stale: true}`, and the client reloads the overview.
  - Every request is cancelled with an `AbortController` when it is superseded.
  - Server-side ELK work is not interrupted. It is bounded by the edge limit and its result stays in the per-version
    cache (48 scopes), so an abandoned layout is reused rather than wasted.

### Interaction model

| Action | Mouse / touch | Keyboard |
|---|---|---|
| Select, inspect | click | arrow keys move to the nearest neighbour; focus follows |
| Open a container, or a concept's dependencies | double-click | Enter |
| Up one level | breadcrumb | Backspace, Alt+↑ |
| History | toolbar arrows, browser Back | `[` and `]` |
| Perspectives | tabs | 1–4 |
| Zoom, fit | wheel, pinch, controls | `+`, `-`, `0`, `f` |
| Clear | click the background | Escape |
| Search | the finder | Ctrl K opens the command palette; "/" belongs to it |

The finder searches name, identifier, path and description across the whole repository. It shows feedback at once,
results within 120 ms of typing pausing, and Enter reveals the concept in the scope and page that show it.

On phones (≤ 719 px) the inspector becomes a bottom sheet over 48% of the screen, and the camera centres in the area
above it.

## Measurements

**Setup.** Windows 11, Intel Core i5-1335U, 63.7 GiB RAM, Chrome 158, Node 26.13. Production build over loopback,
headless Chrome at 1440 × 900, dark theme, no throttling.

**Datasets.**

- Synthetic fixtures from `eval/graph-seed.ts`, with seed 7.
- React and Hono indexed at public commits.
- Sembrel's own source.

**Harnesses.** `eval/graph-interaction.ts` (frame rates and timings), `eval/graph-departure.ts` (leaving Graph) and
`eval/graph-explorer.ts` (behaviour). These are single runs on one machine. *n* is the number of samples within a run.

### Before and after

| | Synthetic 10,000, old | Synthetic 10,000, new | Synthetic 100,000, old | Synthetic 100,000, new |
|---|---:|---:|---:|---:|
| First node, cold server | 4,866 ms | 1,877 ms | 19,999 ms | 4,468 ms |
| First node, warm server | — | 794–845 ms | — | 671–827 ms |
| Trackpad pan | 42 fps | 60 fps | 43 fps | 60 fps |
| Pinch zoom | 31.5 fps | 59.9 fps | 34 fps | 60 fps |
| Zoom across levels | 28 fps | 60 fps | 22 fps (433 ms frame) | 60 fps |
| Selection to inspector | 175 ms | 47 ms | 124 ms | 64 ms |
| Frame rate while selecting | 17 fps | 60 fps | — | 60 fps |
| Graph reads at first view | 6,173 KiB decoded* | 54 KiB | — | 91 KiB |
| Whole-page DOM elements | 1,389* | 1,011 | — | 977 |
| Page JS heap | 22 MiB* | 11.6 MiB | — | 11.9 MiB |

\* From the previous renderer's recorded measurements at 10,000 concepts.

The worst frame in any pan, pinch or zoom scenario was 33 ms at both sizes, in fewer than 1% of frames.

| Operation (n) | Synthetic 10,000, median / p95 / worst | Synthetic 100,000 | React | Target |
|---|---:|---:|---:|---:|
| Open a scope (4) | 204 / 213 / 213 ms | 234 / 266 / 266 | 113 / 134 / 134 | < 300 cached |
| History back (4) | 49 / 50 / 50 | 47 / 54 / 54 | 34 / 47 / 47 | < 300 |
| Search feedback (5) | 32 / 33 / 33 | 31 / 32 / 32 | 31 / 33 / 33 | < 100 |
| Search results (5) | 194 / 233 / 233 | 248 / 1,098 / 1,098 | 181 / 199 / 199 | < 300 |
| Inspector after select (1) | 49 | — | — | < 50 selection |

Leaving Graph for Connections (`graph-departure.ts`, 8 rounds):

| Case | Feedback median / p95 / worst | Paint median / worst |
|---|---:|---:|
| 10,000, warm | 16 / 35 / 35 ms | 56 / 103 ms |
| 10,000, cold reload every round | 15 / 132 / 132 | 88 / 239 |
| Fieldnotes, fresh browser | 11 / 163 / 163 (pass 0) | 40 / 199 |
| Leaving Members, for comparison | 8–13 / 11–15 / 11–15 | 24–48 / 55–56 |

The scripts in these slow first frames run for under 25 ms. The rest of the frame is the GPU flush recorded in
[NAVIGATION-PERFORMANCE.md](NAVIGATION-PERFORMANCE.md). Leaving Graph stops animation frames and cancels map
requests (`eval:ux` checks both).

### Targets not met

- **Initial overview under 1 s.** This holds only on a warm server. A cold server builds the grouping and scope
  model for the whole repository first: 1.9 s at 10,000 concepts and 4.5 s at 100,000.
- **Search results under 300 ms.** One 100,000-concept search took 1,098 ms. Search runs over the whole repository's
  knowledge, not the graph.
- **Leaving Graph under 100 ms.** This holds at the median. The first departure in a fresh browser process still
  takes 130–165 ms.

## Validation

- **Unit and integration tests** (`tests/graph.test.ts`, 12 tests):
  - Layout: deterministic; ELK deterministic, with its size fallback.
  - Geometry: no overlaps; edge endpoints on the node boundary, entering on the correct side; orthogonal segments.
  - Edges: direction; cycles; same-column edges.
  - Scopes: every scope bounded and sound at 10,000; every concept locatable at 3,000; breadcrumbs and outside
    neighbours; a bounded 100,000-concept overview.
  - Cache and evidence: `between` counts match stored relationships, and no edge is invented.
- **Authorization** (`tests/accounts.test.ts`). Scope, reveal, `between`, dependencies and path reads return 404 to
  another team's member and 200 to a member. A malformed scope id returns 400.
- **Browser checks** (`eval/graph-explorer.ts`). Passed on syn10k at 1440 × 900, syn100k at 1920 × 1080, Sembrel at
  1280 × 800 and 390 × 844, and React at 1440 × 900. The checks cover:
  - loading, with no page overflow;
  - arrow keys, with the inspector following;
  - Enter, Backspace, `[` and `]`, click and dimming, and Escape;
  - search feedback, results and reveal-in-view;
  - perspectives 1–4, with the Dependencies focus;
  - a rapid scope-change race that settles on the last request;
  - reduced motion.
- **Screenshot matrix** (`eval/graph-visual.ts --geometry`). Fieldnotes and Sembrel, at 1440 × 900, 1920 × 1080,
  1280 × 800 and 390 × 844, in both themes, covering overview, search, dependencies, behaviour, impact and the
  relationship inspector. Every shot passed with 0 overlaps and 0 bad endpoints.
- **Contrast.** Measured on the toolbar, context bar, nodes and inspector in both themes: the lowest is 5.14:1 (light)
  and 5.33:1 (dark). Dimmed nodes are excluded; they recede on purpose while another concept is selected.
- **Accessibility.** Every explorer control has an accessible name. Nodes are native buttons. The map is a labelled
  group, and status changes are announced through one live region.

### Ten investigation tasks

This is a walk-through of what each task takes in each explorer, not a timed user study. The old column describes the
capabilities of the previous renderer at `b28f74c`.

| Task | New explorer | Old graph |
|---|---|---|
| 1. What are the main parts of this repository? | Project scope, areas with kind breakdown, grouping basis in the inspector | Area cards; basis in the inspector |
| 2. What does `POST /api/workspace` depend on? | Search → `2` → 1–3 hops, out | Neighbourhood, 1–2 hops |
| 3. What depends on `core/store`? | Dependencies → *Dependents* | Neighbourhood, incoming |
| 4. Why are *notes* and *storage* connected? | Select the edge: relationships, evidence file, origin, version | Relationship selection and the cited source excerpt; no graph version |
| 5. Is there a dependency cycle around this concept? | Cycle edges marked, counted in the status line | Not shown |
| 6. How do I get from concept A to concept B? | *Find path* | Directed path |
| 7. What can this route do when it runs? | Behavior: possible paths, each step labelled | Not in the graph |
| 8. What breaks if I change this? | Impact: possible impact by distance; requirements and decisions | Not in the graph (Impact view only) |
| 9. Which of these concepts are approved intent? | Glyph, "Approved / Inferred" label and border style | Verification badge |
| 10. Return to where I was after exploring | `[` and `]`, browser Back, breadcrumbs | Back and forward with camera restoration |

## Known limitations

- Cold overview at 100,000 concepts takes about 4.5 s on the first request after a server start.
- Server-side layout of an abandoned scope finishes rather than stopping; the result is cached.
- A container's edge reads "3 relationships". The individual relationships load on demand when the edge is selected.
- On phones, the floating zoom controls can cover the top-left corner of the map.
- Behavior and Impact need intrinsic analysis to be complete; until then they say so.
- None of this was measured on physical touch hardware or a throttled CPU.

## Reproducing

```sh
SEMBREL_DB=/scratch/syn.db node eval/graph-seed.ts 10000
# serve that database with `next start`, then:
SEMBREL_DB=/scratch/syn.db node eval/graph-explorer.ts "http://127.0.0.1:3100/?w=<workspace>&v=graph" --local
SEMBREL_DB=/scratch/syn.db node eval/graph-interaction.ts "http://127.0.0.1:3100/?w=<workspace>&v=graph" --local
SEMBREL_DB=/scratch/syn.db node eval/graph-departure.ts http://127.0.0.1:3100 <workspace> 8
SEMBREL_DB=/scratch/repo.db node eval/graph-layout-compare.ts <workspace> --libraries /scratch/layouts
```
