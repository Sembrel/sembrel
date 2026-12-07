# Checkpoint 4 research record

Raw outputs of experiment `ir-transfer-1` ([write-up](../../../docs/compiler-perception.md#results)).

| File | Content | SHA-256 |
| --- | --- | --- |
| `holdout-results.jsonl` | The single frozen holdout run: metadata, 17 case rows, totals and compiler cost (`--set holdout --measure`) | `f675ff492da8db9a8f954daadbadb94725dfa61bd5287b8a25a7b3bdda25947a` |
| `development-results.jsonl` | Authored memoizer, all arms (`--set development`) | `cb825c2c9be83ca8894f66135207d37e61650c1d5f1e4b85a6dc7bc9319b1041` |
| `diagnostic-results.jsonl` | redux, RxJS and d3-scale diagnostic rows (`--set diagnostic`) | `5f8a2a232faf63e20314c499cfe2d7cfbee8ba62cdcc612416fb1898d36a7659` |
| `jelly-rxjs.json` | Condition E candidate call edges from Jelly 0.13.0 on five pinned RxJS files | `fee79c4d008ce2c50ecccdca440f46772811354cfb56bbbbfa253b4d9b3da328` |

The development and diagnostic files were regenerated with the final code after the holdout run. The holdout run happened once.

Inputs:

- Frozen manifest [`eval/cognition-ir-transfer.json`](../../cognition-ir-transfer.json), file SHA-256
  `c742f0b5b5fc0c57bb03bbed5e5a19325789d707a56e20a35c01aa94f86cb643`. The `manifest` field in the metadata row is the
  hash of its parsed and re-serialized JSON.
- Diagnostic sources pinned by [`eval/cognition-callable-transfer.json`](../../cognition-callable-transfer.json).
- `hermes-compiler@250829098.0.19`, with tarball SHA-256 `839af099f0926b5ebbd738ba54764a3f40e35dfc3aac91babf56f8eb7c69280e`
  and Windows `hermesc.exe` SHA-256 `eb0a9422d83b6429d6916d8653c4904234c1fddf58a0ee29effe4ebf2246fe02`.
- ECMA-262 `spec.html`, SHA-256 `525626fffc5737ad2eab8898f36e2a29189ada2d31316cc5beffeea1b4122321`.
- TypeScript 5.9.3. Windows 11, Node 26.13.0, 13th Gen Intel Core i5-1335U.
- The per-file hashes of the implementation used are in each metadata row.

Upstream sources and binaries are not redistributed here. The workflow
[`jsir-research.yml`](../../../.github/workflows/jsir-research.yml) and
[`jsir-inputs.ts`](../../frontends/jsir-inputs.ts) refetch the upstream files by commit and check their hashes. The
condition D (JSIR) probe has not been run.

After the holdout run, a local variable in `core/ir-interpreter.ts` was renamed to satisfy lint (`module` → `initialized`),
so the current file hash differs from the one in the metadata row. The holdout was rerun once only as an equality check
and not rescored. Every case row and the totals were identical apart from timings.

## Later material (not part of the original run)

| Directory | Content |
| --- | --- |
| `review/` | Label-review packet: the reviewer grades each frozen label |
| `independent-review/` | Fully blind packet: the reviewer answers each question with no labels shown |
| `regression/` | Reruns after the summary-alias and source-site fixes. They are regression checks only; holdout scores and verdicts were identical |
| `followup/` | The same harness with `hermes-compiler@260318099.0.8`, and the text IR stability summary |
| `jsir/` | JSIR probe run `47890336080`: run summary, inputs manifest, build log tail, help text and IR of the authored fixtures. The full artifact is in the local archive. |
| `independent-review/independent-review-completed.csv` | The returned blind review (AI-assisted), SHA-256 `ffd74fd759df49e462cb6ed63c571f87169c2744466a6d282e88a95b5c0a961f` |
| `reconciliation/rescore.json` | Output of `node eval/rescore-ir.ts`: frozen totals reproduced, adjudicated totals and sensitivities S1–S4 ([reconciliation](../../../docs/checkpoint-4-reconciliation.md)) |
| `memoize3-derivation.json` | Trace of the graphql-js `memoize3` conclusion from the current implementation |

The original results above remain the scored record. See [the follow-up write-up](../../../docs/compiler-perception-followup.md).
