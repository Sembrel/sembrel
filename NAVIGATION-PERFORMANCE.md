# Production navigation performance

The baseline is `aadb287`, measured on Windows with Node 26.13.0 and Next.js 16.4.6. The 16,129-file evaluation
database contained 16,031 structural concepts and 159,552 relationships. The machine had a 12-logical-CPU
Core i5-1335U and 64 GiB of RAM. The scratch copy of the private evaluation database occupied 1,274 MiB.
A read-only snapshot of the existing
evaluation database supplied the test data. All migrations and job controls ran against the copy. The evaluation
also used a disposable 10,000-file TypeScript fixture and the small Fieldnotes sample. A different, public
16,592-file checkout supplied a repository with fully published intelligence and an authored requirement.

## Reproduce the measurement

1. Use a disposable local Sembrel database with a published repository and a browser sign-in key. Keep separate
   copies at the same source snapshot and analysis phase for each build so migrations or linking cannot change the
   other build's results. Build each revision with `npm run build`.
2. Set `SEMBREL_DB` to the respective database and `SEMBREL_MODE=local`. Start with
   `node --import ./eval/navigation-observer.mjs node_modules/next/dist/bin/next start --hostname 127.0.0.1 --port 4348`.
   The optional preload records bounded, aggregate CPU, RSS, event-loop, HTTP, SQLite and busy timings. It records
   query categories and counts without SQL text, argument values, URLs, or source content.
3. From a shell with the same database setting, run
   `node eval/navigation-performance.ts http://127.0.0.1:4348 <repository-id> 4 --api`.
   The harness signs in, clicks real links in Chromium through CDP, and leaves the repository ID and source out of
   its output. Start a fresh production process for a cold Graph sample. Run the same order with the analysis
   worker paused, linking, or synthesizing. Preserve the worker's phase and retry counters with each run.

Each click records dispatch latency, the first frame with visible pending feedback or the destination shell, and
the first committed destination frame. Graph completion waits for its canvas. Coverage records the requirements
panel's separate ready time when available. Resource timing reports request start, TTFB, transfer time, and
wire and decoded bytes. Long tasks measure browser main-thread blocking. The difference between response
completion and the destination frame also includes browser work outside React. Browser memory here is sampled
JavaScript heap. The Node process RSS includes its worker threads. Percentiles use nearest rank for p95 and the
upper middle observation for the median. In these short runs p95 equals the worst observation.

## Diagnosis

- In the idle production baseline, real sidebar clicks took up to 7.02 s for Change review, 4.48 s for Coverage,
  and 2.64 s for Task context. The reported 30-second stall did not occur in the measured sample.
- `app/page.tsx` called `Store.data` for all three pages and sent those objects across the React Server Component
  boundary. Each decoded response contained about 26.6 MB (3.51 MB transferred). A direct `Store.data` probe took
  1.09 s, followed by 126 ms for plain JSON serialization. `requirementCoverage` added 2.25 s even with no
  requirements. With linking active, the longest measured SQLite relationship fetch took 954 ms, RSC headers
  took up to 4.99 s, and event-loop delay reached 5.08 s. Sampled server RSS reached 1,007 MiB. Renderer heap
  reached 383 MiB in the idle run, and a browser task reached 388 ms in the active run.
- Cold Graph construction took 1.82 s in a direct probe. It had shared the request event loop. Task generation
  was a separate 2.54 s operation when requested, even after navigation had finished. Opening an already
  migrated Store took about 5 ms in a direct probe. Neither repeated migrations nor automatic architectural
  synthesis during page reads explained the slow baseline clicks.
- Understanding's status join sought by repository and path, then fetched the large structural file row to
  compare the blob. `EXPLAIN QUERY PLAN` now shows a covering seek on repository, path, and blob. Linking
  and synthesis phases can count their already-matched checkpoints without reading per-file analysis JSON.
- The original link cue used a 120 ms reveal delay. The baseline browser probe detected the child spinner
  before the parent became visible. The reported baseline feedback values are therefore excluded from the
  visual comparison.
- A later run on the public checkout showed that one authored requirement could still pull 27.9 MB into
  Change review. Splitting maintenance from the inbox reduced the public response to 6.8 kB. The isolated
  copy then showed a remaining `semanticClaims` cost of 262–401 ms with zero claims. Querying the claims
  first reduced that direct probe to 0.14–3.44 ms. Repositories with claims now read the referenced file
  blobs or entity sources to determine freshness.

## Implementation

Task context, Graph and Coverage start with a scoped shell. The review inbox loads repository proposals and the
dependent previews and linked approved requirements needed for them. It loads authored maintenance findings
separately. Graph delivery, task retrieval, intrinsic status and report reads each use bounded worker lanes.
Workers recheck repository authorization and read a single published SQLite snapshot per request. Ready graph
maps may be reused for the same revision. Coverage keeps its previous result while a recalculation is in flight.
The watcher status poll refreshes a page after a distinct publication. Heartbeats and progress changes update
the progress display without refreshing the page.

## Before and after on the 16,129-file evaluation copy

Both runs started during active linking. The final worker progressed to synthesis. Times are click to
destination frame in milliseconds, except that Graph waits for its canvas. The baseline used three clicks
per view and the final build used four, with twice as many Atlas clicks. Each p95 was also the worst
observation. The results identify regressions and outliers in this sample and do not estimate population p95.

| View | Before median | Before p95 / worst | After median | After p95 / worst | After visual feedback median / worst |
| --- | ---: | ---: | ---: | ---: | ---: |
| Product atlas | 128 | 262 | 221 | 607 | 7 / 9 |
| Graph | 103 | 2,216 | 353 | 5,356 | 6 / 7 |
| Task context | 3,806 | 4,542 | 109 | 140 | 6 / 7 |
| Change review | 6,008 | 6,231 | 120 | 315 | 11 / 14 |
| Understanding | 59 | 87 | 80 | 83 | 15 / 17 |
| Coverage shell | 4,737 | 6,520 | 118 | 209 | 8 / 10 |
| Connections | 56 | 248 | 116 | 473 | 17 / 465 |
| Workspace members | 161 | 189 | 324 | 361 | 12 / 61 |
| Settings | 175 | 176 | 315 | 416 | 5 / 14 |

Coverage's requirement results took 436 ms median and 2,106 ms worst. Search took 165/348 ms across 12
authenticated requests, with 1.7 kB responses. An explicit request to generate a task brief took 4,389/4,895 ms
across four requests. Task requests no longer share the web event loop. The three corrected routes sent
12.8–13.0 kB decoded RSC bodies. Change review's browser TTFB was 64/144 ms. The maximum observed server
RSC header time declined from 4,988 to 335 ms. The main-thread event-loop peak fell from 5,083 to 486 ms
in sampled windows with RSC requests, alongside a final peak of 559 MiB process RSS and 0.764 event-loop
utilization. The maximum CPU sample was 5.37 CPU seconds per five-second window across server threads.
Sampled browser heap reached 17 MiB and the longest browser task was 64 ms. Requests typically started
within a few milliseconds of the click. The cold Graph shell committed at 107 ms and the canvas at 5,356 ms.
The following three warm Graph clicks took 202, 353, and 303 ms.

No server or worker busy errors were observed in the final linking sample. Its worker completed 29 slices,
used 51.7 CPU seconds, and peaked at 209 MiB RSS. The longest measured linking write was 184 ms in that run.
A preceding run on the same build series with more linking work remaining recorded a 2,175 ms write.
These measurements include distinct slices, so the shorter final write does not establish a new upper bound.

## Additional runs

- With intelligence paused on the private copy, before the last interpretation-query optimization, Coverage
  and Task context medians were 93 and 91 ms. When the same copy reached a ready generation on the final
  build, medians were 110 ms for Change review, 59 ms for Coverage, 73 ms for Task context, 63 ms for
  Understanding and 129 ms for Atlas. The Graph worker was already warm for the ready run, with a 144 ms
  median and a 677 ms worst. The final two synthesis stages used 92.7 CPU seconds, reached 673 MiB worker
  RSS, and reported no caught busy errors.
- On the first optimized build, the separate completed public checkout showed a 694 ms Change review
  median and a 303 ms Coverage shell median. Its first cold Graph took 5.40 s. With synthesis running on
  the same public checkout, median and worst shell timings were 956/1,339 ms for Change review, 140/336 ms
  for Coverage, 88/176 ms for Task context, and 72/108 ms for Understanding. The Coverage report took
  810/965 ms. The synthesis worker finished four stages, used 57.2 CPU seconds, peaked at 676 MiB RSS,
  and reported zero caught busy errors. These samples preceded the `semanticClaims` fix.
- The 10,000-file synthetic fixture was verified through real clicks during repeated targeted publications
  and concurrent MCP reads. The click medians ranged from 95 to 475 ms, with a 917 ms worst Graph click.
  Eight targeted publications finished in 116–914 ms. Fifteen MCP briefings completed with zero failures,
  a 354 ms median, and a 635 ms p95 and worst. The watcher recovery test covers a deliberately held SQLite writer.
- Fieldnotes verified the small-repository case. Change review, Coverage, and Task context medians ranged from
  71 to 87 ms. The first Graph click took 670 ms.
- A production layout sweep checked Change review, Coverage, Task context and Graph in both themes at
  1440×900, 1920×1080, 1280×800 and 390×844. Fieldnotes and an indexed Sembrel snapshot produced 64 cases
  with no horizontal page overflow. Sampled heading contrast was at least 16.85:1. Only Fieldnotes
  screenshots were retained for sharing.

## Loading experience pass

The loading pass added immediate acknowledgement (pending link, top-bar progress, busy main region),
destination skeletons after a 140 ms threshold, a startup screen, recoverable error states and a background
activity menu. The harness now also records `loading` (first busy state or route skeleton), waits for the
shell to drop its route skeleton, and counts Graph as complete only once its canvas leaves the pending state.

Both builds ran with that same harness on copies of the Fieldnotes database, four rounds each, 1440×900,
milliseconds, median complete (feedback median in brackets):

| View | Before (e1f46b2) | First pass | After provider split (1c1f841), two sets |
|---|---|---|---|
| Change review | 62 (6–13) | 111 | 92 · 58 (11) |
| Coverage | 57 | 86 | 71 · 58 (8–9) |
| Understanding | 46 | 60 | 59 · 55 (7–8) |
| Task context | 60 | 61 | 68 · 50 (6–7) |
| Product atlas | 98 | 122 | 108 · 117 (7–10) |
| Graph | 106 | 157 | 219 · 194 (12) |
| Connections | 84 | 101 | 90 · 76 (21–49) |
| Members | 47 | 72 | 60 · 50 (8) |
| Settings | 60 | 77 | 69 · 57 (10) |

The first pass kept pending navigation in the workspace component, so every optimistic update re-rendered
the whole shell; that cost 20–50 ms per click. Moving it into a small provider returned most views to the
baseline within run-to-run noise. Product atlas stays about 10–20 ms slower. Graph is not like-for-like:
the old build counted any canvas as complete, the new one waits until the map is drawn. Feedback stayed
under 15 ms medians apart from Connections after Graph, which still shows the 115–277 ms outlier recorded
before this pass (the Graph unmount). The new build recorded no long tasks during these clicks; JS heap stayed at 9–15 MiB.

With RSC responses delayed by 1.5 s, the clicked link, progress bar and busy region appear within 60 ms,
the destination skeleton by about 260 ms, and a project switch replaces the old project's content, counts
and activity at once while the switcher reads "Opening…".

## Desktop-readiness pass

This pass routes every in-app navigation through one mechanism, ties pending states to the control that started an
action, reports Change review failures beside their item, and investigates the two open measurements. Baseline is
`5270ea4`, frozen as a separate production build; both builds ran on copies of the same Fieldnotes database.

### What changed

- A capture-phase click listener in `app/navigation.tsx` sends every eligible same-origin link through `navigate()`:
  links within a view (reader steps, concept rows, briefing references) as well as view changes, plus the palette,
  shortcuts and code-driven redirects. `app/interaction-rules.ts` decides eligibility: modified and non-primary clicks,
  `target`, `download`, other origins, `/api/` and file URLs, and hash-only changes stay with the browser. The clicked
  link gets `data-navigating`; a navigation within the view dims its content only after 140 ms. Back and forward are
  tracked until the router commits. Leave guards (`useLeaveGuard`) replace per-view listeners, so unsaved Change review
  edits are protected on every route, not only links.
- `app/pending.ts` records the control that dispatched each click or submission (including the form submitter) and
  `beginAction` marks that control busy and disabled, and its item when given. Focus is no longer consulted, so Safari
  and WebKit (which do not focus buttons on click), touch, keyboard and programmatic actions behave alike. Repeat
  clicks on a pending control are swallowed. Settling restores attributes and returns focus if it fell to the page.
- Change review keeps a failure per item with the server's message, offers retry for transient failures (network,
  408, 429, 5xx), and refresh for conflicts and stale state (other 4xx). Bulk review and evidence acceptance apply
  each item in its own transaction, so their failures are listed against the items that failed. Drafts, selection and
  the rest of the inbox are untouched; approval semantics, concurrency checks and authorization are unchanged.

### Acknowledgement, A/B

`npm run build` of each revision, three alternating blocks of six rounds (18 samples per view, 36 for the atlas),
1440×900. Median / p95 / worst in milliseconds. *Feedback* is the first frame with visible pending feedback;
*paint* is the Event Timing duration of the click (the browser does not report clicks under 16 ms).

| View | Feedback, before | Feedback, after | Paint, before | Paint, after | Complete, before | Complete, after |
|---|---|---|---|---|---|---|
| Change review | 13 / 26 / 26 | 18 / 24 / 24 | 16 / 240 / 240 | 16 / 64 / 64 | 85 / 386 | 90 / 255 |
| Coverage | 9 / 80 / 80 | 13 / 48 / 48 | 16 / 112 / 112 | 16 / 64 / 64 | 73 / 260 | 90 / 224 |
| Understanding | 8 / 10 / 10 | 11 / 19 / 19 | 16 / 64 / 64 | 16 / 56 / 56 | 60 / 129 | 63 / 167 |
| Task context | 6 / 11 / 11 | 9 / 12 / 12 | 16 / 56 / 56 | 16 / 56 / 56 | 66 / 241 | 72 / 141 |
| Product atlas | 11 / 13 / 14 | 17 / 20 / 23 | 48 / 64 / 64 | 48 / 64 / 80 | 110 / 367 | 125 / 305 |
| Graph | 13 / 17 / 17 | 16 / 20 / 20 | 56 / 72 / 72 | 56 / 72 / 72 | 149 / 671 | 149 / 651 |
| Connections | 11 / 337 / 337 | 16 / 336 / 336 | 56 / 96 / 96 | 16 / 72 / 72 | 129 / 350 | 117 / 344 |
| Members | 6 / 10 / 10 | 10 / 18 / 18 | 16 / 56 / 56 | 16 / 56 / 56 | 65 / 123 | 73 / 153 |
| Settings | 7 / 12 / 12 | 11 / 16 / 16 | 16 / 56 / 56 | 16 / 56 / 56 | 79 / 103 | 86 / 133 |
| All | 9 / 17 / 337 | 14 / 23 / 336 | 32 / 72 / 240 | 16 / 64 / 80 | 89 / 276 | 93 / 255 |

Every click is acknowledged within 100 ms of input; the worst painted click fell from 240 to 80 ms. Feedback medians
rose 3–6 ms because the shell now handles each click itself; the overall median stays under 15 ms, the Product atlas
median is 17 ms. The baseline numbers above are not comparable with earlier tables in this file: earlier runs
counted only view changes, and an earlier version of the paint column mismatched events and reported 16 ms by
default. The in-view reader step, which the baseline did not acknowledge at all, is not in this table; the browser
checks below cover it.

### Connections after Graph

The outlier only occurs on the first Graph visit in a new browser process, and not at all with a persistent
browser profile. A Chrome trace of that click shows Skia compiling GPU shaders for the first raster of the map
(`GrShaderCache` load and store, an 87 ms `DoEndRasterCHROMIUM`) while the renderer main thread waits 196 ms for a
GPU flush as the old layer tree is destroyed. No page script runs in those frames. Measured with
`node eval/graph-departure.ts` (8 rounds unless stated):

| Case | Feedback median / p95 / worst | Paint median / worst | Unacknowledged |
|---|---|---|---|
| Fieldnotes, fresh profile, first visit | 260 (pass 0) | 346 | 1 of 8 |
| Fieldnotes, later visits | 13–52 | 47–81 | 0 |
| 12k-concept fixture, warm | 12 / 136 / 136 | 67 / 205 | 1 of 8 (pass 0) |
| 12k-concept fixture, cold reloads | 365 worst (pass 0) | 84–116 after pass 0 | 1 of 8 |
| Persistent profile, 6 first visits | 11–61 | 76–112 | 0 of 6 |
| Fresh profile, 6 first visits | 102–326 | 194–379 | most |

Graph releases its resources correctly: leaving aborts map requests and stops animation frames, timers and observers
(checked by `eval:ux`). Dimming the old view made no difference (paint median 75 both ways). The remaining ~30 ms of
extra paint against Members is drawing frames while a large React Flow DOM is still mounted. No code change was made;
a desktop shell with a persistent profile, which keeps its shader cache, should not see the first-visit cost.

### Product atlas

Two runs of the unchanged baseline gave Product atlas medians of 77 and 203 ms, so single runs cannot resolve a
10–20 ms difference. Interleaved runs of the two builds gave 110 vs 110 ms (n = 48 each) and 110 vs 125 ms (n = 36
each), with lower p95 for the new build both times, and no long tasks. This is within run-to-run variation; it was not
optimized further.

### Browser checks

`npm run eval:ux -- <origin> <repository ID> [other repository ID]` runs 28 Chromium checks through CDP against a
production build: in-view and palette acknowledgement, modified clicks, superseded and history navigations, pending
without focus (emulating Safari by preventing focus on mousedown), duplicate submissions, concurrent item actions,
local 503 with retry, keyboard activation, a 400 conflict offering refresh, a rapid project switch, Graph release,
reduced motion and the knowledge-gaps layout. The core of these also passed in Playwright Firefox 151 and WebKit 26.5
(run outside the repository, since Playwright is not a dependency). WebKit left the button unfocused after a click,
as Safari does, and still showed the pending state on it. Playwright WebKit on Windows is not Safari; no Safari or
iOS device was tested. The Firefox and WebKit run found long labels in knowledge-gap buttons widening the page at
390 px; they now truncate within the column, and the Chromium check also inspects clipped content.

Rendered contrast (WCAG 2.2) on the changed screens: item failure title 16.3:1 light / 14.6:1 dark, detail 7.6 / 7.1,
icon 4.7 / 6.0; knowledge-gaps description 8.0 / 8.2 and metadata 5.3 / 5.3; the progress hairline, previously
2.9:1 in the light theme, is now 5.1 / 5.6. Reduced motion keeps only spinners and pending indicators turning. These
are automated measurements; no screen reader or other assistive technology was used.

## Graph after the architecture explorer

The Graph view now draws one bounded scope of DOM nodes over an SVG edge layer, not a whole-repository canvas
([GRAPH-PERFORMANCE.md](GRAPH-PERFORMANCE.md)). Leaving Graph for Connections, 8 rounds each, median / p95 / worst:

- 10,000 concepts, warm: 16 / 35 / 35 ms feedback.
- 10,000 concepts, cold reload every round: 15 / 132 / 132 ms.
- Fieldnotes, fresh browser: 11 / 163 / 163 ms.

Leaving Members measured 8–13 / 11–15 / 11–15 ms in the same runs. The slow frame is still the first one in a fresh
browser process. Its scripts run for under 25 ms; the rest is the GPU flush described above. `eval:ux` passes,
including the checks that leaving Graph stops animation frames and map requests.

## Remaining work

The first Graph visit in a new browser process can still delay leaving Graph by 100–170 ms (GPU flush, above). A cold
server still builds the grouping and scope model for the whole repository before the first scope. Warm Graph, Settings and Workspace members
missed the 300 ms median target in the active run. Connections feedback had a 465 ms outlier, search had a
348 ms outlier, and cold Coverage details took over two seconds. Rich agent/provider inboxes and entity detail can still load broad
context. On-demand task generation returns a bounded brief but still reads substantial repository
data. Dedicated read queues keep that operation off the web event loop.

Linking writes can still be long even when readers succeed. The investigation does not establish
a worst-case bound for all publication transactions, or reproduce the exact 30-second stall. It
does not include a native browser process/GPU memory profile or an instrumented React commit trace.
