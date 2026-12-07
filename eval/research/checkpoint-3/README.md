# Checkpoint 3 research record

Raw outputs of experiment `callable-perception-1` ([write-up](../../../docs/callable-perception.md#results)).

| File | Content | SHA-256 |
| --- | --- | --- |
| `callable-results.jsonl` | One metadata row, four development rows, three transfer rows and one cost row from `node eval/cognition-callable.ts --spec <spec.html> --transfer <dir> --measure` | `a42bddbd456c5c41ca590c43bc911c8bd7473b3c7dfb38ff53c9792422c9a97c` |
| `compiler-output/` | `node eval/cognition-frontend-bridges.ts` output for the authored fixture (TypeScript 5.9.3 ES5, Babel 7.28.5 with explicit plugins, Hermes `-O0 -dump-ir -dump-source-location=both`) | Per-file hashes are in the archive manifest |

Inputs:

- ECMA-262 `spec.html` at `84b38ad852ff426795fa29cebc06949027336c64`, SHA-256 `525626fffc5737ad2eab8898f36e2a29189ada2d31316cc5beffeea1b4122321`.
- Transfer sources pinned by [`eval/cognition-callable-transfer.json`](../../cognition-callable-transfer.json), manifest SHA-256 `15c1270a245eb715d52c9f4c8675def1d6cb2355360f30c687c3e9b19bf28de3`.
- `hermes-compiler@250829098.0.19`, tarball SHA-256 `839af099f0926b5ebbd738ba54764a3f40e35dfc3aac91babf56f8eb7c69280e`.
- Windows 11, Node 26.13.0, 13th Gen Intel Core i5-1335U.

An earlier exploratory run (SHA-256 `58901944…5870c`) predates the final harness edits. The final file supersedes it, and both are kept in the local archive.

Third-party sources and binaries are not redistributed here. Their hashes are listed in the local archive's `SHA256SUMS`, and they can be refetched from the pinned URLs in the write-up.
