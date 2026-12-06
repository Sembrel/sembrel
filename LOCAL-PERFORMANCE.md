# Local indexing performance

Production click timings, query profiles, and the remaining responsiveness limits are recorded in
[NAVIGATION-PERFORMANCE.md](NAVIGATION-PERFORMANCE.md).

The first section below is the original live-folder baseline; the staged engine measurements follow it.

Run `node eval/local-performance.ts` from the Sembrel checkout. It creates a scratch SQLite database and a plain 20-package
monorepo with 2,020 files and one dependency chain per package. It uses the same provider, index, and watcher as Sembrel.
It measures initial import, a no-op rescan, a one-file update, and the time between an atomic replacement and the new
snapshot becoming visible in SQLite. Fixture creation is excluded from timings. Peak RSS includes the whole benchmark
process, including fixture generation and SQLite.

One run on Windows with Node 26.13.0 (148,630 bytes of source):

| Measurement | Result |
| --- | ---: |
| Scope preview | 3,574 ms |
| Initial import and graph | 7,866 ms |
| Unchanged rescan | 5,973 ms |
| One-file sync | 6,559 ms |
| Atomic file replacement to indexed snapshot | 6,732 ms |
| Peak process RSS | 221 MiB |

These are a baseline, not latency targets. The fixture has many small files, so filesystem traversal and validation cost
outweigh the single-file extraction. A no-op rescan does not re-extract or rewrite the index. A changed rescan still
rehashes the whole filtered scope and rebuilds observed relationships. Those are the next costs to isolate before adding a
hash journal or incremental dependency writes. The UI and watcher run in different processes. Browser freshness also includes
up to one status interval (five seconds while visible). Graph-specific limits and measurements remain in [GRAPH-PERFORMANCE.md](GRAPH-PERFORMANCE.md).

The native picker setup, browser interaction, and indexing CPU times were not measured as a single end-to-end onboarding
benchmark. This fixture is not a proxy for a VS Code-sized checkout.

## Staged engine at scale

`node eval/stream-index.ts N` indexes a synthetic project of N two-line TypeScript files (100 per package, one import
chain per package) into a scratch database, then refreshes one modified file. `SEMBREL_INDEX_TRACE=1` prints per-stage
times; `SEMBREL_BENCH_WORKERS` overrides the parser worker count. `node eval/contention.ts N` runs the same initial index and a
refresh while a second SQLite connection edits authored intent and searches every 50 ms.

Windows 11, Intel Core i5-1335U (12 logical CPUs, laptop), 63.7 GiB RAM, Node 26.13.0, four parser workers. Single runs on
a machine whose speed varied by up to 2× between runs (thermal and background load); treat these as ranges, not medians.

| Files | Initial index, handoff → now | Throughput | Single-file refresh, handoff → now | Database | Peak RSS |
| ---: | ---: | ---: | ---: | ---: | ---: |
| 2,000 | — → 3.3 s | 609 files/s | — → 57 ms | 10 MiB | 376 MiB |
| 10,000 | 26.5 s → 6.7–16.3 s | 613–1,500 files/s | 3.3 s → 58 ms | 47 MiB | 376 MiB |
| 50,000 | 202 s → 39–43 s | 1,170–1,270 files/s | 9.4 s → 59 ms | 235 MiB | 419 MiB |
| 100,000 | not completed → 183 s | 546 files/s | — → 77 ms | 487 MiB | 415 MiB |

At 100,000 files the stages took discovery 14 s, analysis 99 s, dependencies 16 s and publication 53 s. In the running
local service on a 40,000-file project, watcher-driven jobs took 129 ms (modified file), 238 ms (new file importing an
existing one) and 217 ms (deleted file); a no-change reconciliation walk took 9.5 s.

What changed, from profiles rather than assumptions:

- **Targeted refresh** no longer copies or checks the repository manifest; creations and deletions are targeted too, using
  the reverse import index and a specifier-key index (see ARCHITECTURE.md). Its cost follows the affected files.
- **Parser workers** pull batches independently. The previous lock-step rounds waited for the slowest worker each round.
  Per file, most remaining cost is the kernel `open` and one `realpath` (Windows file filtering), which does not scale
  past two workers on this machine: 1, 2, 4 and 8 workers measured 13.7, 10.4, 9.0 and 9.2 s at 10,000 files. One of two
  `realpath` calls per file was removed; the post-open link and junction check stays.
- **Publication** of a new project runs in 2,000-file transactions on a hidden row. In the contention run at 50,000
  files, the longest concurrent edit waited 1.2 s (p99 543 ms) instead of 4.0 s, with no failures; searches stayed under
  110 ms. The previous single transaction would exceed SQLite's 5 s busy timeout near 100,000 files. A refresh that
  rebuilds the full graph (config change) still holds one transaction proportional to the relationship count.
- Dropping an unused manifest index cut analysis write time by roughly a fifth at 20,000 files (A/B, 2–3 runs each).

Other providers use the same engine. A committed snapshot of Sembrel (100 eligible files) indexed in 0.94 s through the Git
provider; after one new commit, a refresh listed the tree again, reused every unchanged blob's extraction and completed in
518 ms. Semantic indexing throughput and latency are in [SEMANTIC.md](SEMANTIC.md).

Remaining bottlenecks: per-file `open` on Windows; main-thread SQLite writes during analysis (50 s at 100,000 files);
the 53 s chunked publication; and the 10 s reconciliation walk at 40,000 files. Synthetic two-line files understate parse
cost and overstate per-file overhead compared with real code.

## Continuation verification

Reran the synthetic harness on the same Windows laptop with Node 26.13 and four workers. Other verification activity ran
on the host during parts of this series. The values below are single-run observations. The 20-file batch changes files
within one package and uses the same targeted path as the one-file refresh.

| Files | Initial index | Files/s | One-file refresh | 20-file refresh | SQLite file | Peak RSS |
| ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 2,500 | 1.75 s | 1,432 | 45 ms | 75 ms | 12 MiB | 376 MiB |
| 10,000 | 6.70 s | 1,492 | 53 ms | 77 ms | 48 MiB | 377 MiB |
| 50,000 | 69.38 s | 721 | 56 ms | 134 ms | 239 MiB | 424 MiB |
| 100,000 | 119.89 s | 834 | 101 ms | 122 ms | 479 MiB | 421 MiB |

The 100,000-file run spent 7.43 s in discovery, 65.18 s in analysis, 11.42 s in dependency mapping, and 35.80 s in
publication. Extracting files and writing SQLite checkpoints and published rows consumed most of the time. The first
40-item atlas summary took 44 ms in Node.

The contention harness now calls MCP `search_knowledge` through the SDK alongside a separate connection editing intent
every 50 ms. At 25,000 files it completed 242 MCP calls and 242 intent edits with zero failures. MCP p99 was 92 ms and
max was 201 ms. Edit p99 was 450 ms and max was 655 ms. The fixture reads and edits a separate small repository in the
same database during indexing and refresh. Live browser checks exercised a budget failure, retry with a higher limit,
pause, reload, leave and return, resume, publication, and cancellation of another import. While the local watcher and worker
ran as separate processes, an atomic replacement in that published 2,500-file fixture appeared in SQLite after 1.52 s.


## Background intrinsic intelligence

The original implementation reproduced the inconsistent counters on 1,000-, 10,000- and 100,000-file in-memory
fixtures. In each case a 600-file parse limit committed 1,200 symbols and synthesis reported 25 directory groups.
The linked-only counter still showed zero analyzed files. The parse call took 324, 229 and 398 ms respectively,
and the following overview took 230, 149 and 198 ms. This probe preloaded source and index rows, so its timings
exclude structural indexing and disk writes.

The overview and project briefing now read from a published summary. Progress counts current parsed files independently
of linking and reports link-dependent counts as unavailable until calculated. Parsing and link computation run in a
worker, outside SQLite write locks. The watcher uses WAL on the normal launcher path and backs off after a busy writer.
A disposable contention test held a write lock through the existing five-second timeout. The watcher reported the busy
state, the published snapshot remained readable, and the pending source change published after the lock was released.
This reproduces the warning mechanism without attributing the private incident to a specific transaction.

Run `node eval/intelligence-performance.ts 1000`, `10000` or `100000` for the staged structural and intelligence
benchmark. The optional second argument is a local checkout. The harness uses a scratch WAL database and emits aggregate
timings, coverage counts, process RSS, CPU time and database size. Synthetic files include imports and re-exports,
declarations, guards, control flow and exception handlers. Overview latency measures the core query, separate from HTTP
and browser timings. Parse time includes acquiring retained source bytes. Timed write batches exclude lock acquisition.

Early disk-backed runs of the background implementation found another bottleneck. A 10,000-file fixture took 36.9 s to
index and 416.5 s to finish intelligence while other validation ran. Instrumented parse, link, write and synthesis time
accounted for only 14.4, 2.1, 10.0 and 6.2 s respectively. A standalone query against an in-progress large fixture spent
about 1 s selecting the next 513 files because it scanned the already-processed prefix and accessed large SQLite rows.
The worker now persists a path cursor, resumes by indexed key range, and uses a covering index for freshness and progress
joins. The link phase skips the completed parse scan for the same source revision.

The revised 10,000-file run finished structural indexing in 14.8 s and intelligence in 24.6 s. The workload was
the same, with different concurrent load. The worker reported progress in 654 ms, reserved 8.1 s for parsing, 2.3 s
for linking, and 7.4 s for writes, with a longest timed write of 108 ms. Synthesis took 6.0 s. The cached overview
query took 1 ms. Peak RSS was 419 MiB, total intelligence CPU time was 24.0 s, and the database was 100 MiB.
An incremental edit took 37 ms to index and 5.3 s to process for intelligence. It reparsed one file, relinked
five, and spent 5.1 s in synthesis. Whole-repository synthesis remains the largest part of incremental latency.


The final 1,000-file run took 2.9 s to index and 3.6 s for intelligence, with 1.06 s to first progress.
The longest analysis write was 45 ms. The process peaked at 380 MiB RSS and the database occupied 11 MiB.
The single-file change took 59 ms for structural refresh and 1.29 s for intelligence, including 1.24 s of synthesis.

A 100,000-file scratch run completed structural publication in 349 s and returned its first intelligence progress
in 1.03 s. It published intelligence for all 100,000 supported files after restarting at saved checkpoints.
The last restart relinked the remaining 82,592 files and published synthesis in 310 s of wall time. That segment
recorded 23.6 s in timed link computation, 26.1 s in writes, and 28.8 s in synthesis calls. The difference includes
metadata and checkpoint overhead under concurrent load. The longest timed write was 348 ms. The ready status query
took 1 ms. The final database occupied 1,009 MiB, and that process segment peaked at 389 MiB RSS. These are phased
resume measurements. The run spans engine revisions, with already indexed files and committed checkpoints reused.

The real-checkout run identified a second query plan issue. SQLite chose the workspace prefix of the outgoing edge
index for interface implementation lookups. Twenty-five lookups for the same interface took about 1.3 s against
the in-progress database. Explicitly using the existing target index reduced that sample to about 1 ms and replaced
the workspace scan with a seek by repository, target path, and target symbol.

The 10,000-file contention run with intelligence enabled (`node eval/contention.ts 10000 --intelligence`) completed
233 MCP reads and 233 writes with zero failures. Both medians were 14 ms. Read p99 was 79 ms, and write p99 was
187 ms. The test covers an initial structural index, a targeted publication, and background intelligence against a
second connection writing session notes and reading project briefings in the same database.


The production browser verified Understanding on Harborline, Fieldnotes, and an indexed Sembrel snapshot at
1440 by 900, 1920 by 1080, 1280 by 800, and 390 by 844 in both themes. Harborline returned a 24-step
behavioral path and opened a source excerpt in every case of the final run. Fieldnotes exercised the empty state
for a project with no published source. The final Harborline sample showed no horizontal page overflow, sampled
text contrast of at least 5.33:1 in dark and 5.14:1 in light, and 6 to 8 MiB of sampled Chromium JavaScript heap.
Visible status took 314 to 984 ms in that sample. These heap samples exclude browser process, native, and GPU memory.


The subsequent single-file edit in the 100,000-file fixture took 58 ms for structural refresh and 50.8 s for
intelligence. It reparsed one file and relinked five. Synthesis accounted for 49.7 s. Work on that stage is still
needed to deliver fast updates after small changes in very large repositories.

A production smoke sweep covered twelve views in both themes and all four viewports on Harborline. All 96 cases
mounted with the selected theme, no horizontal page overflow, and no visible application error in the main view.
The observed server response-start median was 92 ms and p95 was 206 ms. This sweep checked navigation and layout.
The behavioral trace, source excerpt, and job controls were exercised separately.

During linking on the 16,592-file public VS Code checkout, Understanding showed 15,036 analyzed supported files
and a separate linking count. The first visible status took 1.17 s and a status HTTP call took 302 ms.
In a separate concurrent HTTP probe on that database, concept search took 26 ms, a compact project briefing took
1.39 s, and creating and editing a scratch requirement took 1.17 s and 2.35 s. All requests succeeded and the edit
persisted. These single samples show availability during analysis, with room to reduce write and briefing latency
on a large installation.

The public checkout reached a ready generation with all 15,036 supported files analyzed and linked. Its structural
job took 193 s. The last resumed analysis segment took 774 s, including 150 s in timed linking, 469 s in writes,
and 56 s in synthesis. It peaked at 736 MiB RSS, the database occupied 1,372 MiB, and the ready core status query
took 1 ms. These measurements cover the last resumed segment before the link-checkpoint storage fix.

That run recorded one 9.3 s analysis write batch. Link state had shared the SQLite row holding the full per-file
analysis. The additive migration moves mutable link state into small rows and copies existing checkpoints. The second
dispatch pass now skips relationship writes for unchanged files and retains entry points. Link batches stop when
they reach a target of 1,024 row writes.
In an isolated update probe on the 120 largest file payloads from the public checkout (19 MiB of analysis JSON),
writing the same checkpoint changes took 414 ms in total in the old layout and 13 ms with the separate rows.
The longest transaction fell from 81 ms to 2 ms in that probe. The migration took 1.57 s on that scratch database.
This isolates checkpoint writes. A full cold replay after the storage change would be needed to establish a new
worst-case write bound.

A focused dispatch rerun on those 120 real files took 8.23 s to compute links and 35 ms in measured write
transactions, with a longest write of 13 ms. It completed and republished the ready generation. Synthesis
still took 77.7 s in that run, dominating its 86.2 s wall time.

The production build then reopened the migrated public-checkout database. Understanding rendered the ready
generation with 15,036 of 15,036 supported files analyzed and linked, zero pending, and no page overflow.
A ready-status HTTP request and a search for the earlier scratch requirement took 136 ms together.
The requirement remained accessible after migration and republication.
