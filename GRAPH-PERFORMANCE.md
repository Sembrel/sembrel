# Repository graph at scale

Sembrel keeps React Flow for navigation, hit targets, keyboard selection and concept cards. The original bottleneck was mounting every concept and measuring every relationship label. On the 10,000-concept fixture, the previous renderer produced 139,698 DOM elements. The new overview draws 30 areas and 140 bundled links, with 1,389 DOM elements in the whole page.

## What the map means

`core/graph.ts` builds incoming and outgoing adjacency lists, including isolated entities. Recorded parentage can define a group; otherwise route segments, directories, file names and import neighbours supply clues. The inspector explains the basis. Small disconnected areas retain their names as subgroups. Area names, positions and bundles are not written to the repository model, and inclusion is not verified.

Each area is a **bounded card** that holds its own structure; see *Hierarchical cards and semantic zoom* below for the current model. The measurements in the sections between here and that one were taken on the earlier layout, in which a card was sized by its content, and are kept as a record.

- **Areas:** directed bundles aggregate matching relationships between cards. Only the strongest few are drawn (see the link budget below); the caption discloses the rest, and an area's inspector lists every matching connection.
- **Structure, concepts and details:** each area chooses its level from how large it is on screen. See below.
- **Neighbourhood:** follows incoming or outgoing edges one or two hops. Reciprocal edges are visited independently in each direction. A large result reports its full count and shows up to 400 neighbours before manual expansion. Authored links are dashed. The source inspector requests the cited excerpt by repository, concept and source index.
- **Minimap:** one rectangle per area and one viewport rectangle; hidden while the whole map is in view. At 2,000 or more entities, `app/graph.worker.ts` prepares the layout in a local worker. If workers are unavailable the same algorithm runs in the foreground.

## Measurements

**Reproducibility.** Rows labelled *Synthetic* and *Fieldnotes* use fixtures in this repository and can be reproduced (see *Reproducing*). Rows labelled *Private repo A* (a TypeScript web application, 550 concepts) and *Private repo B* (a large TypeScript monorepo, 16,031 concepts) are measurements from private test repositories. They are kept as observations of real-world shape; they are not reproducible from this repository, and the headline claims here rest on the synthetic fixtures. Repository names, commits and workspace identifiers are intentionally omitted.

Windows, Intel Core i5-1335U (12 logical processors), 63.7 GiB RAM, Chrome 158.0.8127.89, Node 26.13.0. Production Next.js served over loopback. The headless browser used a 1440 × 900 viewport, dark theme and no CPU or network throttling. These are individual runs on one machine, not medians or device-independent guarantees.

Each run navigated directly to the graph, sampled the initialized overview, sent 24 wheel events followed by 40 drag steps, recorded animation-frame intervals, then clicked a visible node. Selection measures pointer-down through the inspector update plus two animation frames; it can select an area in the new renderer. FPS covers the mixed interaction, not an idle animation. Browser caches were shared across routes within each run. Decoded navigation size is not compressed transfer size. Heap is the sampled page JS heap, not process or GPU memory.

| Repository | Nodes / relationships | First node, before → after | FPS | p95 frame | Selection | Page heap |
|---|---:|---:|---:|---:|---:|---:|
| Synthetic 50 | 50 / 50 | 215 → 147 ms | 35 → 59 | 83 → 17 ms | 103 → 39 ms | 7 → 7 MiB |
| Private repo A | 550 / 1,303 | 892 → 429 ms | 19 → 55 | 500 → 33 ms | 1,255 → 18 ms | 31 → 7 MiB |
| Synthetic 2,000 | 2,000 / 1,899 | 1,752 → 597 ms | 20 → 48 | 116 → 50 ms | 3,434 → 78 ms | 103 → 9 MiB |
| Synthetic 10,000 | 10,000 / 9,850 | 4,723 → 1,898 ms | 1 → 41 | 3,732 → 83 ms | 14,429 → 107 ms | 326 → 22 MiB |

| Repository | Overview nodes / edges drawn | Decoded navigation, before → after (KiB) | Load long tasks / longest | Open neighbourhood / switch to two hops |
|---|---:|---:|---:|---:|
| Synthetic 50 | 51 / 50 | 133 → 65 | 0 / — | 68 / 67 ms |
| Private repo A | 10 / 56 | 1,244 → 492 | 3 / 57 ms | 136 / 99 ms |
| Synthetic 2,000 | 14 / 84 | 4,021 → 1,244 | 1 / 82 ms | 236 / 117 ms |
| Synthetic 10,000 | 30 / 140 | 20,053 → 6,173 | 2 / 143 ms | 452 / 133 ms |

Neighbourhood measurements include Playwright click dispatch and two frames, not the completion of the animated camera move. The browser started workers on both larger fixtures. In a separate Node run at 10,000, indexing took 9.0 ms, grouping 30.9 ms, layout 24.7 ms, bundling plus grid construction 3.9 ms and a viewport query 0.29 ms. These timings do not include worker startup, structured cloning, React or paint. The largest mixed-interaction frame in the final browser run was 133 ms; **sustained 60 FPS at 10,000 has not been achieved**.

## Indexing and the rest of the workspace

A separate 55-step overview pan mounted or removed zero graph DOM children on both private repo A and synthetic 10,000. With the minimap visible it measured 60 and 59 FPS respectively; with its paint hidden both measured 60 FPS. The viewport rectangle still received 108–109 attribute updates in either case. This isolates visible minimap paint, not its JS subscription. Zoom-level transitions are substantially more expensive than steady overview panning.

Private repo A yielded 66 pages, 134 handlers and 350 systems: 550 entities, not a per-kind cap. Reading the repository's declared TypeScript aliases recovered import relationships: 587 → 1,303 edges and 368 → 519 connected concepts, without changing entity counts. The comparison above uses **1,303 edges in both renderers**. Validation used a scratch index; existing installs refresh on their next sync.

Synthetic workspaces use `eval/graph-fixture.ts` with seed 7. Set `SEMBREL_DB` to a disposable database and run `node eval/graph-seed.ts 10000` (or `50`, `2000`) to reproduce them. They model uneven areas and shared modules, not dense all-to-all dependencies or thousands of authored requirements.

At 10,000 on the scratch database, a single Node run measured 156 ms to load `Store.data()`, 12 ms for a `billing` search, 2 ms for duplicate review with no authored candidates, 221 ms for coverage and 661 ms for `taskContext` with an 1,800-token budget. The corresponding private repo A timings were 7, <1, <1, 11 and 23 ms. These are service timings, not browser latencies. Kind lists and atlas trees now render in batches; search still considers the entire repository. Duplicate review skips extracted/extracted pairs. The immutable-source reader loads one cited blob, not all indexed files; a real excerpt from private repo A was opened in the browser.

The graph route still serializes the graph model when opened. The default atlas landing paginates indexed concepts once a project reaches 5,000 active entities; graph navigation itself is still unchanged. Large text fields, dense neighbourhoods, the mobile atlas picker, and review queues with many authored candidates can cost more than these fixtures. Most remaining delay on a cold large graph navigation is outside pure layout. No network-latency, mobile-hardware, live GitHub or GPU-memory benchmark was performed. WebGL/Sigma and WebGPU should be compared against the existing batched overview and accessible controls before introducing an additional renderer; neither capability alone removes the payload and graph-layout costs. Indexing limits and operator overrides are in the repository settings and README; quotas and the 256 KiB per-file eligibility limit still apply.

## 40,000 concepts and the GPU question

A live 40,000-file synthetic project (40,000 concepts, 39,000 import relationships) was opened in the **development** server
(unminified React, so slower than production) in Chromium at 1440 × 900, dark theme. The same 24-wheel, 40-drag, 24-wheel
interaction as above measured **49 FPS, p95 34 ms, longest frame 100 ms**, with 915 DOM elements on the page. Rendering is
therefore not the limiting cost at this size; loading is.

The graph route now loads a compact projection (`Store.graphData`) instead of complete records, and the relationship query
skips its archived-entity check when nothing is archived (391 → about 100 ms at 40,000 edges in Node).

| 40,000 concepts, dev server | Before | After |
| --- | ---: | ---: |
| Decoded navigation | 26.6 MiB | 19.0 MiB |
| Transferred (compressed) | 3.7 MiB | 2.1 MiB |
| First graph node after navigation start | 5.6 s | 4.4 s |

Decision: no WebGL, Sigma.js or WebGPU renderer was added. The batched vector layers are already composited by the
browser, and a second renderer would duplicate hit testing, keyboard access and the inspector without addressing the
measured cost (payload, model construction and long tasks of 80–264 ms while opening). The Performance card reports
whether WebGPU and WebGL 2 are exposed, without claiming acceleration. Next steps, in order of measured benefit: a columnar
wire format for entities and relationships (IDs dominate the remaining 19 MiB), streaming the model to the layout worker,
and only then a GPU layer for the concept level if profiles show paint, not script, dominating beyond 100,000 concepts.
A 100,000-concept browser measurement has not been taken.

### Production build, columnar payload

A seeded 40,000-concept graph (`node eval/graph-seed.ts 40000`, 42,473 relationships, 30 areas) in `next start`,
Chromium at 1440 × 900, three fresh navigations: **6.0 MiB decoded, 1.1 MiB transferred, server response 1.25 s, first
graph node 2.35 s**, page heap 60–123 MiB, 1,390 DOM elements. The same interaction script measured **50 FPS, p95 35 ms,
longest frame 106 ms**, and a node selection took 25 ms. Serialized as JSON in Node, the full records were 21.8 MB, the
previous projection 17.3 MB and the columnar payload 5.5 MB. The remaining cost is reading 40,000 rows (about 0.45 s on
the server) and building the model in the browser; an overview-first protocol is the next step. Measurements still do
not justify a WebGL or WebGPU renderer.

## Overview-first navigation

For repositories with at least 5,000 active concepts, the overview returns areas, their counts and layout, and bundled
relationships. Concept search queries SQLite separately. Zooming into concepts, opening an area, choosing a concept, or
filtering relationships loads the detail model. A direct concept link opens with the detail model already in the response.

Production Next.js over loopback on the same Windows laptop, Chromium, one navigation per mode at 1440 × 900. The eager
comparison exercised the existing columnar payload in the same build. The first visible node was sampled by the browser
after navigation; those times include browser sampling overhead. The synthetic fixtures have sparse imports.

| Concepts | Decoded navigation, eager → overview | Transferred | Response start | First visible node observed by |
| ---: | ---: | ---: | ---: | ---: |
| 40,000 | 5.87 MiB → 210 KiB | 1.07 MiB → 24 KiB | 1.03 s → 1.29 s | 1.95 s → 1.46 s |
| 100,000 | 14.26 MiB → 217 KiB | 2.74 MiB → 26 KiB | 2.71 s → 2.85 s | 4.94 s → 2.99 s |

Selecting a search result at 100,000 concepts fetched 13.43 MiB of decoded detail data in 2.91 s before the worker drew
the detail model. Two-hop exploration opened successfully afterward. The initial request still reads every graph row and
computes the full layout on the server, and the detail request still sends every concept and relationship. These costs
remain visible at 100,000 concepts. The browser exposed WebGL 2 and a WebGPU adapter during this run. Area and neighbourhood
payloads, summary caching, and dense-graph renderer profiling remain open in the roadmap.

At 100,000 concepts, an 80-step scripted drag in the preview browser measured 20 FPS, with a 67 ms p95 frame interval.
A separate idle sample averaged 43 FPS with a 17 ms p95. Hiding edge paint produced 19 FPS in a shorter drag, within the
19–22 FPS spread of the diagnostic passes. Those measurements do not establish a GPU advantage. WebGPU adapter discovery
took 81 ms and WebGL 2 context creation took 9 ms. All 30 areas fit the 390 × 844 viewport on initial load.

Browser screenshots covered Fieldnotes and an indexed Sembrel snapshot at 1440 × 900, 1920 × 1080, 1280 × 800, and 390 × 844
in both themes. Those pages had no horizontal page overflow. Across the page, panel, and hover tokens, the minimum
secondary and tertiary contrast ratios were 7.12 and 4.80 in dark mode, and 7.24 and 4.64 in light mode.

## Scoped exploration and camera

The overview, paged area members, visible map tiles, and focused queries share one versioned server layout. The client
caches up to 72 tiles and asks for up to 24 per viewport request. A padded viewport prefetches nearby detail before it
enters view. The concept level batches visible footprints by kind. Detail draws up to 260 map cards plus local links.
The detail request no longer transfers the complete graph. Focus uses a stable two-hop layout and progressively adds
neighbour columns. A directed path search is bounded by ten links and 10,000 visited concepts. Every indexed concept
can be found through repository search or opened by a direct graph link.

The camera keeps the map point beneath the cursor during wheel zoom and control-wheel pinch. Fine two-axis wheel input
pans. Camera buttons use a short ease-out that pointer and wheel input interrupt, with an immediate transform under
reduced motion. Ordinary selection keeps the camera in place. Back and Forward restore the camera and exploration
state within the graph. Larger package columns are taller and less elongated. The layout uses deterministic dependency
ordering with a cycle break and keeps disconnected concepts on shelves. A force simulation would keep moving the
anchors people use to explore.

On the 100,000-concept synthetic graph, the previous area interaction fetched 14,084,661 decoded bytes in a single
request. The new interaction fetched a 2,461-byte first area page and 334,634 bytes of nearby tiles (62,796 bytes over
the local compressed connection for the tiles). In a production browser run, the first area page arrived in 113 ms and
the tile request completed in 66 ms. The map showed the first footprints about 405 ms after choosing **Explore area**,
including the camera move. The initial navigation was 223,493 decoded bytes. One Node sample spent 1.08 s on SQLite
projection and 473 ms on layout and tile indexing. A warm server lookup took 0.23 ms. Sampled browser JS heap after
area exploration was about 14 MiB. That sample excludes GPU memory and depends on garbage collection.

In the preview browser, a scripted drag at the concept level yielded 16 FPS with an 84 ms p95 frame interval. Idle
was 60 FPS. Temporarily hiding edges, then all map artwork, did not meaningfully improve drag pacing. This diagnostic
does not isolate SVG paint as the bottleneck; the cause is found under Camera runtime investigation below. The existing renderer retains keyboard-selectable concept and area nodes.
Physical touch and trackpad measurements remain a separate validation need.

In Chromium the measured anchor drift was 0.28 px during wheel zoom and 0.11 px during control-wheel pinch. Fine scroll
input translated the camera by the supplied deltas. Pointer input stopped an in-flight camera animation. Emulated
touch at 390 × 844 exercised one-finger pan and two-finger pinch. A simulated reduced-motion preference applied the target
zoom on the next frame. Screenshots covered Fieldnotes and an indexed Sembrel snapshot at all four project viewport sizes
in both themes. There was no page overflow, and the touched screens kept secondary and tertiary token contrast above
7:1 and 4.5:1 respectively on page, panel and hover backgrounds.

## Camera runtime investigation (December 2026)

Windows, Intel Core i5-1335U laptop, Chrome 158.0.8127.89 (headless, hardware GPU path with DXGI present), Node 26.13.0, production
`next start` on loopback, 1440 × 900, dark theme, no throttling. Fixtures were seeded into a scratch copy of the database
(`eval/graph-seed.ts`); Sembrel itself was indexed into the same copy with `sembrel init`. Timings come from `eval/graph-interaction.ts`,
which paces input at 60 Hz over the DevTools Protocol, and traces came from the same script with `--trace --gpu`.
This is one laptop, not a device-independent guarantee: run-to-run variance was large (the same code measured 25–60 FPS on
the 100,000-concept stress zoom in different sessions), so the comparisons below are interleaved medians of three.

### Where the frame budget went

Idle held 60 FPS. A drag over the caption (the same pointer input with no camera) held 59–60 FPS with a 20 ms acknowledgement p95,
so neither the harness nor event frequency was the limit. A mouse drag across the 100,000-concept overview measured 28 FPS with
a 67 ms p95 frame, yet the renderer main thread was nearly idle: 142 ms of script, 43 ms of style and 23 ms of layout over the
whole drag, **no DOM mutations, no requests and no React work**. The earlier suspicion that window commits re-rendered every node
was therefore not the dominant cost.

The trace showed the cost elsewhere. During that drag the **GPU process main thread was busy for 6.6 s of a 7.1 s window**
(about 46 ms a frame), almost all of it raster work (`RendererRasterWorker`, `DoRasterCHROMIUM`, tasks up to 43 ms), against
437 ms over 4.7 s for the trackpad pan that followed. Raster work shrank each time the same drags repeated:

| Pass (traced, 100,000 concepts) | Raster commands | GPU raster time | FPS |
|---|---:|---:|---:|
| First drag | 394 | 2,262 ms | 26 |
| Drag back | 218 | 949 ms | 40 |
| Drag again | 98 | 130 ms | 58 |
| Drag back again | 6 | 1 ms | 60 |

Hiding edges, area text, overlays or the whole viewport did not remove the first-drag cost in earlier diagnostic passes
because the cost is how the moving content is rastered, not how much of it there is. The viewport's `transform` was not on its
own compositor layer, so panning kept rasterizing newly exposed tiles on the GPU until Chrome's tile cache had caught up. That
is why a scripted drag was slow only the first time over a region, why trackpad panning that came later in the script looked
fine, and why the same drag was slow on every fixture whose content was heavy enough to make raster expensive. The mechanism is
inferred from the trace and confirmed by the A/B below; I did not inspect compositor layers directly.

### The change

`app/graph.tsx` now marks the canvas `data-panning` while the camera only translates at a constant zoom, and `app/views.css`
applies `will-change: transform` to the viewport only under that attribute. The flag is written synchronously on the first pan
frame (pointer drag, wheel pan and programmatic moves), dropped immediately when the zoom changes, and dropped 160 ms after the
last movement. It is an attribute write on the existing camera paths, so it adds no React render and no layout read. At rest the
viewport is back to `will-change: auto`, which the benchmark asserts after the run.

It is scoped to panning on purpose:

- A permanent `will-change: transform` also fixes panning but **softens text after zooming** (visible in screenshots at the detail
  level), because Chrome keeps the raster scale of a promoted layer.
- Promoting during zoom is much worse: the 100,000-concept stress zoom fell to 8.5 FPS with frames up to 1.5 s.

### Results

Same build, interleaved A/B, three runs each, medians. "Off" disables the hint with a CSS override
(`.graph-canvas[data-panning] .react-flow__viewport { will-change: auto !important }`); the original pre-optimization renderer is
not in Git, so this is the cleanest controlled "before" available. FPS is over the scripted gesture (about 2.2 s per drag).

| Fixture and gesture | Off: FPS / p95 / long frames | On: FPS / p95 / long frames |
|---|---:|---:|
| 100,000 concepts, first drag | 28.2 / 66.7 ms / 85 | **60 / 16.9 ms / 0** |
| 100,000 concepts, drag back | 54.9 / 33.4 ms / 12 | 58.2 / 16.9 ms / 2 |
| 10,000 concepts, first drag | 55.8 / 33.2 ms / 8 | 57.8 / 16.9 ms / 2 |
| 10,000 concepts, drag back | 40.6 / 50.0 ms / 46 | **60 / 17.0 ms / 0** |
| Private repo A, first drag | 55.8 / 33.2 ms / 8 | 57.1 / 16.9 ms / 4 |
| Trackpad pan, all three | 60 / 16.9 ms / 0 | 59.8–60 / 16.9 ms / 0–1 |

Zoom is unchanged by this work, as designed. Pinch zoom (about 4% a frame, roughly 55× each way) measured 59 FPS on private repo A and
54–56 FPS on 10,000 and 100,000 concepts with a 33 ms p95. The stress zoom (24 wheel notches that cross every semantic level
in under a second) measured 60 FPS on private repo A and 55–57 FPS on the large fixtures.

One full run on every fixture with the final build, including the other repositories requested:

| Fixture | Concepts | Pan drag FPS / p95 | Trackpad | Pinch zoom | Stress zoom | Select |
|---|---:|---:|---:|---:|---:|---:|
| Fieldnotes | 11 | 59.6 / 16.9 ms | 59.8 | 59.9 | 60 | 30 ms |
| Private repo A | 550 | 57.4 / 16.9 ms | 60 | 59 | 60 | 57 ms |
| Sembrel (live files) | 142 | 59.1 / 16.9 ms | 59.8 | 59.4 | 59 | 53 ms |
| Private repo B | 16,031 | 60 / 16.8 ms | 59.5 | 59.3 | 60 | — |
| Synthetic | 10,000 | 57.8 / 16.9 ms (median) | 60 | 55.6 | 55.8 | — |
| Synthetic | 100,000 | 60 / 16.9 ms (median) | 59.8 | 53.8 | 56.7 | — |

Requests during pan and zoom were asynchronous: none at 100,000 concepts while panning, and private repo A started three tile requests
(under 2 KiB) with no frame cost. The camera, level thresholds, tile windows, keyboard and screen-reader access, reduced-motion
behaviour and history are unchanged. No Canvas, WebGL or WebGPU renderer was added: raster was the cost, but the fix was
compositor promotion, not a second renderer.

### Experiments that did not help

- Throttling writes of the `--zoom` custom property to every 100 ms **made zoom worse** (10,000 concepts 45 → 24 FPS, 100,000
  concepts 48 → 25 FPS in the same session) and was reverted. Freezing `--zoom` cut style and layout time sharply, but it also changes what
  is rendered, so that result does not show that update frequency is the cost.
- Hiding edges, area text or overlays did not change pan or zoom timings beyond run-to-run noise.
- The earlier memoization of nodes, edges and handlers stays. It was written without measurement and this pass did not isolate its
  value; during a 100,000-concept pan it is not exercised at all.

### Remaining limitations

- Zoom through the semantic levels at 10,000 and 100,000 concepts is near, not at, 60 FPS: a 33 ms p95 with 21–26 of about 410
  frames over 20 ms. A CPU profile of the 100,000-concept stress zoom put under a second of 8.3 s in JavaScript and about 4.9 s in
  native work. Style recalculations touching more than 1,500 elements averaged about 80 ms in that traced run, and the four level
  changes cause 14,000–16,000 graph DOM mutations. Reducing what a level change mounts is the next lever.
- Creating the layer costs a frame at the start of a drag; private repo A's first drag showed a 67 ms maximum frame in the A/B.
- A trackpad, touch, a high-refresh display, a headed browser and mobile hardware were not measured. Initial load at 100,000 concepts
  (about 4.3 s to the first node here) is unchanged by this work.
- The pre-optimization renderer cannot be rebuilt from Git, so no measurement of it is possible beyond the 16 FPS, 84 ms p95 drag
  recorded above.

### Reproducing

```
npm run build
SEMBREL_DB=<scratch.sqlite> node eval/graph-seed.ts 10000      # and 100000
SEMBREL_DB=<scratch.sqlite> npm start -- --port 3100
SEMBREL_DB=<scratch.sqlite> node eval/graph-interaction.ts "http://127.0.0.1:3100/?w=<workspace>&v=graph" --local --label run
```

Add `--trace` (and `--gpu`) for a DevTools trace with a `sema:start:<scenario>` and `sema:end:<scenario>` mark around each
scenario, `--only "pan drag,zoom"` to filter scenarios, and `--css "<rules>"` to inject a stylesheet for an A/B. Use the same
build, viewport and machine for any comparison, alternate the variants, and report medians.

## Hierarchical cards and semantic zoom (December 2026)

Windows, Intel Core i5-1335U, Chrome 158.0.8127.89, Node 26.13.0, production `next start` on loopback, 1440 × 900 unless stated, a scratch copy of the database. Single laptop; the same variance caveats as above apply.

### What was wrong

The previous layout gave every area a compact overview card and, separately, a content extent centred on that card. A 11,453-concept area needs about 12,000 map units for its concepts, so the content of one area spilled over its neighbours, and concept cards from different areas were drawn on top of each other. The client also still fitted the full content extent, so the 13-area map of private repo B opened as a speck. Neither a compact card nor a content-sized region can work at one scale.

### The model

- **Bounded cards.** A card's width is 480 to 1,440 map units, growing with the square root of its size, with a readable minimum height. The overview is packed wider than tall, large cards first, then the rest in dependency order.
- **Structure inside the card.** Concepts keep their natural layout inside each block and are scaled by one factor per area, the largest at which the sections, blocks and readable minimum frames still fit the card (found by bisection; headings and gaps do not scale). A card therefore contains its concepts, so nothing can overlap a neighbour. The largest card (an 11,453-concept area of private repo B) is 1,180 × 880 with a scale of 0.024; a 17-concept area has a scale of 0.36.
- **Sections.** An area with more than 24 blocks and at least two real subsystems gathers its blocks into sections named after the directories directly below it, with small ones sharing a "Smaller groups" section. Names and membership come from source paths only: a test asserts that every section member sits under the directory its section is named for.
- **Per-area levels.** Level 0 summarises (counts, composition, and for large areas proportional subsystem rows); level 1 shows section and block frames; level 2 adds concept footprints; level 3 shows labelled concepts. An area enters structure when its card is about 560 px wide on screen (scaled down on a narrow canvas) or when its concepts are readable in a card of at least 300 px; each boundary has a hysteresis gap. One view can mix levels, and only the area being zoomed changes.
- **Progressive disclosure without churn.** Frames stay mounted as detail increases. Frame names counter-scale to a constant size on screen but never exceed a fixed share of their frame, and fade in by their size on screen through CSS custom properties, so no React render happens per zoom step. Each block draws the extent of its concept grid as a tinted mass, so it reads as populated before footprints arrive. Footprints and details come from tiles, with a grid per area measured in content units, so a tile holds about the same number of concepts for any scale.
- **Reaching a concept.** Maximum zoom is 32. Selecting or searching for a concept centres it at the zoom where its name is readable (0.78 divided by the area's scale; zoom 17 for a long camelCase identifier). Double-clicking inside an area zooms to the innermost section or block under the pointer that the view does not already fill; "Explore area" frames the card.
- **Links.** Bundles leave and enter the sides of two cards that face each other, so links between neighbours are short and do not cross the cards between them. The overview draws `min(30, max(16, 2 × areas))` of the strongest, plus every link of the selected area; the caption says so. Stroke widths are counter-scaled by the zoom: Chrome does not honour `vector-effect: non-scaling-stroke` for SVG inside a CSS-transformed ancestor at depth (a 1 px edge measured about 11 px at zoom 11), which became reachable once zoom went to 32.

### Private repo B (16,031 concepts)

| | Before (interrupted work) | After |
|---|---|---|
| Overview | 16,744 × 14,784 content extent; the map opened as a speck | 2,800 × 1,820, fits at zoom 0.38; 13 titles at a constant 14.1 px, none clipped |
| Largest area (11,453) | one area, 182 flat subgroups, content spilling over neighbours | card 1,180 × 880 with 8 sections, the largest holding 6,131 concepts and the smallest 11 |
| Second-largest area (3,869) | oversized, 136 flat subgroups | 14 sections, the largest holding 2,492 concepts |
| Layout build | 941 ms | 650 ms |

Screenshots of the production build (dark and light; overview, structure, blocks, footprints, details) are in `design/graph/`. They show the synthetic 10,000-concept fixture (seed 7), so every name in them is generated; they were captured with `eval/graph-visual.ts` in headless Chrome (`--steps "shot:1-overview;area:Accounts;shot:2-structure;zoom:3;shot:3-blocks;zoom:6;shot:4-footprints;zoom:12;shot:5-details"`). (A headed window stalls on the deeper zoom steps when it is not in the foreground, so the final set is headless; headed runs were used while developing.) Checked in a browser: area readability, spatial balance, hierarchical expansion by Explore area and by zoom, camera stability, relationship inspection (the "imports" relationship of a searched concept), Back and Forward (restore the camera and selection), search to a concept, and a 390 × 844 mobile layout, in both themes. Not repeated in this pass: 1920 × 1080 and 1280 × 800, and the text-contrast measurement.

### Performance

Same machine, the benchmark returns to the fitted map before each scenario (earlier numbers did not, and with a map that now fits the viewport a long pan would otherwise leave the camera over nothing, so a zoom would be measured on empty space). Mean of two runs on the final build; pinch is the smooth 55× zoom, stress is the 24-notch zoom across every level.

| Fixture | Concepts | Pan FPS / p95 | Trackpad | Pinch FPS / p95 | Stress FPS / p95 | DOM mutations, pinch / stress | Select |
|---|---:|---:|---:|---:|---:|---:|---:|
| Fieldnotes | 11 | 60 / 16.9 | 59.8 | 60 / 17.0 | 59.2 / 17.1 | 124 / 104 | 52 ms |
| Private repo A | 550 | 59.1 / 16.9 | 59.8 | 57.5 / 17.0 | 59.8 / 16.9 | 3,443 / 3,016 | 52 ms |
| Sembrel (live files) | 142 | 57.6 / 16.9 | 60 | 57.1 / 16.9 | 59.8 / 17.0 | 949 / 899 | 54 ms |
| Private repo B | 16,031 | 57.2 / 17.0 | 59.9 | 54.7 / 33.3 | 56.0 / 25.5 | 4,569 / 4,542 | 55 ms |
| Synthetic | 10,000 | 53.5 / 33.3 | 57.0 | 56.0 / 25.6 | 57.7 / 17.1 | 2,227 / 1,276 | 68 ms |
| Synthetic | 100,000 | 58.5 / 16.9 | 60 | 49.5 / 41.8 | 55.8 / 25.1 | 463 / 450 | 70 ms |

Level transitions used to cause 14,000 to 16,240 graph DOM mutations at 10,000 and 100,000 concepts (stress zoom); they now cause 1,276 and 450. The conditional compositor layer is unchanged and still does its job: panning is 53 to 60 FPS everywhere, against the 28 FPS that motivated it. Against the previous pass's A/B medians the numbers are equivalent within run-to-run noise, with two small exceptions: the 10,000-concept first drag has a 33 ms p95 (was 17 ms) and the 100,000-concept pinch has a 42 ms p95 (was 33 ms).

### A regression found on the way

The first version of the new card showed 10,000 and 100,000 concepts at 26 to 39 FPS panning and 21 to 38 zooming. A trace put the cost on the GPU process (a single raster batch of 310 ms on the first drag; about 46 ms a frame during zoom). Hiding the edge paths alone restored 59 FPS, and the cost grew with how many edges were drawn (0 edges 60 FPS, 5: 55, 15: 46 to 53, 40: 37, 140: 28). The cost was not the stroke method, the card chrome, antialiasing or opacity (each tested and ruled out). The fix is two-fold and keeps the map readable: the link budget above, and side-aware routing. With a budget of 24 to 36 links, 10,000 and 100,000 concepts held 53 to 59 FPS on every scenario; the budget is 30 at 28 areas.

Tried and not kept: straight bundle edges (helped zoom, not pan, and look stark), `shape-rendering: optimizeSpeed` (about 40 FPS, aliased), restoring `vector-effect` (no gain), and a 100 ms throttle on the zoom variable in the previous pass (worse).

### Remaining limitations

- The 100,000-concept pinch zoom is 49.5 FPS with a 42 ms p95; 10,000 and 100,000 are the only fixtures with 28 areas, and drawing more links than the budget costs frames in proportion.
- Concepts in the largest areas need deep zoom (details in the largest area appear at about 26 of a maximum 32). An area so large that the smallest scale (0.012) cannot hold its frames grows its card instead; areas of several hundred thousand concepts have not been tried.
- Block and section names are small until a frame is large enough on screen; deliberately so, because larger names would cover the frames they label.
- On a phone the 13-area overview is dense (titles stay 14 px and a few wrap), and the benchmark's synthetic mouse double-click is unreliable under touch emulation, so mobile exploration was driven through the inspector's Explore area button.
- A trackpad, touch, a high-refresh display and mobile hardware were not measured. Initial load at 100,000 concepts is unchanged by this work.
- Private repo B was measured on a read-only scratch copy of the database; no project data was modified.

### Reproducing

`eval/graph-visual.ts` drives the production graph and captures screenshots with readability measurements (`--steps "shot:overview;area:<name>;zoom:11;shot:z11;search:<concept>;key:["`, `--light`, `--mobile --size 390x844`, `--headed`). `eval/graph-interaction.ts` is the benchmark described above; `eval/cdp.ts` is their shared Chrome DevTools client.

## Graph visual refinement (December 2026)

The overview keeps its area cards and directed bundles. Structure uses graphite sections and directory frames, with counts, kind distributions, and up to three indexed examples per directory. Summary text appears when the frame can contain readable type. Concept silhouettes use one SVG path per visible area and kind. Detail cards use the existing concept nodes, and the inspector shows full names, relationships, and source evidence. The caption shows the area and section beneath the camera centre at deeper zoom levels.

The layout coordinates, tile protocol, camera, compositor hints, and edge budgets are shared with the baseline. The layout summary carries the new samples and counts. The summary counts describe the indexed collection, and individual concept visibility follows the graph filters.

### Production comparison

One headless Chrome 158.0.8127.108 run per build and fixture at 1440 × 900 on Windows with an Intel Core i5-1335U and Node 26.13. Both builds used the same seed-7 SQLite fixtures over loopback. The first drag follows the harness warm-up. Smooth pinch and stress zoom exercise different input sequences through the semantic levels. Input acknowledgment includes browser dispatch and harness time. Style and layout are accumulated Chromium main-thread metrics. GPU and compositor costs are outside those counters.

| Concepts | Scenario | FPS before → after | p95 frame, ms | Graph DOM mutations | Style + layout, ms | p95 input acknowledgment, ms |
| ---: | --- | ---: | ---: | ---: | ---: | ---: |
| 10,000 | First drag | 55.3 → 57.4 | 33.3 → 17.0 | 9 → 9 | 39.3 → 38.9 | 25.5 → 22.3 |
| 10,000 | Smooth pinch | 41.8 → 46.9 | 50.1 → 49.9 | 2,227 → 1,941 | 2,204.9 → 1,896.9 | 103.1 → 89.0 |
| 10,000 | Stress zoom | 42.6 → 41.3 | 49.8 → 66.6 | 926 → 1,126 | 1,099.3 → 1,268.8 | 101.9 → 108.5 |
| 100,000 | First drag | 56.6 → 57.8 | 17.2 → 16.8 | 6 → 6 | 48.9 → 50.0 | 20.7 → 20.8 |
| 100,000 | Smooth pinch | 43.2 → 39.7 | 66.6 → 66.9 | 471 → 411 | 1,395.2 → 1,748.9 | 125.6 → 100.5 |
| 100,000 | Stress zoom | 51.9 → 57.0 | 33.7 → 17.5 | 450 → 398 | 615.1 → 556.9 | 68.8 → 63.9 |

The last repeat drag reached 60 FPS on both fixtures in both builds. Selection took 126 → 55 ms at 10,000 and 141 → 59 ms at 100,000. The 10,000-concept stress zoom and 100,000-concept pinch had greater style and layout cost in the final sample. A candidate that animated opacity on subsystem labels reached 30.2 FPS in the 100,000-concept pinch and 36.8 FPS in its stress zoom. The final build uses a screen-space visibility threshold for these labels and retains the existing hysteresis between map levels. High-refresh displays and physical mobile input were outside this measurement.

### Visual verification

The [before and after screenshots](design/graph/craft/) use the public 10,000-concept synthetic fixture. They cover the fitted project, an opened area, subsystem summaries, concept glyphs, detailed cards, an inspected link, and a dependency path. To reproduce the five map levels, run `eval/graph-visual.ts` with `--steps "shot:overview;area:Accounts;shot:structure;zoom:3;shot:subsystem;zoom:6;shot:concepts;zoom:12;shot:detail"`.

Production browser checks also used Fieldnotes, a committed Sembrel snapshot, a locally indexed VS Code fork, and 50- and 100,000-concept synthetic fixtures. The local fork captures stayed outside version control. Fieldnotes opened a real indexed source excerpt from its concept inspector. Minimum secondary and tertiary text contrast over the page, panel, raised, and hover surfaces was 7.12:1 and 4.80:1 in dark mode and 7.24:1 and 4.64:1 in light mode. The graph retains layout whitespace where packed groups leave gaps. Small frames need zoom before their labels can fit.

Fieldnotes, the Sembrel snapshot, and the 10,000-concept fixture were checked at 1440 × 900, 1920 × 1080, 1280 × 800, and 390 × 844 in both themes. The 102 captures in this matrix fit horizontally. Selecting a batched concept glyph opened its concept inspector. Back and Forward restored the inspection and dependency-path views with their previous camera positions. The 390 × 844 checks used Chromium mobile emulation.

## Graph geometry and sparse layouts (December 2026)

The previous renderer ended the cubic six map units before the measured handle. It then independently scaled a triangle around an SVG transform origin. At deeper zoom, the stroke, early cubic endpoint, and arrow tip diverged. React Flow's measured handle coordinates can also end outside the visible card. The new renderer uses the outer box on the chosen side, orders ports along that side, and ends the cubic at the port. A single SVG marker uses `orient="auto"`, a tip-aligned reference point, and `markerUnits="strokeWidth"`, so the arrow shares the path's tangent and the stroke's counter-scale. Bundles run underneath the area surfaces. Mixed links for a selected concept terminate at a visible area boundary when the other endpoint is still aggregated. Selection and inspection retain the underlying relationship.

Sparse blocks used fixed 40 × 14 minimums after their content was scaled down, before adding a header. At a scale of 0.024, a single concept occupies about 4.9 × 0.8 map units. The area card also retained its full fitting budget and centred the packed content. Blocks now use the actual grid bounds plus scale-aware padding, areas shrink to those packed bounds, and a single concept supplies its own inner card. Map coordinates stay fixed through semantic zoom. The intermediate representation shows concise names on one batched outline path and one SVG text element per visible area, with a 480-row budget. Labels use local card coordinates and a shared clip path. Existing tile limits and detailed node and edge budgets still apply.

### Geometry checks

The unit suite tests sparse groups and directories with one, two, and three concepts, a 320-concept collection, and boundary ports in both axes, including competing and reciprocal edges. It also checks the semantic visibility thresholds and content bounds.

The production capture harness accepts `--geometry`. It compares the SVG endpoints and their tangents against the actual browser card bounds, checks card alignment and medium-label bounds, and compares pixels with markers enabled and disabled. The marker paint test samples endpoints with room in the viewport. The panned capture tests the same checks after a camera translation and theme change.

Seed the test data into a scratch database with `node eval/graph-seed.ts geometry`. With that workspace open in the production graph, run the following capture sequence through `eval/graph-visual.ts` with `--local --geometry`.

```text
expect:.sema-area.is-compact;shot:overview;search:Sender;expect:.react-flow__edge.mixed;shot:mixed;theme:light;pan:120,-40;shot:panned;key:[;area:Atlas;zoom:5.5;expect:.graph-row-names tspan;shot:rows;zoom:8;expect:.concept-face;shot:cards
```

The sparse fixture's one-, two-, and three-concept areas measured 224 × 76, 230 × 130, and 230 × 178 map units. The panned capture verified two mixed links, and all six sampled heads painted. The intermediate dense capture showed 181 text rows and painted all 12 label samples.

The production review covered Fieldnotes, Sembrel, both local private indexes, and the 10,000- and 100,000-concept fixtures in dark and light at 1440 × 900, 1920 × 1080, 1280 × 800, and 390 × 844. Across the overview matrix and supplemental close-ups, 85 captures fit horizontally. The smallest viewport used Chromium mobile emulation. The committed images use generated data, including matched captures of the 10,000-concept map and the sparse fixture's mixed links. [Before and after captures](design/graph/geometry/)

### Interaction measurements

Production Chromium on the same Windows i5-1335U system and generated data as the preceding comparison. The baseline is the recorded `a90c951` run. Each result is one run at 1440 × 900, with no CPU throttling. Style and layout are browser main-thread counters. The geometry and label-paint assertions run separately from the timing harness.

| Concepts | Scenario | FPS before → after | p95 frame, ms | Graph DOM mutations | Style + layout, ms |
| ---: | --- | ---: | ---: | ---: | ---: |
| 10,000 | First drag | 57.4 → 57.8 | 17.0 → 16.8 | 9 → 0 | 38.9 → 27.7 |
| 10,000 | Smooth pinch | 46.9 → 41.4 | 49.9 → 66.7 | 1,941 → 1,132 | 1,896.9 → 2,827.9 |
| 10,000 | Stress zoom | 41.3 → 52.2 | 66.6 → 33.3 | 1,126 → 1,028 | 1,268.8 → 985.8 |
| 100,000 | First drag | 57.8 → 54.3 | 16.8 → 16.8 | 6 → 0 | 50.0 → 34.6 |
| 100,000 | Smooth pinch | 39.7 → 53.5 | 66.9 → 33.3 | 411 → 752 | 1,748.9 → 1,471.3 |
| 100,000 | Stress zoom | 57.0 → 49.9 | 17.5 → 49.8 | 398 → 752 | 556.9 → 1,102.4 |

Both fixtures reached 60 FPS on repeated drags. The 10,000-concept pinch and 100,000-concept stress zoom regressed in this sample. Selection took 55 → 104 ms and 59 → 105 ms, respectively. The harness selects a visible node, and the packing change can change which node is selected. Marker paint is sampled where the endpoint and incoming head have room in the viewport. These runs do not measure physical touch input, high-refresh displays, or GPU memory.
