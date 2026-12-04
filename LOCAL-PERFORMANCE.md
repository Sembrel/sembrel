# Local indexing performance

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
